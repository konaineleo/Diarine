import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Smile,
  ChevronLeft,
  ChevronRight,
  Mic,
  ArrowLeft,
  Calendar as CalendarIcon,
  AlertCircle,
} from 'lucide-react';
import { AppShell } from '../components/ui/AppShell';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { MOOD_DEFINITIONS } from '../constants/moods';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDiaryLock } from '../contexts/useDiaryLock';
import { fetchDiaryEntries, fetchMoods, saveDiaryEntry } from '../lib/diaryService';
import { formatShortDate, toLocalDateKey } from '../lib/formatters';
import type { DiaryEntry, Mood } from '../types/database';

export function MoodTrackerPage() {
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
  const [moods, setMoods] = useState<Mood[]>([]);
  const [loading, setLoading] = useState(canLoad);
  const [errorMsg, setErrorMsg] = useState('');
  const [range, setRange] = useState<'week' | 'month'>('month');
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  // Quick gentle mood check-in
  const [checkInMoodId, setCheckInMoodId] = useState<string | null>(null);
  const [checkInNote, setCheckInNote] = useState('');
  const [savingCheckIn, setSavingCheckIn] = useState(false);

  const loadMoodData = useCallback(async () => {
    if (!user || !canLoad) return;
    if (e2eeEnabled && !sessionKeys) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const [entryRows, moodRows] = await Promise.all([
        fetchDiaryEntries(user.id, e2ee),
        fetchMoods().catch(() => []),
      ]);
      setEntries(entryRows);
      setMoods(moodRows);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to load mood history.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [user, canLoad, e2eeEnabled, sessionKeys, e2ee, toast]);

  useEffect(() => {
    void loadMoodData();
  }, [loadMoodData]);

  const handleQuickMoodSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !checkInMoodId) {
      toast('Select a mood that reflects your moment.', 'info');
      return;
    }
    const moodObj = moods.find((m) => m.id === checkInMoodId);
    if (!moodObj) {
      toast('Mood options are not synced with Supabase yet.', 'error');
      return;
    }
    setSavingCheckIn(true);
    try {
      const saved = await saveDiaryEntry({
        userId: user.id,
        title: `Mood check-in: ${moodObj.label}`,
        content:
          checkInNote.trim() ||
          `Feeling ${moodObj.label.toLowerCase()} right now.`,
        spokenLanguage: profile?.preferred_language || 'en-US',
        inputMode: 'text',
        moodId: moodObj.id,
        e2ee,
      });
      setEntries((prev) => [saved, ...prev]);
      setCheckInMoodId(null);
      setCheckInNote('');
      toast('Mood saved to your private journal.', 'success');
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Unable to save mood check-in.',
        'error',
      );
    } finally {
      setSavingCheckIn(false);
    }
  };

  const moodEntries = useMemo(
    () => entries.filter((e) => Boolean(e.mood)),
    [entries],
  );

  // Day -> latest mood on that day
  const dayMoodMap = useMemo(() => {
    const map = new Map<string, Mood>();
    for (const entry of moodEntries) {
      if (!entry.mood) continue;
      const key = toLocalDateKey(entry.entry_date);
      if (!map.has(key)) {
        map.set(key, entry.mood);
      }
    }
    return map;
  }, [moodEntries]);

  // Weekly / Monthly summary counts
  const summaryStats = useMemo(() => {
    const now = Date.now();
    const cutoff =
      range === 'week' ? now - 7 * 86400 * 1000 : now - 30 * 86400 * 1000;
    const windowEntries = moodEntries.filter(
      (e) => new Date(e.entry_date).getTime() >= cutoff,
    );

    const counts = new Map<string, { mood: Mood; count: number }>();
    for (const e of windowEntries) {
      if (!e.mood) continue;
      const existing = counts.get(e.mood.id);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(e.mood.id, { mood: e.mood, count: 1 });
      }
    }

    const sorted = Array.from(counts.values()).sort((a, b) => b.count - a.count);
    return { total: windowEntries.length, breakdown: sorted };
  }, [moodEntries, range]);

  const displayMoods =
    moods.length > 0
      ? moods
      : MOOD_DEFINITIONS.map((m) => ({ ...m, id: m.slug }));

  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthLabel = calendarMonth.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  return (
    <AppShell>
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <Link
              to="/diary"
              className="inline-flex items-center gap-1.5 text-xs text-[#846E6B] hover:text-[#604B49] mb-2"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to My Diary</span>
            </Link>
            <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533]">
              Mood Tracker
            </h1>
            <p className="text-sm text-[#846E6B] mt-1">
              A gentle reflection of your emotional seasons over time. No labels or judgments—just your own story.
            </p>
          </div>

          <Link
            to="/speak"
            className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] self-start sm:self-auto"
          >
            <Mic className="w-3.5 h-3.5" />
            <span>Speak with a Mood</span>
          </Link>
        </div>

        {loading && configured ? (
          <LoadingSpinner label="Gathering your moods…" />
        ) : (
          <>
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
                  onClick={() => void loadMoodData()}
                  className="rounded-full bg-[#FAF6F0] px-3 py-1 font-medium text-[#604B49] hover:bg-[#E8DCD2]"
                >
                  Retry
                </button>
              </div>
            )}
            {/* Quick Mood Check-in */}
            <section className="paper-card rounded-3xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-serif-display text-2xl font-semibold text-[#463533]">
                  Quick Mood Check-in
                </h2>
                <span className="text-xs text-[#846E6B]">Saved privately to My Diary</span>
              </div>

              <form onSubmit={handleQuickMoodSave} className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  {displayMoods.map((m) => {
                    const selected = checkInMoodId === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setCheckInMoodId(selected ? null : m.id)}
                        style={{
                          backgroundColor: selected ? m.color_hex : undefined,
                          borderColor: selected ? m.accent_hex : undefined,
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all ${
                          selected
                            ? 'text-[#463533] shadow-xs'
                            : 'bg-[#F5EEE5] border-[#604B49]/15 text-[#604B49] hover:bg-[#E8DCD2]/70'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: m.accent_hex }}
                        />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>

                {checkInMoodId && (
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="text"
                      value={checkInNote}
                      onChange={(e) => setCheckInNote(e.target.value)}
                      placeholder="Add a brief one-line note if you wish (optional)…"
                      className="flex-1 rounded-full bg-[#F5EEE5] border border-[#604B49]/15 px-4 py-2 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                    />
                    <button
                      type="submit"
                      disabled={savingCheckIn || moods.length === 0}
                      className="rounded-full bg-[#604B49] px-5 py-2 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] disabled:opacity-60"
                    >
                      {savingCheckIn ? 'Saving…' : 'Save Check-in'}
                    </button>
                  </div>
                )}
              </form>
            </section>

            {/* Calendar + Weekly/Monthly Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Mood Calendar */}
              <section className="lg:col-span-6 paper-card rounded-3xl p-6">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-serif-display text-2xl font-semibold text-[#463533] flex items-center gap-2">
                    <CalendarIcon className="w-5 h-5 text-[#846E6B]" />
                    <span>Mood Calendar</span>
                  </h2>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Previous month"
                      onClick={() =>
                        setCalendarMonth(new Date(year, month - 1, 1))
                      }
                      className="p-1.5 rounded-full hover:bg-[#E8DCD2]/70"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-xs font-medium px-2">{monthLabel}</span>
                    <button
                      type="button"
                      aria-label="Next month"
                      onClick={() =>
                        setCalendarMonth(new Date(year, month + 1, 1))
                      }
                      className="p-1.5 rounded-full hover:bg-[#E8DCD2]/70"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-1 sm:gap-1.5 text-center text-[11px] text-[#846E6B] mb-2">
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                    <span key={d}>{d}</span>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
                  {Array.from({ length: firstWeekday }).map((_, idx) => (
                    <div key={`pad-${idx}`} />
                  ))}
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(
                    (day) => {
                      const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                      const dayMood = dayMoodMap.get(key);
                      return (
                        <div
                          key={key}
                          title={dayMood ? `${dayMood.label}` : 'No mood logged'}
                          style={{
                            backgroundColor: dayMood ? dayMood.color_hex : undefined,
                          }}
                          className={`h-11 rounded-xl flex flex-col items-center justify-center text-xs border ${
                            dayMood
                              ? 'border-[#604B49]/15 text-[#463533] font-medium'
                              : 'border-transparent bg-[#F5EEE5]/60 text-[#846E6B]'
                          }`}
                        >
                          <span>{day}</span>
                          {dayMood && (
                            <span
                              className="w-1.5 h-1.5 rounded-full mt-0.5"
                              style={{ backgroundColor: dayMood.accent_hex }}
                            />
                          )}
                        </div>
                      );
                    },
                  )}
                </div>
              </section>

              {/* Weekly & Monthly Summaries */}
              <section className="lg:col-span-6 paper-card rounded-3xl p-6 flex flex-col justify-between space-y-5">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-5">
                    <h2 className="font-serif-display text-2xl font-semibold text-[#463533]">
                      Gentle Summary
                    </h2>
                    <div className="inline-flex rounded-full bg-[#E8DCD2]/70 p-1 text-xs">
                      <button
                        type="button"
                        onClick={() => setRange('week')}
                        className={`rounded-full px-3 py-1 transition-all ${
                          range === 'week'
                            ? 'bg-[#FAF6F0] text-[#604B49] shadow-xs'
                            : 'text-[#846E6B]'
                        }`}
                      >
                        Last 7 days
                      </button>
                      <button
                        type="button"
                        onClick={() => setRange('month')}
                        className={`rounded-full px-3 py-1 transition-all ${
                          range === 'month'
                            ? 'bg-[#FAF6F0] text-[#604B49] shadow-xs'
                            : 'text-[#846E6B]'
                        }`}
                      >
                        Last 30 days
                      </button>
                    </div>
                  </div>

                  {summaryStats.total === 0 ? (
                    <div className="py-10 text-center text-sm text-[#846E6B]">
                      No moods logged in this {range === 'week' ? 'week' : 'month'} yet.
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {summaryStats.breakdown.map(({ mood, count }) => {
                        const pct = Math.round((count / summaryStats.total) * 100);
                        return (
                          <div key={mood.id} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-[#463533] flex items-center gap-2">
                                <span
                                  className="w-2.5 h-2.5 rounded-full"
                                  style={{ backgroundColor: mood.accent_hex }}
                                />
                                {mood.label}
                              </span>
                              <span className="text-[#846E6B]">
                                {count} {count === 1 ? 'entry' : 'entries'} ({pct}%)
                              </span>
                            </div>
                            <div className="h-2.5 rounded-full bg-[#E8DCD2]/70 overflow-hidden">
                              <div
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: mood.accent_hex,
                                }}
                                className="h-full rounded-full transition-all duration-500"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-[#846E6B] border-t border-[#604B49]/10 pt-3">
                  These summaries reflect only the moods you chose to tag in your personal diary.
                </p>
              </section>
            </div>

            {/* Mood History */}
            <section className="space-y-4">
              <h2 className="font-serif-display text-2xl font-semibold text-[#463533]">
                Mood History
              </h2>

              {moodEntries.length === 0 ? (
                <EmptyState
                  icon={<Smile className="w-6 h-6" />}
                  title="Your mood story starts here"
                  description="Whenever you save a diary entry with a mood, it will appear in your calendar and mood history."
                />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {moodEntries.slice(0, 12).map((entry) => (
                    <Link
                      key={entry.id}
                      to={`/diary/${entry.id}`}
                      className="paper-card rounded-3xl p-5 flex items-start justify-between gap-4 hover:-translate-y-0.5 transition-transform"
                    >
                      <div className="min-w-0">
                        <p className="text-xs text-[#846E6B]">
                          {formatShortDate(entry.entry_date)}
                        </p>
                        <h3 className="font-serif-display text-xl font-semibold text-[#463533] truncate mt-0.5">
                          {entry.title || 'Untitled page'}
                        </h3>
                        <p className="text-xs text-[#604B49]/80 line-clamp-2 mt-1">
                          {entry.content}
                        </p>
                      </div>
                      {entry.mood && (
                        <span
                          style={{ backgroundColor: entry.mood.color_hex }}
                          className="shrink-0 rounded-full px-3 py-1 text-xs font-medium text-[#463533]"
                        >
                          {entry.mood.label}
                        </span>
                      )}
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
