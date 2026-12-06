import { useEffect, useState } from 'react';
import { Globe, HatGlasses, Lock, X, Loader2 } from 'lucide-react';
import { THOUGHT_CATEGORIES } from '../../constants/moods';
import { SUPPORTED_LANGUAGES } from '../../constants/languages';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useDiaryLock } from '../../contexts/useDiaryLock';
import { publishThought, saveDiaryEntry } from '../../lib/diaryService';
import type { ThoughtCategory } from '../../types/database';

type ShareChoice = 'private' | 'anonymous' | 'public';

interface ShareThoughtModalProps {
  open: boolean;
  initialContent?: string;
  initialLanguage?: string;
  sourceEntryId?: string | null;
  allowPrivateOption?: boolean;
  onClose: () => void;
  onPublished?: () => void;
}

export function ShareThoughtModal({
  open,
  initialContent = '',
  initialLanguage = 'en-US',
  sourceEntryId = null,
  allowPrivateOption = true,
  onClose,
  onPublished,
}: ShareThoughtModalProps) {
  const { user, profile, isDevPreview } = useAuth();
  const { status: lockStatus, sessionKeys } = useDiaryLock();
  const { toast } = useToast();
  const e2ee = isDevPreview
    ? undefined
    : { e2eeEnabled: lockStatus !== 'unconfigured', sessionKeys };

  const [content, setContent] = useState(initialContent);
  const [category, setCategory] = useState<ThoughtCategory>('Life');
  const [language, setLanguage] = useState(initialLanguage);
  const [choice, setChoice] = useState<ShareChoice>(
    sourceEntryId ? 'anonymous' : 'anonymous',
  );
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setContent(initialContent);
      setLanguage(initialLanguage || profile?.preferred_language || 'en-US');
      setConfirmed(false);
      setChoice('anonymous');
    }
  }, [open, initialContent, initialLanguage, profile?.preferred_language]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      toast('Please sign in to share a thought.', 'error');
      return;
    }
    if (!content.trim()) {
      toast('Write a few words first.', 'info');
      return;
    }
    if (choice !== 'private' && !confirmed) {
      toast('Please confirm that you want to share this thought publicly.', 'info');
      return;
    }

    setSubmitting(true);
    try {
      if (choice === 'private') {
        if (!sourceEntryId) {
          await saveDiaryEntry({
            userId: user.id,
            content: content.trim(),
            spokenLanguage: language,
            inputMode: 'text',
            e2ee,
          });
          toast('Kept privately in your diary.', 'success');
        } else {
          toast('Your diary entry remains completely private.', 'info');
        }
      } else {
        await publishThought({
          userId: user.id,
          content: content.trim(),
          category,
          visibility: choice,
          language,
          sourceEntryId,
        });
        toast(
          choice === 'anonymous'
            ? 'Shared anonymously to Little Thoughts.'
            : 'Shared to Little Thoughts with your pen name.',
          'success',
        );
      }
      onPublished?.();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not share thought.';
      toast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-thought-title"
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-[#463533]/40 p-3 sm:p-4 backdrop-blur-[2px] overflow-y-auto"
    >
      <div className="paper-card w-full max-w-lg rounded-[2rem] p-5 sm:p-7 my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 border-b border-[#604B49]/10 pb-4">
          <div>
            <h2
              id="share-thought-title"
              className="font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533]"
            >
              {sourceEntryId ? 'Share a Thought from Your Page' : 'Share a Little Thought'}
            </h2>
            <p className="text-xs text-[#846E6B] mt-1">
              {sourceEntryId
                ? 'Publishing creates an intentional unencrypted community copy of ONLY the excerpt below. Your encrypted diary entry, media, and keys stay strictly private.'
                : 'Choose whether to keep this private in your diary or share a copy with the Little Thoughts community.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-full p-2 text-[#846E6B] hover:bg-[#E8DCD2]/60 hover:text-[#604B49] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 mt-5">
          <div>
            <label
              htmlFor="share-thought-textarea"
              className="block text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2"
            >
              Your thought ({content.length}/2000)
            </label>
            <textarea
              id="share-thought-textarea"
              rows={4}
              maxLength={2000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Write or refine the thought you wish to hold or share…"
              className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-4 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="share-category"
                className="block text-xs font-medium text-[#604B49] mb-1.5"
              >
                Category
              </label>
              <select
                id="share-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as ThoughtCategory)}
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#604B49] focus:outline-none"
              >
                {THOUGHT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="share-language"
                className="block text-xs font-medium text-[#604B49] mb-1.5"
              >
                Language
              </label>
              <select
                id="share-language"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#604B49] focus:outline-none"
              >
                {SUPPORTED_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} — {l.nativeName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 3 Sharing Options */}
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-[#846E6B] mb-2.5">
              Visibility
            </p>
            <div className="grid grid-cols-1 gap-2">
              {allowPrivateOption && (
                <button
                  type="button"
                  onClick={() => setChoice('private')}
                  className={`flex items-start gap-3 rounded-2xl p-3 text-left border transition-all ${
                    choice === 'private'
                      ? 'bg-[#DCE8E1]/60 border-[#5D8570]'
                      : 'bg-[#F5EEE5] border-[#604B49]/12 hover:bg-[#E8DCD2]/60'
                  }`}
                >
                  <Lock className="w-4 h-4 mt-0.5 text-[#5D8570] shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-[#463533]">
                      Private (Diary only)
                    </p>
                    <p className="text-xs text-[#846E6B]">
                      Keep this strictly in your personal diary. Nothing is published.
                    </p>
                  </div>
                </button>
              )}

              <button
                type="button"
                onClick={() => setChoice('anonymous')}
                className={`flex items-start gap-3 rounded-2xl p-3 text-left border transition-all ${
                  choice === 'anonymous'
                    ? 'bg-[#C8B6D9]/40 border-[#7D6A9C]'
                    : 'bg-[#F5EEE5] border-[#604B49]/12 hover:bg-[#E8DCD2]/60'
                }`}
              >
                <HatGlasses className="w-4 h-4 mt-0.5 text-[#7D6A9C] shrink-0" />
                <div>
                  <p className="text-sm font-medium text-[#463533]">
                    Anonymous (Little Thoughts)
                  </p>
                  <p className="text-xs text-[#846E6B]">
                    Share publicly without revealing your username or identity to anyone.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setChoice('public')}
                className={`flex items-start gap-3 rounded-2xl p-3 text-left border transition-all ${
                  choice === 'public'
                    ? 'bg-[#D9AFA8]/40 border-[#9A544E]'
                    : 'bg-[#F5EEE5] border-[#604B49]/12 hover:bg-[#E8DCD2]/60'
                }`}
              >
                <Globe className="w-4 h-4 mt-0.5 text-[#9A544E] shrink-0" />
                <div>
                  <p className="text-sm font-medium text-[#463533]">
                    Public as @{profile?.username || 'you'}
                  </p>
                  <p className="text-xs text-[#846E6B]">
                    Share publicly with your chosen username attached.
                  </p>
                </div>
              </button>
            </div>
          </div>

          {choice !== 'private' && (
            <label className="flex items-start gap-2.5 rounded-2xl bg-[#E8DCD2]/55 p-3 text-xs text-[#463533] cursor-pointer">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5 accent-[#604B49] rounded"
              />
              <span>
                I confirm I want to publish this exact text to Little Thoughts (
                {choice === 'anonymous' ? 'anonymously' : `as @${profile?.username || 'me'}`}).
              </span>
            </label>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-sm text-[#604B49] hover:bg-[#E8DCD2]/70"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-6 py-2.5 text-sm font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {choice === 'private' ? 'Keep Private' : 'Confirm & Share'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
