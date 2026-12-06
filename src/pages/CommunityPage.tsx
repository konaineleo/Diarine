import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Search,
  Heart,
  MessageCircle,
  Flag,
  Trash2,
  Sparkles,
  Plus,
  Image as ImageIcon,
  HatGlasses,
  Send,
  X,
  Loader2,
} from 'lucide-react';
import { ThoughtCardStudio } from '../components/cards/ThoughtCardStudio';
import { ShareThoughtModal } from '../components/community/ShareThoughtModal';
import { AppShell } from '../components/ui/AppShell';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { getLanguageOption } from '../constants/languages';
import { THOUGHT_CATEGORIES } from '../constants/moods';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import {
  createThoughtComment,
  deletePublicThought,
  deleteThoughtComment,
  fetchPublicThoughts,
  fetchThoughtComments,
  reportThought,
  toggleThoughtReaction,
} from '../lib/diaryService';
import { formatRelativeTime } from '../lib/formatters';
import type {
  PublicThoughtFeedItem,
  ThoughtCategory,
  ThoughtCommentFeedItem,
} from '../types/database';

const REPORT_REASONS = [
  'Harassment or hate speech',
  'Self-harm or urgent safety concern',
  'Spam or commercial promotion',
  'Personal identifying information',
  'Other inappropriate content',
];

export function CommunityPage() {
  const { user, configured, isDevPreview } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const canLoad = configured || isDevPreview;

  const [thoughts, setThoughts] = useState<PublicThoughtFeedItem[]>([]);
  const [loading, setLoading] = useState(canLoad);
  const [category, setCategory] = useState<ThoughtCategory | 'All'>('All');
  const [search, setSearch] = useState('');

  // Share new thought modal
  const [shareOpen, setShareOpen] = useState(false);

  // Thought Card Studio
  const [cardTarget, setCardTarget] = useState<PublicThoughtFeedItem | null>(null);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<PublicThoughtFeedItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Comments drawer / expanded per thought
  const [expandedCommentsId, setExpandedCommentsId] = useState<string | null>(null);
  const [commentsByThought, setCommentsByThought] = useState<
    Record<string, ThoughtCommentFeedItem[]>
  >({});
  const [loadingCommentsId, setLoadingCommentsId] = useState<string | null>(null);
  const [commentInput, setCommentInput] = useState('');
  const [commentAnon, setCommentAnon] = useState(false);
  const [postingComment, setPostingComment] = useState(false);

  // Report modal
  const [reportTarget, setReportTarget] = useState<PublicThoughtFeedItem | null>(null);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);
  const [reportDetails, setReportDetails] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  const loadThoughts = useCallback(async () => {
    if (!canLoad) {
      setLoading(false);
      return;
    }
    try {
      const rows = await fetchPublicThoughts({
        category,
        search,
      });
      setThoughts(rows);
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to load Little Thoughts.',
        'error',
      );
    } finally {
      setLoading(false);
    }
  }, [canLoad, category, search, toast]);

  useEffect(() => {
    void loadThoughts();
  }, [loadThoughts]);

  const handleToggleReact = async (item: PublicThoughtFeedItem) => {
    if (!user) {
      toast('Sign in to send warmth to a thought.', 'info');
      navigate('/auth', { state: { from: '/thoughts' } });
      return;
    }

    const nextReacted = !item.has_reacted;
    setThoughts((prev) =>
      prev.map((t) =>
        t.id === item.id
          ? {
              ...t,
              has_reacted: nextReacted,
              reaction_count: Math.max(
                0,
                t.reaction_count + (nextReacted ? 1 : -1),
              ),
            }
          : t,
      ),
    );

    try {
      await toggleThoughtReaction(item.id, user.id, item.has_reacted);
    } catch {
      void loadThoughts();
      toast('Could not update reaction.', 'error');
    }
  };

  const handleToggleComments = async (thoughtId: string) => {
    if (expandedCommentsId === thoughtId) {
      setExpandedCommentsId(null);
      return;
    }
    setExpandedCommentsId(thoughtId);
    setCommentInput('');
    if (!canLoad) return;

    setLoadingCommentsId(thoughtId);
    try {
      const rows = await fetchThoughtComments(thoughtId);
      setCommentsByThought((prev) => ({ ...prev, [thoughtId]: rows }));
    } catch {
      toast('Could not load comments.', 'error');
    } finally {
      setLoadingCommentsId(null);
    }
  };

  const handlePostComment = async (e: React.FormEvent, thoughtId: string) => {
    e.preventDefault();
    if (!user) {
      toast('Sign in to leave a gentle reply.', 'info');
      navigate('/auth', { state: { from: '/thoughts' } });
      return;
    }
    if (!commentInput.trim()) return;

    setPostingComment(true);
    try {
      await createThoughtComment({
        thoughtId,
        userId: user.id,
        content: commentInput.trim(),
        isAnonymous: commentAnon,
      });
      setCommentInput('');
      const updatedComments = await fetchThoughtComments(thoughtId);
      setCommentsByThought((prev) => ({ ...prev, [thoughtId]: updatedComments }));
      setThoughts((prev) =>
        prev.map((t) =>
          t.id === thoughtId ? { ...t, comment_count: updatedComments.length } : t,
        ),
      );
      toast('Comment added.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to post comment.',
        'error',
      );
    } finally {
      setPostingComment(false);
    }
  };

  const handleDeleteComment = async (thoughtId: string, commentId: string) => {
    if (!user) return;
    try {
      await deleteThoughtComment(commentId, user.id);
      const updated = (commentsByThought[thoughtId] ?? []).filter(
        (c) => c.id !== commentId,
      );
      setCommentsByThought((prev) => ({ ...prev, [thoughtId]: updated }));
      setThoughts((prev) =>
        prev.map((t) =>
          t.id === thoughtId ? { ...t, comment_count: updated.length } : t,
        ),
      );
      toast('Comment removed.', 'info');
    } catch {
      toast('Could not delete comment.', 'error');
    }
  };

  const handleConfirmDeleteThought = async () => {
    if (!user || !deleteTarget) return;
    setDeleting(true);
    try {
      await deletePublicThought(deleteTarget.id, user.id);
      setThoughts((prev) => prev.filter((t) => t.id !== deleteTarget.id));
      setDeleteTarget(null);
      toast('Thought deleted.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Could not delete thought.',
        'error',
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !reportTarget) return;
    setSubmittingReport(true);
    try {
      await reportThought({
        thoughtId: reportTarget.id,
        reporterId: user.id,
        reason: reportReason,
        details: reportDetails,
      });
      setReportTarget(null);
      setReportDetails('');
      toast('Thank you. Your report has been recorded.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'You may have already reported this post.',
        'error',
      );
    } finally {
      setSubmittingReport(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-7">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-widest text-[#7D6A9C]">
              <Sparkles className="w-3.5 h-3.5" /> Thoughtful Community
            </p>
            <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
              Little Thoughts
            </h1>
            <p className="text-sm text-[#846E6B]">
              Quiet reflections shared intentionally—anonymously or under a pen name. No algorithms, no follower counts.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!user) {
                toast('Sign in to share a thought or save one privately.', 'info');
                navigate('/auth', { state: { from: '/thoughts' } });
                return;
              }
              setShareOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-3 text-xs font-medium text-[#FAF6F0] shadow-sm hover:bg-[#4D3B39] self-start md:self-auto"
          >
            <Plus className="w-4 h-4" />
            <span>Share a Thought</span>
          </button>
        </div>

        {/* Search & Categories */}
        <div className="paper-card rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="relative">
            <Search className="w-4 h-4 text-[#846E6B] absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Little Thoughts…"
              className="w-full rounded-full bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-4 py-2.5 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {(['All', ...THOUGHT_CATEGORIES] as const).map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                    active
                      ? 'bg-[#604B49] text-[#FAF6F0]'
                      : 'bg-[#F5EEE5] text-[#604B49] hover:bg-[#E8DCD2]'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        {/* Thoughts Feed */}
        {loading ? (
          <LoadingSpinner label="Gathering Little Thoughts…" />
        ) : thoughts.length === 0 ? (
          <EmptyState
            icon={<Sparkles className="w-6 h-6" />}
            title="No thoughts found here yet"
            description={
              search || category !== 'All'
                ? 'Try clearing your search or choosing another category.'
                : 'Be the first to leave a gentle reflection for others to read.'
            }
            action={
              user ? (
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  className="rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
                >
                  Share a Thought
                </button>
              ) : (
                <Link
                  to="/auth?mode=signup"
                  className="rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
                >
                  Join diarine.
                </Link>
              )
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
            {thoughts.map((item) => {
              const langOption = getLanguageOption(item.language);
              const isExpanded = expandedCommentsId === item.id;
              const comments = commentsByThought[item.id] ?? [];

              return (
                <article
                  key={item.id}
                  className="paper-card rounded-[2rem] p-6 sm:p-7 space-y-4"
                >
                  {/* Top metadata */}
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.visibility === 'anonymous' ? (
                        <span className="w-8 h-8 rounded-full bg-[#C8B6D9]/45 flex items-center justify-center text-[#604B49] shrink-0">
                          <HatGlasses className="w-4 h-4" />
                        </span>
                      ) : item.author_avatar_url ? (
                        <img
                          src={item.author_avatar_url}
                          alt={item.author_username || 'Author'}
                          className="w-8 h-8 rounded-full object-cover shrink-0"
                        />
                      ) : (
                        <span className="w-8 h-8 rounded-full bg-[#D9AFA8]/50 flex items-center justify-center text-xs font-semibold text-[#463533] shrink-0">
                          {(item.author_username?.[0] || 'w').toUpperCase()}
                        </span>
                      )}

                      <div className="min-w-0">
                        {item.visibility === 'anonymous' ? (
                          <p className="text-xs font-medium text-[#604B49]">
                            anonymous soul
                          </p>
                        ) : item.author_profile_public && item.author_username ? (
                          <Link
                            to={`/u/${item.author_username}`}
                            className="text-xs font-medium text-[#604B49] hover:underline truncate block"
                          >
                            @{item.author_username}
                          </Link>
                        ) : (
                          <p className="text-xs font-medium text-[#604B49] truncate">
                            @{item.author_username || 'writer'}
                          </p>
                        )}
                        <p className="text-[11px] text-[#846E6B]">
                          {formatRelativeTime(item.created_at)} • {langOption.label}
                        </p>
                      </div>
                    </div>

                    <span className="rounded-full bg-[#E8DCD2]/80 px-3 py-1 text-[11px] font-medium text-[#604B49] shrink-0">
                      {item.category}
                    </span>
                  </div>

                  {/* Thought content */}
                  <p
                    dir={langOption.direction || 'ltr'}
                    className="font-serif-display text-[22px] leading-relaxed text-[#463533] whitespace-pre-line [overflow-wrap:anywhere]"
                  >
                    {item.content}
                  </p>

                  {/* Actions */}
                  <div className="pt-3 border-t border-[#604B49]/10 flex flex-wrap items-center justify-between gap-2 text-xs text-[#846E6B]">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void handleToggleReact(item)}
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors ${
                          item.has_reacted
                            ? 'bg-[#D9AFA8]/40 text-[#9A544E] font-medium'
                            : 'hover:bg-[#E8DCD2]/60 text-[#604B49]'
                        }`}
                      >
                        <Heart
                          className={`w-3.5 h-3.5 ${
                            item.has_reacted ? 'fill-[#9A544E]' : ''
                          }`}
                        />
                        <span>{item.reaction_count}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleComments(item.id)}
                        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 hover:bg-[#E8DCD2]/60 text-[#604B49]"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>{item.comment_count}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setCardTarget(item)}
                        title="Create shareable Thought Card"
                        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 hover:bg-[#E8DCD2]/60 text-[#604B49]"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>Card</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {item.is_owner ? (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          aria-label="Delete your thought"
                          className="p-1.5 rounded-full text-[#9A544E] hover:bg-[#D9AFA8]/25"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (!user) {
                              toast('Sign in to report inappropriate content.', 'info');
                              return;
                            }
                            setReportTarget(item);
                          }}
                          aria-label="Report thought"
                          className="p-1.5 rounded-full text-[#846E6B] hover:text-[#9A544E] hover:bg-[#E8DCD2]/50"
                        >
                          <Flag className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Comments Drawer */}
                  {isExpanded && (
                    <div className="pt-3 border-t border-[#604B49]/10 space-y-3">
                      {loadingCommentsId === item.id ? (
                        <p className="text-xs text-[#846E6B]">Loading reflections…</p>
                      ) : comments.length === 0 ? (
                        <p className="text-xs text-[#846E6B]">
                          No replies yet. Leave a kind note below.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                          {comments.map((c) => (
                            <div
                              key={c.id}
                              className="rounded-2xl bg-[#F5EEE5] px-3.5 py-2.5 text-xs space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px] text-[#846E6B]">
                                <span className="font-medium text-[#604B49]">
                                  {c.is_anonymous
                                    ? 'anonymous soul'
                                    : `@${c.author_username || 'reader'}`}
                                </span>
                                <div className="flex items-center gap-2">
                                  <span>{formatRelativeTime(c.created_at)}</span>
                                  {c.is_owner && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleDeleteComment(item.id, c.id)
                                      }
                                      aria-label="Delete comment"
                                      className="text-[#9A544E] hover:underline"
                                    >
                                      Delete
                                    </button>
                                  )}
                                </div>
                              </div>
                              <p className="text-[#463533] leading-relaxed">{c.content}</p>
                            </div>
                          ))}
                        </div>
                      )}

                      <form
                        onSubmit={(e) => void handlePostComment(e, item.id)}
                        className="space-y-2"
                      >
                        <div className="flex gap-2">
                          <input
                            type="text"
                            maxLength={800}
                            value={commentInput}
                            onChange={(e) => setCommentInput(e.target.value)}
                            placeholder="Write a warm, thoughtful reply…"
                            className="flex-1 rounded-full bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-1.5 text-xs text-[#463533] focus:outline-none focus:border-[#604B49]"
                          />
                          <button
                            type="submit"
                            disabled={postingComment}
                            aria-label="Send reply"
                            className="rounded-full bg-[#604B49] px-3.5 py-1.5 text-xs text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
                          >
                            <Send className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[#846E6B] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={commentAnon}
                            onChange={(e) => setCommentAnon(e.target.checked)}
                            className="accent-[#604B49] rounded"
                          />
                          <span>Reply anonymously</span>
                        </label>
                      </form>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Share New Thought Modal */}
      <ShareThoughtModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        onPublished={() => void loadThoughts()}
      />

      {/* Thought Card Studio */}
      <ThoughtCardStudio
        open={Boolean(cardTarget)}
        initialText={cardTarget?.content || ''}
        defaultAuthor={
          cardTarget?.visibility === 'public' ? cardTarget.author_username : null
        }
        category={cardTarget?.category || 'Little Thoughts'}
        onClose={() => setCardTarget(null)}
      />

      {/* Delete Own Thought Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this shared thought?"
        description="This removes your post from Little Thoughts along with its replies. Your private diary entries will not be affected."
        confirmLabel="Delete Thought"
        tone="danger"
        loading={deleting}
        onConfirm={() => void handleConfirmDeleteThought()}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Report Modal */}
      {reportTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-[#463533]/40 p-3 sm:p-4 backdrop-blur-[2px] overflow-y-auto"
        >
          <div className="paper-card w-full max-w-md rounded-3xl p-5 sm:p-6 space-y-4 my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-serif-display text-2xl font-semibold text-[#463533]">
                Report Thought
              </h3>
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                aria-label="Close report dialog"
                className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center p-2 rounded-full text-[#846E6B] hover:bg-[#E8DCD2]/60"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSubmitReport(e)} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#604B49] mb-1">
                  Reason
                </label>
                <select
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#463533]"
                >
                  {REPORT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#604B49] mb-1">
                  Additional context (optional)
                </label>
                <textarea
                  rows={3}
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                  className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 p-3 text-sm text-[#463533]"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReportTarget(null)}
                  className="rounded-full px-4 py-2 text-xs text-[#604B49] hover:bg-[#E8DCD2]/60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReport}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#9A544E] px-5 py-2 text-xs font-medium text-[#FAF6F0] disabled:opacity-60"
                >
                  {submittingReport && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Submit Report</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
