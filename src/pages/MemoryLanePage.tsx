import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Clock,
  Heart,
  Shuffle,
  Calendar,
  BookOpen,
  Lock,
  Mic,
  AlertCircle,
} from 'lucide-react';
import { AppShell } from '../components/ui/AppShell';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDiaryLock } from '../contexts/useDiaryLock';
import { fetchDiaryEntries } from '../lib/diaryService';
import { formatJournalDate, formatShortDate, toLocalDateKey } from '../lib/formatters';
import type { DiaryEntry } from '../types/database';

function MemoryCard({
  entry,
  badge,
}: {
  entry: DiaryEntry;
  badge?: string;
}) {
  return (
    <Link
      to={`/diary/${entry.id}`}
      className="block min-w-0 paper-card rounded-3xl p-6 hover:-translate-y-0.5 transition-transform"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#846E6B]">
        <span className="font-handwritten text-lg text-[#604B49]">
          {formatJournalDate(entry.entry_date)}
        </span>
        <div className="flex items-center gap-2">
          {badge && (
            <span className="rounded-full bg-[#E8DCD2] px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
              {badge}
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

      <h3 className="font-serif-display text-2xl font-semibold text-[#463533] mt-2 [overflow-wrap:anywhere]">
        {entry.title || 'Untitled memory'}
      </h3>
      <p className="mt-2 text-sm text-[#604B49]/90 leading-relaxed line-clamp-3 whitespace-pre-line [overflow-wrap:anywhere]">
        {entry.content}
      </p>
    </Link>
  );
}

export function MemoryLanePage() {
  const { user, configured, isDevPreview } = useAuth();
  const { status: lockStatus, sessionKeys } = useDiaryLock();
  const { toast } = useToast();
  const canLoad = configured || isDevPreview;
  const e2eeEnabled = !isDevPreview && lockStatus !== 'unconfigured';
  const e2ee = useMemo(
    () => (isDevPreview ? undefined : { e2eeEnabled, sessionKeys }),
    [e2eeEnabled, isDevPreview, sessionKeys],
  );
  const [entries, setEntries] = useState<DiaryEntry[]>([]);
  const [loading, setLoading] = useState(canLoad);
  const [errorMsg, setErrorMsg] = useState('');
  const [randomSeed, setRandomSeed] = useState(0);

  useEffect(() => {
    if (!user || !canLoad) return;
    if (e2eeEnabled && !sessionKeys) return;
    let active = true;
    fetchDiaryEntries(user.id, e2ee)
      .then((rows) => {
        if (active) setEntries(rows);
      })
      .catch((err) => {
        if (!active) return;
        const msg =
          err instanceof Error ? err.message : 'Unable to load your memories.';
        setErrorMsg(msg);
        toast(msg, 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, canLoad, e2eeEnabled, sessionKeys, e2ee, toast]);

  const categorized = useMemo(() => {
    const now = new Date();
    const todayKey = toLocalDateKey(now);

    const oneMonthAgo = new Date(now);
    oneMonthAgo.setMonth(now.getMonth() - 1);

    const oneYearAgo = new Date(now);
    oneYearAgo.setFullYear(now.getFullYear() - 1);

    const onThisDay = entries.filter((e) => {
      const d = new Date(e.entry_date);
      return (
        toLocalDateKey(d) !== todayKey &&
        d.getDate() === now.getDate() &&
        d.getMonth() === now.getMonth()
      );
    });

    const monthAgoEntries = entries.filter((e) => {
      const d = new Date(e.entry_date);
      const diffDays = Math.abs(
        (d.getTime() - oneMonthAgo.getTime()) / (1000 * 60 * 60 * 24),
      );
      return diffDays <= 2 && toLocalDateKey(d) !== todayKey;
    });

    const yearAgoEntries = entries.filter((e) => {
      const d = new Date(e.entry_date);
      const diffDays = Math.abs(
        (d.getTime() - oneYearAgo.getTime()) / (1000 * 60 * 60 * 24),
      );
      return diffDays <= 3;
    });

    const favorites = entries.filter((e) => e.is_favorite);
    const pastEntries = entries.filter((e) => toLocalDateKey(e.entry_date) !== todayKey);

    return {
      onThisDay,
      monthAgoEntries,
      yearAgoEntries,
      favorites,
      pastEntries,
    };
  }, [entries]);

  const randomMemory = useMemo(() => {
    if (entries.length === 0) return null;
    const idx = (randomSeed * 7 + entries.length - 1) % entries.length;
    return entries[idx];
  }, [entries, randomSeed]);

  return (
    <AppShell>
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-widest text-[#5D8570]">
              <Lock className="w-3.5 h-3.5" /> Private Nostalgia
            </p>
            <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533] mt-1">
              Memory Lane
            </h1>
            <p className="text-sm text-[#846E6B] mt-1">
              Walk gently back through the pages you wrote for your future self. Only your own memories ever appear here.
            </p>
          </div>
          {entries.length > 1 && (
            <button
              type="button"
              onClick={() => setRandomSeed((s) => s + 1)}
              className="inline-flex items-center gap-2 rounded-full bg-[#E8DCD2] px-4 py-2 text-xs font-medium text-[#604B49] hover:bg-[#DDD0C4] self-start sm:self-auto"
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>Draw another memory</span>
            </button>
          )}
        </div>

        {loading ? (
          <LoadingSpinner label="Dusting off your old pages…" />
        ) : errorMsg ? (
          <EmptyState
            icon={<AlertCircle className="w-6 h-6 text-[#9A544E]" />}
            title="Could not load Memory Lane"
            description={errorMsg}
          />
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<Clock className="w-6 h-6" />}
            title="Memory Lane awaits your first page"
            description="Every thought you speak or write today becomes a gentle memory you can revisit next month or next year."
            action={
              <Link
                to="/speak"
                className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
              >
                <Mic className="w-3.5 h-3.5" />
                <span>Capture Today&apos;s Memory</span>
              </Link>
            }
          />
        ) : (
          <div className="space-y-10">
            {/* Random Memory Spotlight */}
            {randomMemory && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                    <Shuffle className="w-5 h-5 text-[#7D6A9C]" />
                    <span>A Random Memory</span>
                  </h2>
                </div>
                <MemoryCard entry={randomMemory} badge="Picked for you" />
              </section>
            )}

            {/* On This Day / One Month Ago / One Year Ago */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <section className="min-w-0 space-y-3">
                <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-[#B5844C]" />
                  <span>On This Day</span>
                </h2>
                {categorized.onThisDay.length === 0 ? (
                  <div className="paper-card rounded-3xl p-5 text-xs text-[#846E6B]">
                    No entries from this exact calendar date in prior months or years yet.
                  </div>
                ) : (
                  categorized.onThisDay.map((e) => (
                    <MemoryCard key={e.id} entry={e} badge="On this day" />
                  ))
                )}
              </section>

              <section className="min-w-0 space-y-3">
                <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                  <Clock className="w-5 h-5 text-[#5D8570]" />
                  <span>One Month Ago</span>
                </h2>
                {categorized.monthAgoEntries.length === 0 ? (
                  <div className="paper-card rounded-3xl p-5 text-xs text-[#846E6B]">
                    No entries around {formatShortDate(new Date(Date.now() - 30 * 86400000))} yet.
                  </div>
                ) : (
                  categorized.monthAgoEntries.map((e) => (
                    <MemoryCard key={e.id} entry={e} badge="1 month ago" />
                  ))
                )}
              </section>

              <section className="min-w-0 space-y-3">
                <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                  <BookOpen className="w-5 h-5 text-[#9A544E]" />
                  <span>One Year Ago</span>
                </h2>
                {categorized.yearAgoEntries.length === 0 ? (
                  <div className="paper-card rounded-3xl p-5 text-xs text-[#846E6B]">
                    Entries from a year ago will gather here as your diary grows.
                  </div>
                ) : (
                  categorized.yearAgoEntries.map((e) => (
                    <MemoryCard key={e.id} entry={e} badge="1 year ago" />
                  ))
                )}
              </section>
            </div>

            {/* Favorite Entries */}
            <section className="space-y-4">
              <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                <Heart className="w-5 h-5 fill-[#D9AFA8] text-[#9A544E]" />
                <span>Favorite Entries</span>
              </h2>
              {categorized.favorites.length === 0 ? (
                <div className="paper-card rounded-3xl p-6 text-sm text-[#846E6B]">
                  Star any page in My Diary to keep your most treasured reflections right here.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {categorized.favorites.map((e) => (
                    <MemoryCard key={e.id} entry={e} badge="Favorite" />
                  ))}
                </div>
              )}
            </section>

            {/* Past Diary Entries Timeline */}
            {categorized.pastEntries.length > 0 && (
              <section className="space-y-4">
                <h2 className="font-serif-display text-2xl font-semibold text-[#463533]">
                  Past Pages
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {categorized.pastEntries.slice(0, 8).map((e) => (
                    <MemoryCard key={e.id} entry={e} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}
