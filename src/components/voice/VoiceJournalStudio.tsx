import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Keyboard,
  Languages,
  Sparkles,
  ImagePlus,
  X,
  Tag as TagIcon,
  Calendar,
  Volume2,
  Trash2,
  Lock,
  AlertCircle,
  Loader2,
  Check,
} from 'lucide-react';
import {
  SUPPORTED_LANGUAGES,
  getLanguageOption,
  isHinglishLanguage,
  isRomanHindiLanguage,
  isRomanScriptHindiMode,
} from '../../constants/languages';
import { MOOD_DEFINITIONS } from '../../constants/moods';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useDiaryLock } from '../../contexts/useDiaryLock';
import { useVoiceRecorder } from '../../hooks/useVoiceRecorder';
import { fetchMoods, saveDiaryEntry } from '../../lib/diaryService';
import { formatDuration } from '../../lib/formatters';
import type { DiaryEntry, InputMode, Mood } from '../../types/database';
import { EntryTranslationPanel } from '../diary/EntryTranslationPanel';

interface VoiceJournalStudioProps {
  initialMode?: InputMode;
  onSaved?: (entry: DiaryEntry) => void;
}

export function VoiceJournalStudio({
  initialMode = 'voice',
  onSaved,
}: VoiceJournalStudioProps) {
  const { user, profile, isDevPreview } = useAuth();
  const { status: lockStatus, sessionKeys } = useDiaryLock();
  const { toast } = useToast();
  const e2eeEnabled = !isDevPreview && lockStatus !== 'unconfigured';
  const e2ee = useMemo(
    () => (isDevPreview ? undefined : { e2eeEnabled, sessionKeys }),
    [e2eeEnabled, isDevPreview, sessionKeys],
  );

  const [mode, setMode] = useState<InputMode>(initialMode);
  const [language, setLanguage] = useState<string>(
    profile?.preferred_language || 'en-US',
  );
  const [title, setTitle] = useState<string>('');
  const [content, setContent] = useState<string>('');
  const [moods, setMoods] = useState<Mood[]>([]);
  const [selectedMoodId, setSelectedMoodId] = useState<string | null>(null);
  const [entryDate, setEntryDate] = useState<string>(() => {
    const now = new Date();
    const tzOffset = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - tzOffset).toISOString().slice(0, 16);
  });
  const [tagInput, setTagInput] = useState<string>('');
  const [tags, setTags] = useState<string[]>([]);
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([]);
  const [attachAudio, setAttachAudio] = useState<boolean>(true);
  const [isFavorite, setIsFavorite] = useState<boolean>(false);
  const [isPinned, setIsPinned] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [fallbackError, setFallbackError] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (profile?.preferred_language) {
      setLanguage(profile.preferred_language);
    }
  }, [profile?.preferred_language]);

  useEffect(() => {
    let active = true;
    fetchMoods()
      .then((rows) => {
        if (active && rows.length > 0) setMoods(rows);
      })
      .catch(() => {
        // fallback handled below if DB isn't ready
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const urls = photos.map((f) => URL.createObjectURL(f));
    setPhotoPreviews(urls);
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [photos]);

  const handleFinalTranscript = useCallback((segment: string) => {
    setContent((prev) => {
      const trimmedPrev = prev.trimEnd();
      if (!trimmedPrev) return segment;
      return `${trimmedPrev} ${segment}`;
    });
  }, []);

  const recorder = useVoiceRecorder({
    language,
    onFinalTranscript: handleFinalTranscript,
    isDevPreview,
    e2eeEnabled,
  });

  const activeLangOption = useMemo(() => getLanguageOption(language), [language]);
  const isRecording = recorder.status === 'recording';
  const isRomanHindi = isRomanHindiLanguage(language);
  const isHinglish = isHinglishLanguage(language);
  const isAutoTranscribeRomanMode = isRomanScriptHindiMode(language);
  const autoTranscribedBlobRef = useRef<Blob | null>(null);
  const {
    audioBlob: recorderAudioBlob,
    status: recorderStatus,
    transcribeWithFallback: runServerTranscription,
  } = recorder;

  const appendTranscriptSegment = useCallback((transcript: string) => {
    const cleaned = transcript.trim();
    if (!cleaned) return;
    setContent((prev) => (prev.trim() ? `${prev.trimEnd()}\n${cleaned}` : cleaned));
  }, []);

  const handleToggleRecording = async () => {
    setFallbackError('');
    if (isRecording) {
      recorder.stopRecording();
    } else {
      autoTranscribedBlobRef.current = null;
      await recorder.startRecording();
    }
  };

  const handleFallbackTranscribe = async () => {
    setFallbackError('');
    const result = await recorder.transcribeWithFallback();
    if (result.error) {
      setFallbackError(result.error);
      toast(result.error, 'error');
      return;
    }
    if (result.text && result.text.trim()) {
      appendTranscriptSegment(result.text);
      toast(
        result.warning
          ? result.warning
          : 'Audio transcribed in original language.',
        result.warning ? 'info' : 'success',
      );
    } else {
      toast('No speech detected in the recording.', 'info');
    }
  };

  // For legacy/unconfigured accounts only: auto-submit Roman Hindi / Hinglish audio.
  // When E2EE is enabled, NEVER silently send private audio to external AI providers; require explicit click.
  useEffect(() => {
    if (
      e2eeEnabled ||
      !isAutoTranscribeRomanMode ||
      recorderStatus !== 'stopped' ||
      !recorderAudioBlob
    ) {
      return;
    }
    if (autoTranscribedBlobRef.current === recorderAudioBlob) {
      return;
    }

    autoTranscribedBlobRef.current = recorderAudioBlob;
    const targetBlob = recorderAudioBlob;

    void (async () => {
      setFallbackError('');
      const result = await runServerTranscription(targetBlob);
      if (result.error) {
        setFallbackError(result.error);
        toast(result.error, 'error');
        return;
      }
      if (result.text && result.text.trim()) {
        appendTranscriptSegment(result.text);
        const modeName = isRomanHindi ? 'Roman Hindi' : 'Hinglish';
        if (result.warning) {
          toast(result.warning, 'info');
        } else {
          toast(
            isDevPreview
              ? `Dev Preview: ${modeName} sample transcript added.`
              : `${modeName} audio transcribed. Review or edit below.`,
            'success',
          );
        }
      } else {
        toast('No speech detected in the recording.', 'info');
      }
    })();
  }, [
    appendTranscriptSegment,
    e2eeEnabled,
    isAutoTranscribeRomanMode,
    isDevPreview,
    isRomanHindi,
    recorderAudioBlob,
    recorderStatus,
    runServerTranscription,
    toast,
  ]);

  const handleAddTag = () => {
    const clean = tagInput.trim().toLowerCase().replace(/^#/, '');
    if (!clean) return;
    if (tags.includes(clean)) {
      setTagInput('');
      return;
    }
    if (tags.length >= 8) {
      toast('You can add up to 8 tags per entry.', 'info');
      return;
    }
    setTags((prev) => [...prev, clean]);
    setTagInput('');
  };

  const handlePhotoSelect = (files: FileList | null) => {
    if (!files) return;
    const valid = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (photos.length + valid.length > 4) {
      toast('You can attach up to 4 photos per diary entry.', 'info');
    }
    setPhotos((prev) => [...prev, ...valid].slice(0, 4));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      toast('Please sign in to save your diary entry.', 'error');
      return;
    }
    if (!content.trim() && !(attachAudio && recorder.audioBlob)) {
      toast('Speak or write a few words before saving your page.', 'info');
      return;
    }
    if (isRecording) {
      recorder.stopRecording();
    }

    setSaving(true);
    try {
      const finalContent =
        content.trim() || '(Voice note saved without text transcription)';
      const validMoodId = moods.some((m) => m.id === selectedMoodId)
        ? selectedMoodId
        : null;
      const saved = await saveDiaryEntry({
        userId: user.id,
        title: title.trim() || null,
        content: finalContent,
        spokenLanguage: language,
        inputMode: mode,
        moodId: validMoodId,
        entryDate: new Date(entryDate).toISOString(),
        isFavorite,
        isPinned,
        tags,
        newPhotoFiles: photos,
        audioBlob: attachAudio ? recorder.audioBlob : null,
        audioDurationSeconds:
          attachAudio && recorder.audioBlob ? recorder.durationSeconds : null,
        e2ee,
      });

      toast(
        e2eeEnabled
          ? 'Encrypted in your browser and saved privately to your diary.'
          : 'Saved privately to your diary.',
        'success',
      );
      setTitle('');
      setContent('');
      setTags([]);
      setPhotos([]);
      setSelectedMoodId(null);
      setIsFavorite(false);
      setIsPinned(false);
      recorder.clearRecording();
      onSaved?.(saved);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save diary entry.';
      toast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const displayMoods =
    moods.length > 0
      ? moods
      : MOOD_DEFINITIONS.map((m) => ({
          ...m,
          id: m.slug,
        }));

  return (
    <div className="space-y-6">
      <form onSubmit={handleSave} className="space-y-6">
      {/* Mode Switcher + Language Selection */}
      <div className="paper-card rounded-3xl p-4 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="Writing mode"
          className="inline-flex flex-wrap sm:flex-nowrap max-w-full rounded-2xl sm:rounded-full bg-[#E8DCD2]/70 p-1 self-start gap-1 sm:gap-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'voice'}
            onClick={() => setMode('voice')}
            className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-full px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium whitespace-nowrap transition-all ${
              mode === 'voice'
                ? 'bg-[#FAF6F0] text-[#604B49] shadow-xs'
                : 'text-[#846E6B] hover:text-[#604B49]'
            }`}
          >
            <Mic className="w-4 h-4 shrink-0" />
            <span>Speak your thoughts</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'text'}
            onClick={() => setMode('text')}
            className={`inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-full px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium whitespace-nowrap transition-all ${
              mode === 'text'
                ? 'bg-[#FAF6F0] text-[#604B49] shadow-xs'
                : 'text-[#846E6B] hover:text-[#604B49]'
            }`}
          >
            <Keyboard className="w-4 h-4 shrink-0" />
            <span>Type your thoughts</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label
            htmlFor="diary-language-select"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#846E6B]"
          >
            <Languages className="w-4 h-4 text-[#604B49]" />
            <span>Spoken / Written Language:</span>
          </label>
          <select
            id="diary-language-select"
            value={language}
            disabled={isRecording}
            onChange={(e) => setLanguage(e.target.value)}
            className="w-full sm:w-auto max-w-full min-w-0 rounded-full bg-[#FAF6F0] border border-[#604B49]/20 px-4 py-2 text-sm text-[#604B49] focus:outline-none focus:border-[#604B49] disabled:opacity-60"
          >
            {SUPPORTED_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label} — {lang.nativeName}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Voice Capture Console (when in Speak mode) */}
      {mode === 'voice' && (
        <div className="paper-card rounded-3xl p-6 sm:p-8 text-center relative overflow-hidden">
          <div className="max-w-xl mx-auto flex flex-col items-center">
            <p className="font-handwritten text-xl text-[#846E6B]">
              {activeLangOption.sampleGreeting || 'Your voice stays in your own language — never auto-translated.'}
            </p>

            {/* Microphone Trigger */}
            <div className="relative my-6 flex items-center justify-center">
              {isRecording && (
                <>
                  <span className="absolute w-28 h-28 rounded-full bg-[#D9AFA8]/45 animate-gentle-pulse" />
                  <span className="absolute w-36 h-36 rounded-full bg-[#C8B6D9]/30 animate-gentle-pulse" />
                </>
              )}
              <button
                type="button"
                onClick={handleToggleRecording}
                disabled={recorder.status === 'requesting'}
                aria-label={isRecording ? 'Stop recording' : 'Start voice recording'}
                className={`relative z-10 w-20 h-20 rounded-full flex items-center justify-center shadow-lg transition-all active:scale-95 ${
                  isRecording
                    ? 'bg-[#9A544E] text-[#FAF6F0] hover:bg-[#82443F]'
                    : 'bg-[#604B49] text-[#FAF6F0] hover:bg-[#4D3B39]'
                }`}
              >
                {recorder.status === 'requesting' ? (
                  <Loader2 className="w-7 h-7 animate-spin" />
                ) : isRecording ? (
                  <Square className="w-7 h-7 fill-current" />
                ) : (
                  <Mic className="w-8 h-8" />
                )}
              </button>
            </div>

            {/* Status & Duration */}
            <div className="flex items-center gap-3 text-sm font-medium text-[#604B49]">
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  isRecording ? 'bg-[#9A544E] animate-pulse' : 'bg-[#846E6B]/40'
                }`}
              />
              <span>
                {recorder.isTranscribingFallback && isAutoTranscribeRomanMode
                  ? isRomanHindi
                    ? 'Transcribing Roman Hindi audio…'
                    : 'Transcribing Hinglish audio…'
                  : isRecording
                    ? 'Recording'
                    : recorder.status === 'stopped'
                      ? 'Captured'
                      : recorder.status === 'denied'
                        ? 'Microphone Blocked'
                        : recorder.status === 'unsupported'
                          ? 'Recording Unsupported'
                          : 'Ready to listen'}
              </span>
              <span className="text-[#846E6B]">•</span>
              <span className="font-mono text-xs bg-[#E8DCD2]/70 px-2.5 py-0.5 rounded-full">
                {formatDuration(recorder.durationSeconds)}
              </span>
            </div>

            {/* Real-time Audio Waveform */}
            <div
              aria-hidden="true"
              className="mt-5 flex items-center justify-center gap-1.5 h-10"
            >
              {recorder.levels.map((lvl, idx) => (
                <span
                  key={idx}
                  style={{ height: `${Math.round(lvl * 38)}px` }}
                  className={`w-1.5 rounded-full transition-all duration-100 ${
                    isRecording ? 'bg-[#604B49]' : 'bg-[#D5C6BA]'
                  }`}
                />
              ))}
            </div>

            {recorder.statusMessage && (
              <p className="mt-3 text-xs sm:text-sm text-[#846E6B] max-w-md">
                {recorder.statusMessage}
              </p>
            )}

            {/* Live interim transcript preview */}
            {isRecording && recorder.interimTranscript && (
              <div
                dir={activeLangOption.direction || 'ltr'}
                className="mt-4 w-full rounded-2xl bg-[#E8DCD2]/50 border border-[#604B49]/10 px-4 py-2.5 text-sm italic text-[#604B49]/80"
              >
                {recorder.interimTranscript}…
              </div>
            )}

            {/* Roman Hindi / Hinglish Mode Hint */}
            {isAutoTranscribeRomanMode && (
              <p className="mt-3 text-[11px] text-[#846E6B] max-w-md">
                {e2eeEnabled
                  ? `Private E2EE mode: recorded ${isRomanHindi ? 'Roman Hindi' : 'Hinglish'} audio stays encrypted locally unless you explicitly tap Transcribe below.`
                  : isRomanHindi
                    ? 'Experimental Roman Hindi transcription: Hindi speech is transcribed in Latin script automatically when you stop recording.'
                    : 'Experimental Hinglish transcription: mixed Hindi-English speech is preserved automatically when you stop recording.'}
              </p>
            )}

            {/* Browser STT Notice or Permission Errors */}
            {(recorder.sttNotice ||
              recorder.status === 'denied' ||
              recorder.status === 'unsupported' ||
              recorder.status === 'error') && (
              <div className="mt-4 w-full rounded-2xl bg-[#D9AFA8]/25 border border-[#604B49]/15 px-4 py-3 text-left text-xs text-[#604B49] flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#9A544E]" />
                <div className="space-y-1">
                  <p>
                    {recorder.status === 'denied' ||
                    recorder.status === 'unsupported' ||
                    recorder.status === 'error'
                      ? recorder.statusMessage
                      : recorder.sttNotice}
                  </p>
                </div>
              </div>
            )}

            {/* Recorded Audio Preview + Server Fallback Transcription */}
            {recorder.audioUrl && (
              <div className="mt-5 w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/12 p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#604B49]">
                    <Volume2 className="w-4 h-4" />
                    <span>Recorded Voice Note</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#604B49] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attachAudio}
                        onChange={(e) => setAttachAudio(e.target.checked)}
                        className="accent-[#604B49] rounded"
                      />
                      <span>Save audio with diary entry</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        autoTranscribedBlobRef.current = null;
                        recorder.clearRecording();
                      }}
                      className="inline-flex items-center gap-1 text-xs text-[#9A544E] hover:underline ml-2"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Discard</span>
                    </button>
                  </div>
                </div>

                <audio controls src={recorder.audioUrl} className="w-full h-9" />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-[#846E6B]">
                    {e2eeEnabled
                      ? 'Optional AI boundary: tapping Transcribe sends only this clip to /api/transcribe (Groq/OpenAI). Saved diary text & audio remain E2EE.'
                      : isAutoTranscribeRomanMode
                        ? recorder.isTranscribingFallback
                          ? isRomanHindi
                            ? 'Transcribing Roman Hindi audio automatically…'
                            : 'Transcribing Hinglish audio automatically…'
                          : `${isRomanHindi ? 'Roman Hindi' : 'Hinglish'} audio auto-transcribes on stop. You can re-run if needed.`
                        : 'Need transcription for an unsupported language or mixed speech?'}
                  </span>
                  <button
                    type="button"
                    onClick={handleFallbackTranscribe}
                    disabled={recorder.isTranscribingFallback}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#C8B6D9]/55 hover:bg-[#C8B6D9]/80 px-3.5 py-1.5 text-xs font-medium text-[#604B49] transition-colors disabled:opacity-60"
                  >
                    {recorder.isTranscribingFallback ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {recorder.isTranscribingFallback
                        ? 'Transcribing…'
                        : e2eeEnabled
                          ? 'Transcribe Audio with AI'
                          : isRomanHindi
                            ? 'Re-run Roman Hindi Transcription'
                            : isHinglish
                              ? 'Re-run Hinglish Transcription'
                              : 'Transcribe Recorded Audio (Fallback)'}
                    </span>
                  </button>
                </div>

                {fallbackError && (
                  <p className="text-xs text-[#9A544E] text-left bg-[#FAF6F0] rounded-xl p-2.5 border border-[#9A544E]/20">
                    {fallbackError}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Journal Paper Editor */}
      <div className="paper-card rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#604B49]/10 pb-4">
          <div className="flex items-center gap-2 text-xs text-[#846E6B]">
            <Lock className="w-3.5 h-3.5 text-[#5D8570]" />
            <span>
              {e2eeEnabled
                ? 'End-to-end encrypted in your browser before saving'
                : 'Private by default — only you can read your diary'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#846E6B]" />
            <input
              type="datetime-local"
              aria-label="Entry date and time"
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="text-xs bg-transparent text-[#604B49] border border-[#604B49]/15 rounded-full px-3 py-1 focus:outline-none focus:border-[#604B49]"
            />
          </div>
        </div>

        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Give this page a gentle title (optional)…"
          className="w-full bg-transparent font-serif-display text-2xl sm:text-3xl font-medium text-[#604B49] placeholder:text-[#846E6B]/60 focus:outline-none"
        />

        <textarea
          rows={9}
          dir={activeLangOption.direction || 'ltr'}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={
            mode === 'voice'
              ? 'Your spoken words will appear here as you speak. You can edit or add anything at any time…'
              : 'Let your thoughts unfold on the page…'
          }
          className="w-full resize-y bg-transparent journal-ruled text-base sm:text-[17px] text-[#463533] placeholder:text-[#846E6B]/60 focus:outline-none min-h-[240px]"
        />

        {/* Mood Selector */}
        <div className="pt-2">
          <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-3">
            How does your heart feel right now?
          </p>
          <div className="flex flex-wrap gap-2">
            {displayMoods.map((m) => {
              const selected = selectedMoodId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() =>
                    setSelectedMoodId(selected ? null : m.id)
                  }
                  style={{
                    backgroundColor: selected ? m.color_hex : undefined,
                    borderColor: selected ? m.accent_hex : undefined,
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all ${
                    selected
                      ? 'text-[#463533] shadow-xs scale-[1.02]'
                      : 'bg-[#F5EEE5] border-[#604B49]/12 text-[#604B49] hover:bg-[#E8DCD2]/70'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: m.accent_hex }}
                  />
                  <span>{m.label}</span>
                  {selected && <Check className="w-3 h-3" />}
                </button>
              );
            })}
          </div>
          {moods.length === 0 && (
            <p className="mt-2 text-[11px] text-[#846E6B]">
              Mood tags sync with your database once Supabase schema is applied.
            </p>
          )}
        </div>

        {/* Tags & Photos */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-[#604B49]/10">
          {/* Tags */}
          <div>
            <label
              htmlFor="tag-input"
              className="block text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2"
            >
              Tags
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <TagIcon className="w-3.5 h-3.5 text-[#846E6B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="tag-input"
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddTag();
                    }
                  }}
                  placeholder="evening, rain, family…"
                  className="w-full rounded-full bg-[#F5EEE5] border border-[#604B49]/15 pl-8 pr-4 py-1.5 text-sm text-[#604B49] placeholder:text-[#846E6B]/60 focus:outline-none focus:border-[#604B49]"
                />
              </div>
              <button
                type="button"
                onClick={handleAddTag}
                className="rounded-full bg-[#E8DCD2] px-3.5 py-1.5 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4] transition-colors"
              >
                Add
              </button>
            </div>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                {tags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-full bg-[#C8B6D9]/35 px-3 py-1 text-xs text-[#604B49]"
                  >
                    #{t}
                    <button
                      type="button"
                      onClick={() =>
                        setTags((prev) => prev.filter((item) => item !== t))
                      }
                      aria-label={`Remove tag ${t}`}
                      className="hover:text-[#9A544E]"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Optional Photos */}
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2">
              Optional Memories (Photos)
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => handlePhotoSelect(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-full bg-[#F5EEE5] border border-dashed border-[#604B49]/25 px-4 py-2 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]/60 transition-colors"
            >
              <ImagePlus className="w-4 h-4" />
              <span>Attach photos ({photos.length}/4)</span>
            </button>

            {photoPreviews.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {photoPreviews.map((src, index) => (
                  <div key={src} className="relative w-16 h-16 rounded-xl overflow-hidden border border-[#604B49]/15">
                    <img src={src} alt="Attachment preview" className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() =>
                        setPhotos((prev) => prev.filter((_, i) => i !== index))
                      }
                      aria-label="Remove photo"
                      className="absolute top-1 right-1 w-5 h-5 rounded-full bg-[#463533]/80 text-[#FAF6F0] flex items-center justify-center"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Save Footer */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[#604B49]/10">
          <div className="flex flex-wrap items-center gap-5">
            <label className="inline-flex items-center gap-2 text-sm text-[#604B49] cursor-pointer">
              <input
                type="checkbox"
                checked={isFavorite}
                onChange={(e) => setIsFavorite(e.target.checked)}
                className="accent-[#604B49] rounded"
              />
              <span>Mark as a favorite memory</span>
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-[#604B49] cursor-pointer">
              <input
                type="checkbox"
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className="accent-[#604B49] rounded"
              />
              <span>Pin to top of My Diary</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-7 py-3 text-sm font-medium text-[#FAF6F0] shadow-sm hover:bg-[#4D3B39] transition-all disabled:opacity-60"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{saving ? 'Saving privately…' : 'Save Diary Entry'}</span>
          </button>
        </div>
      </div>
    </form>

    {content.trim().length > 0 && (
      <EntryTranslationPanel
        compact
        sourceText={content}
        sourceLanguage={language}
      />
    )}
    </div>
  );
}
