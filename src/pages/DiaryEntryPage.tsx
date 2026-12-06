import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Heart,
  Pin,
  Pencil,
  Trash2,
  Share2,
  Lock,
  Check,
  X,
  Loader2,
  ImagePlus,
  Sparkles,
  AlertCircle,
} from 'lucide-react';
import { ShareThoughtModal } from '../components/community/ShareThoughtModal';
import { DiaryMediaViewerModal } from '../components/diary/DiaryMediaViewerModal';
import { EntryTranslationPanel } from '../components/diary/EntryTranslationPanel';
import { AppShell } from '../components/ui/AppShell';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { SUPPORTED_LANGUAGES, getLanguageOption } from '../constants/languages';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDiaryLock } from '../contexts/useDiaryLock';
import { useDiaryEntryMedia } from '../hooks/useDiaryEntryMedia';
import {
  useEntryToggleController,
  type ToggleableEntryField,
} from '../hooks/useEntryToggleController';
import {
  deleteDiaryEntry,
  fetchDiaryEntryById,
  fetchMoods,
  isMediaAbortError,
  saveDiaryEntry,
  toggleDiaryFavorite,
  toggleDiaryPinned,
} from '../lib/diaryService';
import { formatJournalDate, formatJournalTime } from '../lib/formatters';
import type { DiaryEntry, Mood } from '../types/database';

export function DiaryEntryPage() {
  const { id } = useParams<{ id: string }>();
  const { user, configured, isDevPreview } = useAuth();
  const { status: lockStatus, sessionKeys } = useDiaryLock();
  const { toast } = useToast();
  const navigate = useNavigate();
  const canLoad = configured || isDevPreview;
  const e2eeEnabled = !isDevPreview && lockStatus !== 'unconfigured';
  const e2ee = useMemo(
    () => (isDevPreview ? undefined : { e2eeEnabled, sessionKeys }),
    [e2eeEnabled, isDevPreview, sessionKeys],
  );

  const [entry, setEntry] = useState<DiaryEntry | null>(null);
  const [moods, setMoods] = useState<Mood[]>([]);
  const [loading, setLoading] = useState(canLoad);
  const [loadError, setLoadError] = useState('');
  const {
    signedPhotos,
    signedAudioUrl,
    viewerPhoto,
    hydrateMedia,
    clearMedia,
    openPhotoViewer,
    closePhotoViewer,
  } = useDiaryEntryMedia({
    e2eeEnabled,
    lockStatus,
    sessionKeys,
    e2ee,
  });

  // Edit state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editLanguage, setEditLanguage] = useState('en-US');
  const [editMoodId, setEditMoodId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);
  const [editTagInput, setEditTagInput] = useState('');
  const [keptPhotoPaths, setKeptPhotoPaths] = useState<string[]>([]);
  const [newPhotoFiles, setNewPhotoFiles] = useState<File[]>([]);
  const [legacyPlaintextEditAck, setLegacyPlaintextEditAck] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const isLegacyPlaintextForE2eeUser = Boolean(
    entry && e2eeEnabled && (entry.encryption_version ?? 0) === 0,
  );

  // Dialogs
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    if (!id || !user || !canLoad) return;
    if (e2eeEnabled && !sessionKeys) {
      clearMedia();
      return;
    }
    let active = true;
    Promise.all([
      fetchDiaryEntryById(id, user.id, e2ee),
      fetchMoods().catch(() => []),
    ])
      .then(async ([row, moodRows]) => {
        if (!active) return;
        setMoods(moodRows);
        setEntry(row);
        if (row) {
          await hydrateMedia(row, user.id);
        } else {
          clearMedia();
        }
      })
      .catch((err) => {
        if (!active || isMediaAbortError(err)) return;
        const msg =
          err instanceof Error ? err.message : 'Unable to open diary page.';
        setLoadError(msg);
        toast(msg, 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      clearMedia();
    };
  }, [id, user, canLoad, e2eeEnabled, sessionKeys, e2ee, hydrateMedia, clearMedia, toast]);

  const startEditing = () => {
    if (!entry) return;
    setEditTitle(entry.title || '');
    setEditContent(entry.content);
    setEditLanguage(entry.spoken_language || 'en-US');
    setEditMoodId(entry.mood_id);
    const d = new Date(entry.entry_date);
    const tzOffset = d.getTimezoneOffset() * 60000;
    setEditDate(new Date(d.getTime() - tzOffset).toISOString().slice(0, 16));
    setEditTags((entry.tags ?? []).map((t) => t.name));
    setKeptPhotoPaths(entry.photo_paths ?? []);
    setNewPhotoFiles([]);
    setLegacyPlaintextEditAck(false);
    setEditing(true);
  };

  const cancelEditing = () => {
    setEditing(false);
    setLegacyPlaintextEditAck(false);
    setNewPhotoFiles([]);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !entry) return;
    if (!editContent.trim()) {
      toast('Entry content cannot be empty.', 'info');
      return;
    }
    if (isLegacyPlaintextForE2eeUser && !legacyPlaintextEditAck) {
      toast(
        'Confirm saving in legacy plaintext (v0), or encrypt legacy entries in Profile → Private Diary Lock first.',
        'info',
      );
      return;
    }

    setSavingEdit(true);
    try {
      const updated = await saveDiaryEntry({
        userId: user.id,
        entryId: entry.id,
        title: editTitle.trim() || null,
        content: editContent.trim(),
        spokenLanguage: editLanguage,
        inputMode: entry.input_mode,
        moodId: moods.some((m) => m.id === editMoodId) ? editMoodId : null,
        entryDate: new Date(editDate).toISOString(),
        isFavorite: entry.is_favorite,
        isPinned: entry.is_pinned,
        tags: editTags,
        existingPhotoPaths: keptPhotoPaths,
        newPhotoFiles,
        existingAudioPath: entry.audio_path,
        audioDurationSeconds: entry.audio_duration_seconds,
        e2ee,
        confirmLegacyPlaintextEdit: isLegacyPlaintextForE2eeUser
          ? legacyPlaintextEditAck
          : undefined,
      });
      setEntry(updated);
      await hydrateMedia(updated, user.id);
      setLegacyPlaintextEditAck(false);
      setEditing(false);
      toast('Diary page updated.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to update page.',
        'error',
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const { executeToggle } = useEntryToggleController();

  const applyEntryToggleField = useCallback(
    (entryId: string, field: ToggleableEntryField, value: boolean) => {
      setEntry((prev) =>
        prev && prev.id === entryId ? { ...prev, [field]: value } : prev,
      );
    },
    [],
  );

  const handleToggleFav = async () => {
    if (!user || !entry) return;
    const outcome = await executeToggle({
      entry,
      field: 'is_favorite',
      applyFieldState: applyEntryToggleField,
      persist: (entryId, nextValue) =>
        toggleDiaryFavorite(entryId, user.id, nextValue, e2ee),
    });
    if (outcome.status === 'committed') {
      toast(
        outcome.nextValue ? 'Added to favorites.' : 'Removed from favorites.',
        'info',
      );
    } else if (outcome.status === 'rolled_back') {
      toast('Could not update favorite.', 'error');
    }
  };

  const handleTogglePinned = async () => {
    if (!user || !entry) return;
    const outcome = await executeToggle({
      entry,
      field: 'is_pinned',
      applyFieldState: applyEntryToggleField,
      persist: (entryId, nextValue) =>
        toggleDiaryPinned(entryId, user.id, nextValue, e2ee),
    });
    if (outcome.status === 'committed') {
      toast(
        outcome.nextValue ? 'Pinned to top of My Diary.' : 'Unpinned entry.',
        'info',
      );
    } else if (outcome.status === 'rolled_back') {
      toast('Could not update pin state.', 'error');
    }
  };

  const handleDelete = async () => {
    if (!user || !entry) return;
    setDeleting(true);
    try {
      await deleteDiaryEntry(entry, user.id, e2ee);
      clearMedia();
      toast('Diary entry deleted.', 'success');
      navigate('/diary', { replace: true });
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to delete entry.',
        'error',
      );
      setDeleting(false);
    }
  };

  const langOption = getLanguageOption(entry?.spoken_language);

  return (
    <AppShell>
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/diary"
            className="inline-flex items-center gap-1.5 text-sm text-[#846E6B] hover:text-[#604B49]"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to My Diary</span>
          </Link>

          {entry && !editing && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleTogglePinned()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-3.5 py-1.5 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]/60"
              >
                <Pin
                  className={`w-3.5 h-3.5 ${
                    entry.is_pinned
                      ? 'fill-[#604B49] text-[#604B49]'
                      : 'text-[#846E6B]'
                  }`}
                />
                <span>{entry.is_pinned ? 'Pinned' : 'Pin'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleToggleFav()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-3.5 py-1.5 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]/60"
              >
                <Heart
                  className={`w-3.5 h-3.5 ${
                    entry.is_favorite
                      ? 'fill-[#D9AFA8] text-[#9A544E]'
                      : 'text-[#846E6B]'
                  }`}
                />
                <span>{entry.is_favorite ? 'Favorited' : 'Favorite'}</span>
              </button>

              <button
                type="button"
                onClick={startEditing}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-3.5 py-1.5 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]/60"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit</span>
              </button>

              <button
                type="button"
                onClick={() => setShareOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#C8B6D9]/45 px-3.5 py-1.5 text-xs font-medium text-[#463533] hover:bg-[#C8B6D9]/70"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share a Thought</span>
              </button>

              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF6F0] border border-[#9A544E]/25 px-3.5 py-1.5 text-xs font-medium text-[#9A544E] hover:bg-[#D9AFA8]/25"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <LoadingSpinner label="Opening this page…" />
        ) : loadError ? (
          <EmptyState
            icon={<AlertCircle className="w-6 h-6 text-[#9A544E]" />}
            title="Unable to open this page"
            description={loadError}
            action={
              <Link
                to="/diary"
                className="rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
              >
                Return to My Diary
              </Link>
            }
          />
        ) : !entry ? (
          <EmptyState
            icon={<Lock className="w-6 h-6" />}
            title="Page not found"
            description="This diary entry does not exist or belongs strictly to another account."
            action={
              <Link
                to="/diary"
                className="rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
              >
                Return to My Diary
              </Link>
            }
          />
        ) : editing ? (
          <form onSubmit={handleSaveEdit} className="paper-card rounded-[2rem] p-6 sm:p-9 space-y-5">
            <div className="flex items-center justify-between border-b border-[#604B49]/10 pb-3">
              <h2 className="font-serif-display text-2xl font-semibold text-[#463533]">
                Editing Page
              </h2>
              <button
                type="button"
                onClick={cancelEditing}
                className="text-xs text-[#846E6B] hover:text-[#604B49]"
              >
                Cancel
              </button>
            </div>

            {isLegacyPlaintextForE2eeUser && (
              <div
                role="alert"
                data-testid="legacy-v0-edit-warning"
                className="rounded-2xl bg-[#D9AFA8]/25 border border-[#9A544E]/25 px-4 py-3.5 space-y-2.5 text-xs text-[#463533]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-[#9A544E] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold text-[#604B49]">
                      Legacy unencrypted entry (v0)
                    </p>
                    <p className="leading-relaxed text-[#604B49]">
                      Saving edits here keeps this entry in unencrypted legacy plaintext format.
                      Diarine never silently migrates or converts legacy entries during editing.
                    </p>
                  </div>
                </div>
                <label className="flex items-start gap-2 cursor-pointer text-[#463533]">
                  <input
                    type="checkbox"
                    checked={legacyPlaintextEditAck}
                    onChange={(e) => setLegacyPlaintextEditAck(e.target.checked)}
                    aria-label="Confirm saving edits in legacy plaintext format"
                    className="mt-0.5 accent-[#604B49]"
                  />
                  <span>
                    I understand this save updates the entry in legacy plaintext (v0) without
                    encrypting or migrating it.
                  </span>
                </label>
                <div>
                  <Link
                    to="/profile"
                    className="inline-flex items-center gap-1.5 font-medium text-[#604B49] underline hover:text-[#463533]"
                  >
                    Encrypt legacy entries in Profile → Private Diary Lock
                  </Link>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#846E6B] mb-1">Date & Time</label>
                <input
                  type="datetime-local"
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#463533]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#846E6B] mb-1">Language</label>
                <select
                  value={editLanguage}
                  onChange={(e) => setEditLanguage(e.target.value)}
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#463533]"
                >
                  {SUPPORTED_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label} — {l.nativeName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Title (optional)…"
              className="w-full bg-transparent font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533] focus:outline-none border-b border-[#604B49]/10 pb-2"
            />

            <textarea
              rows={9}
              dir={getLanguageOption(editLanguage).direction || 'ltr'}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              className="w-full journal-ruled bg-transparent text-base text-[#463533] focus:outline-none min-h-[240px]"
            />

            {/* Moods */}
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2">
                Mood
              </p>
              <div className="flex flex-wrap gap-2">
                {moods.map((m) => {
                  const active = editMoodId === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setEditMoodId(active ? null : m.id)}
                      style={{
                        backgroundColor: active ? m.color_hex : undefined,
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs border ${
                        active
                          ? 'border-[#604B49] text-[#463533]'
                          : 'bg-[#F5EEE5] border-[#604B49]/15 text-[#604B49]'
                      }`}
                    >
                      <span>{m.label}</span>
                      {active && <Check className="w-3 h-3" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tags */}
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2">
                Tags
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={editTagInput}
                  onChange={(e) => setEditTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const clean = editTagInput.trim().toLowerCase().replace(/^#/, '');
                      if (clean && !editTags.includes(clean)) {
                        setEditTags((prev) => [...prev, clean]);
                      }
                      setEditTagInput('');
                    }
                  }}
                  placeholder="Add a tag and press Enter…"
                  className="flex-1 rounded-full bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-1.5 text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {editTags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-full bg-[#C8B6D9]/35 px-3 py-0.5 text-xs"
                  >
                    #{t}
                    <button
                      type="button"
                      onClick={() =>
                        setEditTags((prev) => prev.filter((item) => item !== t))
                      }
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>

            {/* Photos */}
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2">
                Photos
              </p>
              <div className="flex flex-wrap gap-3 items-center">
                {signedPhotos
                  .filter((sp) => keptPhotoPaths.includes(sp.path))
                  .map((sp) => (
                    <div
                      key={sp.path}
                      className="relative w-16 h-16 rounded-xl overflow-hidden border border-[#604B49]/15"
                    >
                      <img src={sp.url} alt="" className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() =>
                          setKeptPhotoPaths((prev) =>
                            prev.filter((p) => p !== sp.path),
                          )
                        }
                        className="absolute top-1 right-1 w-5 h-5 rounded-full bg-[#463533]/80 text-[#FAF6F0] flex items-center justify-center"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                <label className="inline-flex items-center gap-1.5 rounded-full bg-[#F5EEE5] border border-dashed border-[#604B49]/25 px-3.5 py-2 text-xs cursor-pointer">
                  <ImagePlus className="w-4 h-4" />
                  <span>Add photos ({newPhotoFiles.length} new)</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (!e.target.files) return;
                      setNewPhotoFiles((prev) =>
                        [...prev, ...Array.from(e.target.files!)].slice(0, 4),
                      );
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-3 border-t border-[#604B49]/10">
              <button
                type="button"
                onClick={cancelEditing}
                className="rounded-full px-4 py-2 text-sm text-[#604B49] hover:bg-[#E8DCD2]/70"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-6 py-2.5 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
              >
                {savingEdit && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save Changes</span>
              </button>
            </div>
          </form>
        ) : (
          /* Journal Page Reading View */
          <article className="paper-card rounded-[2rem] p-7 sm:p-11 space-y-6">
            <header className="border-b border-[#604B49]/12 pb-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#846E6B]">
                <span className="font-handwritten text-xl text-[#604B49]">
                  {formatJournalDate(entry.entry_date)} •{' '}
                  {formatJournalTime(entry.entry_date)}
                </span>
                <div className="flex items-center gap-2">
                  {entry.is_pinned && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#E8DCD2] px-2.5 py-1 text-[11px] font-medium text-[#604B49]">
                      <Pin className="w-3 h-3" /> Pinned
                    </span>
                  )}
                  {entry.mood && (
                    <span
                      style={{ backgroundColor: entry.mood.color_hex }}
                      className="rounded-full px-3 py-1 text-xs font-medium text-[#463533]"
                    >
                      {entry.mood.label}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#DCE8E1]/60 px-2.5 py-1 text-[11px] text-[#463533]">
                    <Lock className="w-3 h-3 text-[#5D8570]" />
                    {(entry.encryption_version ?? 0) >= 1
                      ? 'End-to-End Encrypted'
                      : e2eeEnabled
                        ? 'Legacy Unencrypted'
                        : 'Private'}
                  </span>
                </div>
              </div>

              <h1
                dir={langOption.direction || 'ltr'}
                className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533] leading-tight [overflow-wrap:anywhere]"
              >
                {entry.title || 'Untitled page'}
              </h1>

              <p className="text-xs text-[#846E6B]">
                Captured via {entry.input_mode === 'voice' ? 'voice' : 'writing'} in{' '}
                {langOption.label} ({langOption.nativeName})
              </p>

              {isLegacyPlaintextForE2eeUser && (
                <div
                  role="status"
                  data-testid="legacy-v0-notice"
                  className="rounded-2xl bg-[#F5EEE5] border border-[#604B49]/20 px-4 py-3 text-xs text-[#604B49] flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-[#9A544E] shrink-0 mt-0.5" />
                    <span>
                      Stored in <strong>legacy plaintext (v0)</strong> from before Private Diary
                      Lock was enabled.
                    </span>
                  </div>
                  <Link
                    to="/profile"
                    className="font-medium underline text-[#463533] hover:text-[#604B49]"
                  >
                    Encrypt legacy entries
                  </Link>
                </div>
              )}
            </header>

            {signedAudioUrl && (
              <div className="rounded-2xl bg-[#F5EEE5] border border-[#604B49]/12 p-4 space-y-2">
                <p className="text-xs font-medium text-[#604B49]">
                  Original Voice Recording
                </p>
                <audio controls src={signedAudioUrl} className="w-full h-9" />
              </div>
            )}

            <div
              dir={langOption.direction || 'ltr'}
              className="journal-ruled text-base sm:text-[17px] text-[#463533] whitespace-pre-line [overflow-wrap:anywhere] min-h-[160px]"
            >
              {entry.content}
            </div>

            {signedPhotos.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                {signedPhotos.map((p, index) => (
                  <button
                    key={p.path}
                    type="button"
                    onClick={() => openPhotoViewer(p.path)}
                    aria-label={`Open diary photo ${index + 1} in in-app viewer`}
                    className="group block w-full text-left rounded-2xl overflow-hidden border border-[#604B49]/15 bg-[#F5EEE5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#604B49]"
                  >
                    <img
                      src={p.url}
                      alt={`Diary memory attachment ${index + 1}`}
                      className="w-full h-56 object-cover group-hover:scale-[1.02] transition-transform"
                    />
                  </button>
                ))}
              </div>
            )}

            {(entry.tags?.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-2 pt-3 border-t border-[#604B49]/10">
                {entry.tags!.map((tag) => (
                  <span
                    key={tag.id}
                    className="rounded-full bg-[#C8B6D9]/35 px-3 py-1 text-xs text-[#604B49]"
                  >
                    #{tag.name}
                  </span>
                ))}
              </div>
            )}

            <footer className="pt-4 border-t border-[#604B49]/10 flex flex-wrap items-center justify-between gap-3 text-xs text-[#846E6B]">
              <span>
                Your diary never auto-publishes. Want to share just a piece of this?
              </span>
              <button
                type="button"
                onClick={() => setShareOpen(true)}
                className="inline-flex items-center gap-1.5 text-[#604B49] font-medium hover:underline"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#7D6A9C]" />
                <span>Share a Thought</span>
              </button>
            </footer>
          </article>
        )}

        {!editing && entry && (
          <EntryTranslationPanel
            entryId={entry.id}
            userId={user?.id}
            sourceText={entry.content}
            sourceLanguage={entry.spoken_language}
            entryEncryptionVersion={entry.encryption_version ?? 0}
          />
        )}
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Delete this diary page?"
        description="This will permanently remove the entry and any attached voice recording or photos from your private diary."
        confirmLabel="Delete Forever"
        tone="danger"
        loading={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      {entry && (
        <ShareThoughtModal
          open={shareOpen}
          initialContent={entry.content.slice(0, 600)}
          initialLanguage={entry.spoken_language}
          sourceEntryId={entry.id}
          allowPrivateOption={false}
          onClose={() => setShareOpen(false)}
        />
      )}

      <DiaryMediaViewerModal photo={viewerPhoto} onClose={closePhotoViewer} />
    </AppShell>
  );
}
