import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Mic,
  PenLine,
  BookOpen,
  Sparkles,
  Clock,
  Heart,
  Pin,
  Smile,
  ArrowRight,
  Lock,
  AlertCircle,
} from 'lucide-react';
import { AppShell } from '../components/ui/AppShell';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDiaryLock } from '../contexts/useDiaryLock';
import { fetchDiaryEntries, fetchPublicThoughts } from '../lib/diaryService';
import {
  formatJournalDate,
  formatJournalTime,
  formatRelativeTime,
  formatShortDate,
  toLocalDateKey,
} from '../lib/formatters';
import type { DiaryEntry, PublicThoughtFeedItem } from '../types/database';

export function DashboardPage() {
  const { user, profile, configured, isDevPreview } = useAuth();
  const { status: lockStatus, sessionKeys } = useDiaryLock();
  const { toast } = useToast();
  const canLoad = configured || isDevPreview;
  const e2eeEnabled = !isDevPreview && lockStatus !== 'unconfigured';
  const e2ee = useMemo(
    () => (isDevPreview ? undefined : { e2eeEnabled, sessionKeys }),
    [e2eeEnabled, isDevPreview, sessionKeys],
  );
  const [entries, setEntries] = useState<DiaryEntry[]>([]);
  const [thoughts, setThoughts] = useState<PublicThoughtFeedItem[]>([]);
  const [loading, setLoading] = useState(canLoad);
  const [errorMsg, setErrorMsg] = useState('');

  const loadDashboard = useCallback(async () => {
    if (!user || !canLoad) return;
    if (e2eeEnabled && !sessionKeys) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const [diaryRows, thoughtRows] = await Promise.all([
        fetchDiaryEntries(user.id, e2ee),
        fetchPublicThoughts({ limit: 3 }).catch(() => []),
      ]);
      setEntries(diaryRows);
      setThoughts(thoughtRows);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to load your dashboard.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [user, canLoad, e2eeEnabled, sessionKeys, e2ee, toast]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const todayKey = toLocalDateKey(new Date());
  const todaysEntries = useMemo(
    () => entries.filter((e) => toLocalDateKey(e.entry_date) === todayKey),
    [entries, todayKey],
  );
  const todaysMood = todaysEntries.find((e) => e.mood)?.mood ?? null;

  const memoryOfDay = useMemo(() => {
    const past = entries.filter((e) => toLocalDateKey(e.entry_date) !== todayKey);
    if (past.length === 0) return null;
    const now = new Date();
    const sameDay = past.find((e) => {
      const d = new Date(e.entry_date);
      return d.getDate() === now.getDate() && d.getMonth() === now.getMonth();
    });
    if (sameDay) return sameDay;
    const daySeed = now.getFullYear() * 1000 + now.getMonth() * 31 + now.getDate();
    return past[daySeed % past.length];
  }, [entries, todayKey]);

  const recentEntries = entries.slice(0, 4);

  return (
    <AppShell>
      {loading && configured ? (
        <LoadingSpinner label="Preparing your desk…" />
      ) : (
        <div className="space-y-8">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-3xl bg-[#D9AFA8]/30 border border-[#9A544E]/25 px-5 py-4 text-xs text-[#9A544E] flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadDashboard()}
                className="rounded-full bg-[#FAF6F0] px-3 py-1 font-medium text-[#604B49] hover:bg-[#E8DCD2]"
              >
                Retry
              </button>
            </div>
          )}
          {/* Welcome Header + Prominent Mic CTA */}
          <section className="paper-card rounded-[2rem] p-6 sm:p-9 relative overflow-hidden">
            <div className="absolute -right-12 -top-12 w-48 h-48 rounded-full bg-[#C8B6D9]/25 blur-2xl pointer-events-none" />
            <div className="absolute -left-10 -bottom-12 w-44 h-44 rounded-full bg-[#D9AFA8]/20 blur-2xl pointer-events-none" />

            <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="space-y-2 max-w-2xl">
                <p className="text-xs font-medium uppercase tracking-widest text-[#846E6B]">
                  {formatJournalDate(new Date())}
                  {profile?.display_name || profile?.username
                    ? ` • ${profile.display_name || `@${profile.username}`}`
                    : ''}
                </p>
                <h1 className="font-serif-display text-3xl sm:text-4xl lg:text-[2.6rem] font-semibold text-[#463533] leading-tight">
                  Hello, beautiful soul. What&apos;s on your mind today?
                </h1>
                <p className="font-handwritten text-xl text-[#846E6B]">
                  Some feelings are easier to speak than to write.
                </p>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 shrink-0">
                <Link
                  to="/speak"
                  className="inline-flex items-center gap-3 rounded-full bg-[#604B49] px-6 py-4 text-sm font-medium text-[#FAF6F0] shadow-md hover:bg-[#4D3B39] transition-all active:scale-[0.99]"
                >
                  <span className="w-8 h-8 rounded-full bg-[#D9AFA8] text-[#463533] flex items-center justify-center">
                    <Mic className="w-4 h-4" />
                  </span>
                  <span>Speak your thoughts</span>
                </Link>
                <Link
                  to="/speak?mode=text"
                  className="inline-flex items-center gap-2 rounded-full bg-[#FAF6F0] border border-[#604B49]/20 px-5 py-4 text-sm font-medium text-[#604B49] hover:bg-[#E8DCD2]/65 transition-all"
                >
                  <PenLine className="w-4 h-4" />
                  <span>Write</span>
                </Link>
              </div>
            </div>
          </section>

          {/* Today's Mood & Memory of the Day */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Today's Mood */}
            <section className="paper-card rounded-3xl p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[#846E6B]">
                    <Smile className="w-4 h-4 text-[#7D6A9C]" /> Today&apos;s Mood
                  </span>
                  <Link
                    to="/moods"
                    className="text-xs font-medium text-[#604B49] hover:underline"
                  >
                    Mood Tracker →
                  </Link>
                </div>

                {todaysMood ? (
                  <div className="mt-4 flex items-center gap-3">
                    <span
                      style={{ backgroundColor: todaysMood.color_hex }}
                      className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-[#463533] border border-[#604B49]/10"
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: todaysMood.accent_hex }}
                      />
                      {todaysMood.label}
                    </span>
                    <p className="text-sm text-[#846E6B]">{todaysMood.description}</p>
                  </div>
                ) : (
                  <div className="mt-4 space-y-2">
                    <p className="font-serif-display text-2xl text-[#463533]">
                      No mood logged yet today
                    </p>
                    <p className="text-sm text-[#846E6B]">
                      Whenever you speak or write an entry, gently tag how your heart feels.
                    </p>
                  </div>
                )}
              </div>

              <div className="mt-5 pt-3 border-t border-[#604B49]/10 flex items-center justify-between text-xs text-[#846E6B]">
                <span>
                  {todaysEntries.length}{' '}
                  {todaysEntries.length === 1 ? 'entry' : 'entries'} today
                </span>
                <Link to="/speak" className="text-[#604B49] font-medium hover:underline">
                  Check in now
                </Link>
              </div>
            </section>

            {/* Memory of the Day */}
            <section className="paper-card rounded-3xl p-6 flex flex-col justify-between min-w-0">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[#846E6B]">
                    <Clock className="w-4 h-4 text-[#B5844C]" /> Memory of the Day
                  </span>
                  <Link
                    to="/memories"
                    className="text-xs font-medium text-[#604B49] hover:underline"
                  >
                    Memory Lane →
                  </Link>
                </div>

                {memoryOfDay ? (
                  <Link
                    to={`/diary/${memoryOfDay.id}`}
                    className="block mt-4 group"
                  >
                    <p className="text-xs text-[#846E6B]">
                      {formatShortDate(memoryOfDay.entry_date)}
                    </p>
                    <h2 className="font-serif-display text-2xl font-semibold text-[#463533] mt-0.5 group-hover:underline [overflow-wrap:anywhere]">
                      {memoryOfDay.title || 'Untitled memory'}
                    </h2>
                    <p className="mt-2 text-sm text-[#604B49]/85 line-clamp-3 leading-relaxed [overflow-wrap:anywhere]">
                      {memoryOfDay.content}
                    </p>
                  </Link>
                ) : (
                  <div className="mt-4 space-y-2">
                    <p className="font-serif-display text-2xl text-[#463533]">
                      Your memories will bloom here
                    </p>
                    <p className="text-sm text-[#846E6B]">
                      As days pass, past diary pages will surface gently here so you can revisit them.
                    </p>
                  </div>
                )}
              </div>

              <div className="mt-5 pt-3 border-t border-[#604B49]/10 flex items-center justify-between text-xs text-[#846E6B]">
                <span className="inline-flex items-center gap-1 text-[#5D8570]">
                  <Lock className="w-3 h-3" /> Visible only to you
                </span>
                {memoryOfDay && (
                  <Link
                    to={`/diary/${memoryOfDay.id}`}
                    className="text-[#604B49] font-medium hover:underline"
                  >
                    Revisit page
                  </Link>
                )}
              </div>
            </section>
          </div>

          {/* Recent Diary Entries + Little Thoughts Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* Recent Diary Entries */}
            <section className="lg:col-span-7 min-w-0 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533] flex items-center gap-2">
                  <BookOpen className="w-5 h-5 text-[#846E6B]" />
                  <span>Recent Pages</span>
                </h2>
                <Link
                  to="/diary"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#604B49] hover:underline"
                >
                  <span>Open My Diary</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              {recentEntries.length === 0 ? (
                <EmptyState
                  icon={<BookOpen className="w-6 h-6" />}
                  title="Your journal is freshly bound"
                  description="Press the microphone or pick up the pen to create your very first private diary entry."
                  action={
                    <Link
                      to="/speak"
                      className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>Start Your First Page</span>
                    </Link>
                  }
                />
              ) : (
                <div className="space-y-3">
                  {recentEntries.map((entry) => (
                    <Link
                      key={entry.id}
                      to={`/diary/${entry.id}`}
                      className="block paper-card rounded-3xl p-5 hover:-translate-y-0.5 transition-all"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#846E6B]">
                        <span>
                          {formatShortDate(entry.entry_date)} •{' '}
                          {formatJournalTime(entry.entry_date)}
                        </span>
                        <div className="flex items-center gap-2">
                          {entry.is_pinned && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#E8DCD2] px-2 py-0.5 text-[10px] font-medium text-[#604B49]">
                              <Pin className="w-2.5 h-2.5" /> Pinned
                            </span>
                          )}
                          {entry.mood && (
                            <span
                              style={{ backgroundColor: entry.mood.color_hex }}
                              className="rounded-full px-2.5 py-0.5 text-[11px] font-medium text-[#463533]"
                            >
                              {entry.mood.label}
                            </span>
                          )}
                          {entry.is_favorite && (
                            <Heart className="w-3.5 h-3.5 fill-[#D9AFA8] text-[#9A544E]" />
                          )}
                        </div>
                      </div>
                      <h3 className="font-serif-display text-xl font-semibold text-[#463533] mt-1.5 [overflow-wrap:anywhere]">
                        {entry.title || 'Untitled reflection'}
                      </h3>
                      <p className="mt-1.5 text-sm text-[#604B49]/85 line-clamp-2 leading-relaxed [overflow-wrap:anywhere]">
                        {entry.content}
                      </p>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            {/* Little Thoughts Community Preview */}
            <section className="lg:col-span-5 min-w-0 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-serif-display text-2xl sm:text-3xl font-semibold text-[#463533] flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-[#7D6A9C]" />
                  <span>Little Thoughts</span>
                </h2>
                <Link
                  to="/thoughts"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#604B49] hover:underline"
                >
                  <span>Explore</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              {thoughts.length === 0 ? (
                <div className="paper-card rounded-3xl p-6 text-center space-y-3">
                  <p className="font-serif-display text-xl text-[#463533]">
                    Quiet moments from the community
                  </p>
                  <p className="text-xs text-[#846E6B]">
                    Visit Little Thoughts to read shared reflections or post one anonymously.
                  </p>
                  <Link
                    to="/thoughts"
                    className="inline-block rounded-full bg-[#E8DCD2] px-4 py-2 text-xs font-medium text-[#604B49]"
                  >
                    Open Little Thoughts
                  </Link>
                </div>
              ) : (
                <div className="space-y-3">
                  {thoughts.map((t) => (
                    <Link
                      key={t.id}
                      to="/thoughts"
                      className="block paper-card rounded-3xl p-5 hover:border-[#604B49]/25 transition-colors"
                    >
                      <div className="flex items-center justify-between text-[11px] text-[#846E6B]">
                        <span className="rounded-full bg-[#E8DCD2]/80 px-2.5 py-0.5 font-medium text-[#604B49]">
                          {t.category}
                        </span>
                        <span>{formatRelativeTime(t.created_at)}</span>
                      </div>
                      <p className="mt-2.5 font-serif-display text-lg text-[#463533] line-clamp-3 [overflow-wrap:anywhere]">
                        “{t.content}”
                      </p>
                      <p className="mt-2 text-[11px] text-[#846E6B]">
                        {t.visibility === 'anonymous'
                          ? 'anonymous soul'
                          : `@${t.author_username || 'writer'}`}
                      </p>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
