import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  Copy,
  Languages,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { DmkSessionKeys } from '../../crypto/index.ts';
import { getLanguageOption } from '../../constants/languages';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useDiaryLock } from '../../contexts/useDiaryLock';
import { computeEffectiveTranslationSourceHash } from '../../lib/diaryCrypto';
import {
  deleteEntryTranslation,
  fetchEntryTranslations,
  translateDiaryText,
  upsertEntryTranslation,
} from '../../lib/diaryService';
import type {
  EntryTranslation,
  TranslationTargetLanguage,
} from '../../types/database';

interface TargetLanguageOption {
  code: TranslationTargetLanguage;
  label: string;
  nativeName: string;
  direction: 'ltr' | 'rtl';
}

const TARGET_LANGUAGES: TargetLanguageOption[] = [
  { code: 'en', label: 'English', nativeName: 'English', direction: 'ltr' },
  { code: 'hi', label: 'Hindi', nativeName: 'हिन्दी', direction: 'ltr' },
  { code: 'te', label: 'Telugu', nativeName: 'తెలుగు', direction: 'ltr' },
  { code: 'ur', label: 'Urdu', nativeName: 'اردو', direction: 'rtl' },
];

function getTargetLanguageMeta(code: TranslationTargetLanguage): TargetLanguageOption {
  return (
    TARGET_LANGUAGES.find((t) => t.code === code) ?? {
      code,
      label: code.toUpperCase(),
      nativeName: code,
      direction: code === 'ur' ? 'rtl' : 'ltr',
    }
  );
}

interface ActiveTranslationDraft {
  targetLanguage: TranslationTargetLanguage;
  translatedText: string;
  sourceHash: string;
  provider: string;
  modelUsed?: string;
  detectedSourceLanguage?: string;
}

export interface EntryTranslationPanelProps {
  sourceText: string;
  sourceLanguage: string;
  entryId?: string;
  userId?: string;
  compact?: boolean;
  entryEncryptionVersion?: number;
  sessionKeysOverride?: DmkSessionKeys | null;
}

export function EntryTranslationPanel({
  sourceText,
  sourceLanguage,
  entryId,
  userId,
  compact = false,
  entryEncryptionVersion = 0,
  sessionKeysOverride,
}: EntryTranslationPanelProps) {
  const { isDevPreview } = useAuth();
  const { status: lockStatus, sessionKeys: contextSessionKeys } = useDiaryLock();
  const { toast } = useToast();
  const effectiveSessionKeys =
    sessionKeysOverride !== undefined ? sessionKeysOverride : contextSessionKeys;
  const e2ee = useMemo(
    () =>
      isDevPreview
        ? undefined
        : {
            e2eeEnabled: lockStatus !== 'unconfigured',
            sessionKeys: effectiveSessionKeys,
          },
    [effectiveSessionKeys, isDevPreview, lockStatus],
  );
  const isEncryptedEntry =
    !isDevPreview && entryEncryptionVersion >= 1 && Boolean(effectiveSessionKeys);

  const [targetLanguage, setTargetLanguage] =
    useState<TranslationTargetLanguage>('en');
  const [translating, setTranslating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [currentHash, setCurrentHash] = useState<string>('');
  const [draft, setDraft] = useState<ActiveTranslationDraft | null>(null);
  const [savedTranslations, setSavedTranslations] = useState<EntryTranslation[]>(
    [],
  );

  const translateInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);

  const canPersist = Boolean(entryId && userId);
  const trimmedSource = sourceText.trim();

  // Compute deterministic digest (domain-separated HMAC when E2EE, SHA-256 when v0)
  // so saved translations surface a stale indicator if the entry was edited.
  useEffect(() => {
    if (!trimmedSource) return;
    if (entryEncryptionVersion >= 1 && !effectiveSessionKeys) return;
    let active = true;
    void computeEffectiveTranslationSourceHash({
      isEncryptedEntry,
      sourceText: trimmedSource,
      userId,
      sessionKeys: effectiveSessionKeys,
    }).then((hash) => {
      if (active) setCurrentHash(hash);
    });
    return () => {
      active = false;
    };
  }, [effectiveSessionKeys, entryEncryptionVersion, isEncryptedEntry, trimmedSource, userId]);

  useEffect(() => {
    if (!entryId || !userId) return;
    if (!isDevPreview && lockStatus !== 'unconfigured' && !effectiveSessionKeys) return;
    let active = true;
    void Promise.resolve()
      .then(() => {
        if (active) setLoadingSaved(true);
        return fetchEntryTranslations(entryId, userId, e2ee);
      })
      .then((list) => {
        if (active) setSavedTranslations(list);
      })
      .catch(() => {
        // Table might not be migrated yet in an older environment; keep optional UI non-blocking.
        if (active) setSavedTranslations([]);
      })
      .finally(() => {
        if (active) setLoadingSaved(false);
      });
    return () => {
      active = false;
    };
  }, [e2ee, effectiveSessionKeys, entryId, isDevPreview, lockStatus, userId]);

  const effectiveHash = trimmedSource ? currentHash : '';
  const visibleSavedTranslations = canPersist ? savedTranslations : [];

  const runTranslation = async (lang: TranslationTargetLanguage) => {
    if (!trimmedSource) {
      setErrorMsg('Write or record some diary words before translating.');
      return;
    }
    if (translateInFlightRef.current) return;

    translateInFlightRef.current = true;
    setTranslating(true);
    setErrorMsg('');
    setTargetLanguage(lang);

    try {
      const [result, hash] = await Promise.all([
        translateDiaryText({
          text: trimmedSource,
          sourceLanguage,
          targetLanguage: lang,
          entryId,
        }),
        computeEffectiveTranslationSourceHash({
          isEncryptedEntry,
          sourceText: trimmedSource,
          userId,
          sessionKeys: effectiveSessionKeys,
        }),
      ]);

      setCurrentHash(hash);
      setDraft({
        targetLanguage: lang,
        translatedText: result.translatedText,
        sourceHash: hash,
        provider: result.provider,
        modelUsed: result.modelUsed,
        detectedSourceLanguage: result.detectedSourceLanguage,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to translate right now. Your original entry is untouched.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      translateInFlightRef.current = false;
      setTranslating(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!draft || !entryId || !userId || saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setErrorMsg('');
    try {
      const saved = await upsertEntryTranslation({
        entryId,
        userId,
        sourceLanguage,
        targetLanguage: draft.targetLanguage,
        sourceContentHash: draft.sourceHash,
        translatedText: draft.translatedText,
        provider: draft.provider,
        e2ee,
      });
      setSavedTranslations((prev) => {
        const filtered = prev.filter(
          (item) =>
            item.id !== saved.id &&
            item.target_language !== saved.target_language,
        );
        return [saved, ...filtered];
      });
      toast('Translation saved alongside original entry.', 'success');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not save translation right now.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleDeleteSaved = async (translationId: string) => {
    if (!userId || deletingId) return;
    setDeletingId(translationId);
    try {
      await deleteEntryTranslation(translationId, userId, e2ee);
      setSavedTranslations((prev) => prev.filter((t) => t.id !== translationId));
      toast('Saved translation removed.', 'info');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to delete translation.',
        'error',
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast('Translated text copied.', 'success');
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      toast('Could not access clipboard.', 'error');
    }
  };

  const sourceMeta = getLanguageOption(sourceLanguage);
  const draftMeta = draft ? getTargetLanguageMeta(draft.targetLanguage) : null;
  const draftIsOutdated =
    Boolean(draft && effectiveHash && draft.sourceHash !== effectiveHash);

  return (
    <section
      aria-label="Optional entry translation"
      className={`rounded-3xl border border-[#604B49]/12 bg-[#FAF6F0]/90 ${
        compact ? 'p-5 space-y-4' : 'p-6 sm:p-7 space-y-5'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#604B49]">
            <Languages className="w-4 h-4 text-[#7D6A9C]" />
            <span>Optional Translation</span>
          </div>
          <p className="text-xs text-[#846E6B]">
            Your original entry stays private and unchanged. Tapping Translate
            explicitly sends only the selected text through Diarine’s server to AI
            translation (Groq primary, with OpenAI fallback if enabled) — an external
            AI processing boundary — and does not train models on your diary.
            {isEncryptedEntry
              ? ' Saved translations are encrypted in your browser before storage.'
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Target translation language"
            value={targetLanguage}
            onChange={(e) => {
              setErrorMsg('');
              setTargetLanguage(e.target.value as TranslationTargetLanguage);
            }}
            disabled={translating}
            className="rounded-full bg-[#F5EEE5] border border-[#604B49]/20 px-3.5 py-2 text-xs font-medium text-[#604B49] focus:outline-none focus:border-[#604B49] disabled:opacity-60"
          >
            {TARGET_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label} — {lang.nativeName}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void runTranslation(targetLanguage)}
            disabled={translating || !trimmedSource}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#604B49] px-4 py-2 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-colors disabled:opacity-50"
          >
            {translating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Languages className="w-3.5 h-3.5" />
            )}
            <span>{translating ? 'Translating…' : 'Translate'}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-2xl bg-[#D9AFA8]/20 border border-[#9A544E]/25 px-4 py-3 text-xs text-[#9A544E] flex flex-wrap items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void runTranslation(targetLanguage)}
            disabled={translating || !trimmedSource}
            className="inline-flex items-center gap-1 rounded-full bg-[#FAF6F0] border border-[#9A544E]/30 px-3 py-1 text-[11px] font-medium text-[#9A544E] hover:bg-[#F5EEE5] transition-colors disabled:opacity-50"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Live Preview Draft (separate from Original Entry) */}
      {draft && draftMeta && (
        <div className="rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
                Source: {sourceMeta.label}
                {draft.detectedSourceLanguage
                  ? ` (Detected: ${draft.detectedSourceLanguage.toUpperCase()})`
                  : ''}
              </span>
              <span className="inline-flex items-center rounded-full bg-[#C8B6D9]/45 px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
                Target: {draftMeta.label} ({draftMeta.nativeName})
              </span>
              {draftIsOutdated && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#E6C891]/45 px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
                  <AlertTriangle className="w-3 h-3 text-[#9A544E]" />
                  Original text changed — re-translate to update
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopy(draft.translatedText, 'draft')}
                className="inline-flex items-center gap-1 rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-3 py-1 text-xs text-[#604B49] hover:border-[#604B49]/40 transition-colors"
              >
                {copiedKey === 'draft' ? (
                  <Check className="w-3.5 h-3.5 text-[#5D8570]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'draft' ? 'Copied' : 'Copy'}</span>
              </button>

              {canPersist && (
                <button
                  type="button"
                  onClick={() => void handleSaveDraft()}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#604B49] px-3.5 py-1 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-colors disabled:opacity-60"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <BookmarkCheck className="w-3.5 h-3.5" />
                  )}
                  <span>{saving ? 'Saving…' : 'Save Translation'}</span>
                </button>
              )}
            </div>
          </div>

          <p
            dir={draftMeta.direction}
            className="text-sm sm:text-[15px] leading-relaxed text-[#463533] whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {draft.translatedText}
          </p>

          {!canPersist && (
            <p className="text-[11px] text-[#846E6B]">
              Save this diary entry first if you want to store translations with it permanently.
            </p>
          )}
        </div>
      )}

      {/* Saved Translations List */}
      {canPersist && (loadingSaved || visibleSavedTranslations.length > 0) && (
        <div className="space-y-2.5 pt-2 border-t border-[#604B49]/10">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#846E6B]">
              Saved Translations ({visibleSavedTranslations.length})
            </h3>
            {loadingSaved && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#846E6B]" />
            )}
          </div>

          <div className="space-y-3">
            {visibleSavedTranslations.map((item) => {
              const meta = getTargetLanguageMeta(item.target_language);
              const isStale = Boolean(
                effectiveHash && item.source_content_hash !== effectiveHash,
              );
              return (
                <div
                  key={item.id}
                  className="rounded-2xl bg-[#E8DCD2]/40 border border-[#604B49]/12 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
                        {meta.label} ({meta.nativeName})
                      </span>
                      {isStale && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#E6C891]/50 px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
                          <AlertTriangle className="w-3 h-3 text-[#9A544E]" />
                          Original entry edited since saved
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isStale && (
                        <button
                          type="button"
                          onClick={() => void runTranslation(item.target_language)}
                          disabled={translating}
                          className="inline-flex items-center gap-1 rounded-full bg-[#FAF6F0] border border-[#604B49]/20 px-2.5 py-1 text-[11px] font-medium text-[#604B49] hover:border-[#604B49]/45 transition-colors disabled:opacity-60"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Re-translate</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(item.translated_text, item.id)
                        }
                        className="inline-flex items-center gap-1 rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-2.5 py-1 text-[11px] text-[#604B49] hover:border-[#604B49]/40 transition-colors"
                      >
                        {copiedKey === item.id ? (
                          <Check className="w-3 h-3 text-[#5D8570]" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedKey === item.id ? 'Copied' : 'Copy'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSaved(item.id)}
                        disabled={deletingId === item.id}
                        aria-label={`Delete ${meta.label} translation`}
                        className="inline-flex items-center justify-center rounded-full p-1.5 text-[#846E6B] hover:text-[#9A544E] hover:bg-[#FAF6F0] transition-colors disabled:opacity-50"
                      >
                        {deletingId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <p
                    dir={meta.direction}
                    className="text-sm leading-relaxed text-[#463533] whitespace-pre-wrap [overflow-wrap:anywhere]"
                  >
                    {item.translated_text}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
