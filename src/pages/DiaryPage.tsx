import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Search,
  Heart,
  Pin,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Mic,
  Smile,
  Lock,
  X,
  Volume2,
  Image as ImageIcon,
  AlertCircle,
} from 'lucide-react';
import { AppShell } from '../components/ui/AppShell';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';
import { getLanguageOption } from '../constants/languages';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useDiaryLock } from '../contexts/useDiaryLock';
import {
  useEntryToggleController,
  type ToggleableEntryField,
} from '../hooks/useEntryToggleController';
import {
  fetchDiaryEntries,
  fetchMoods,
  fetchUserTags,
  toggleDiaryFavorite,
  toggleDiaryPinned,
} from '../lib/diaryService';
import {
  formatJournalTime,
  formatShortDate,
  toLocalDateKey,
} from '../lib/formatters';
import type { DiaryEntry, Mood, Tag } from '../types/database';

export function DiaryPage() {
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
  const [moods, setMoods] = useState<Mood[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(canLoad);
  const [errorMsg, setErrorMsg] = useState('');

  const [search, setSearch] = useState('');
  const [selectedMoodId, setSelectedMoodId] = useState<string>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const loadDiary = useCallback(async () => {
    if (!user || !canLoad) return;
    if (e2eeEnabled && !sessionKeys) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const [entryRows, moodRows, legacyTagRows] = await Promise.all([
        fetchDiaryEntries(user.id, e2ee),
        fetchMoods().catch(() => []),
        fetchUserTags(user.id).catch(() => []),
      ]);
      const tagMap = new Map<string, Tag>();
      for (const t of legacyTagRows) {
        tagMap.set(t.name, t);
      }
      for (const entry of entryRows) {
        for (const t of entry.tags ?? []) {
          if (!tagMap.has(t.name)) tagMap.set(t.name, t);
        }
      }
      setEntries(entryRows);
      setMoods(moodRows);
      setTags(Array.from(tagMap.values()).sort((a, b) => a.name.localeCompare(b.name)));
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to load diary entries.';
      setErrorMsg(msg);
      toast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [user, canLoad, e2eeEnabled, sessionKeys, e2ee, toast]);

  useEffect(() => {
    void loadDiary();
  }, [loadDiary]);

  const entryDatesMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of entries) {
      const key = toLocalDateKey(entry.entry_date);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries
      .filter((entry) => {
        if (favoritesOnly && !entry.is_favorite) return false;
        if (pinnedOnly && !entry.is_pinned) return false;
        if (selectedMoodId !== 'all' && entry.mood_id !== selectedMoodId) return false;
        if (
          selectedTag !== 'all' &&
          !(entry.tags ?? []).some((t) => t.name === selectedTag)
        ) {
          return false;
        }
        if (selectedDateKey && toLocalDateKey(entry.entry_date) !== selectedDateKey) {
          return false;
        }
        if (q) {
          const hay = `${entry.title || ''} ${entry.content}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
        return new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime();
      });
  }, [
    entries,
    favoritesOnly,
    pinnedOnly,
    selectedMoodId,
    selectedTag,
    selectedDateKey,
    search,
  ]);

  const { executeToggle } = useEntryToggleController();

  const applyEntryToggleField = useCallback(
    (entryId: string, field: ToggleableEntryField, value: boolean) => {
      setEntries((prev) =>
        prev.map((item) =>
          item.id === entryId ? { ...item, [field]: value } : item,
        ),
      );
    },
    [],
  );

  const handleToggleFavorite = async (
    e: React.MouseEvent,
    entry: DiaryEntry,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) return;
    const outcome = await executeToggle({
      entry,
      field: 'is_favorite',
      applyFieldState: applyEntryToggleField,
      persist: (entryId, nextValue) =>
        toggleDiaryFavorite(entryId, user.id, nextValue, e2ee),
    });
    if (outcome.status === 'rolled_back') {
      toast('Could not update favorite state.', 'error');
    }
  };

  const handleTogglePinned = async (
    e: React.MouseEvent,
    entry: DiaryEntry,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) return;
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

  // Calendar grid computation
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthLabel = calendarMonth.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  const resetFilters = () => {
    setSearch('');
    setSelectedMoodId('all');
    setSelectedTag('all');
    setFavoritesOnly(false);
    setPinnedOnly(false);
    setSelectedDateKey(null);
  };

  const hasActiveFilters =
    Boolean(search.trim()) ||
    selectedMoodId !== 'all' ||
    selectedTag !== 'all' ||
    favoritesOnly ||
    pinnedOnly ||
    Boolean(selectedDateKey);

  return (
    <AppShell>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-widest text-[#5D8570]">
              <Lock className="w-3.5 h-3.5" /> Private Sanctuary
            </p>
            <h1 className="font-serif-display text-3xl sm:text-4xl font-semibold text-[#463533] mt-1">
              My Diary
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              to="/moods"
              className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF6F0] border border-[#604B49]/15 px-4 py-2 text-xs font-medium text-[#604B49] hover:bg-[#E8DCD2]/60 transition-colors"
            >
              <Smile className="w-4 h-4 text-[#7D6A9C]" />
              <span>Mood Tracker</span>
            </Link>
            <Link
              to="/speak"
              className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0] hover:bg-[#4D3B39] transition-colors"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>New Entry</span>
            </Link>
          </div>
        </div>

        {loading && configured ? (
          <LoadingSpinner label="Turning to your pages…" />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 items-start">
            {/* Sidebar: Calendar & Filters */}
            <aside className="lg:col-span-4 space-y-5">
              {/* Calendar Navigation */}
              <div className="paper-card rounded-3xl p-5">
                <div className="flex items-center justify-between mb-4">
                  <button
                    type="button"
                    aria-label="Previous month"
                    onClick={() =>
                      setCalendarMonth(new Date(year, month - 1, 1))
                    }
                    className="p-1.5 rounded-full hover:bg-[#E8DCD2]/70 text-[#604B49]"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-serif-display text-lg font-semibold text-[#463533]">
                    {monthLabel}
                  </span>
                  <button
                    type="button"
                    aria-label="Next month"
                    onClick={() =>
                      setCalendarMonth(new Date(year, month + 1, 1))
                    }
                    className="p-1.5 rounded-full hover:bg-[#E8DCD2]/70 text-[#604B49]"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-[#846E6B] mb-2">
                  {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => (
                    <span key={i}>{d}</span>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1 text-center">
                  {Array.from({ length: firstWeekday }).map((_, idx) => (
                    <span key={`empty-${idx}`} />
                  ))}
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map(
                    (day) => {
                      const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                      const count = entryDatesMap.get(key) ?? 0;
                      const isSelected = selectedDateKey === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() =>
                            setSelectedDateKey(isSelected ? null : key)
                          }
                          className={`relative min-h-[40px] rounded-xl text-xs font-medium transition-all flex flex-col items-center justify-center ${
                            isSelected
                              ? 'bg-[#604B49] text-[#FAF6F0]'
                              : count > 0
                                ? 'bg-[#E8DCD2]/80 text-[#463533] hover:bg-[#D9AFA8]/60'
                                : 'text-[#846E6B] hover:bg-[#E8DCD2]/40'
                          }`}
                        >
                          <span>{day}</span>
                          {count > 0 && (
                            <span
                              className={`w-1 h-1 rounded-full mt-0.5 ${
                                isSelected ? 'bg-[#FAF6F0]' : 'bg-[#9A544E]'
                              }`}
                            />
                          )}
                        </button>
                      );
                    },
                  )}
                </div>

                {selectedDateKey && (
                  <button
                    type="button"
                    onClick={() => setSelectedDateKey(null)}
                    className="mt-3 w-full text-center text-xs text-[#604B49] hover:underline"
                  >
                    Showing {formatShortDate(`${selectedDateKey}T12:00:00`)} — Clear date
                  </button>
                )}
              </div>

              {/* Search & Attribute Filters */}
              <div className="paper-card rounded-3xl p-5 space-y-4">
                <div className="relative">
                  <Search className="w-4 h-4 text-[#846E6B] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search your pages…"
                    className="w-full rounded-full bg-[#F5EEE5] border border-[#604B49]/15 pl-10 pr-4 py-2 text-sm text-[#463533] focus:outline-none focus:border-[#604B49]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="diary-mood-filter"
                    className="block text-xs font-medium text-[#846E6B] mb-1.5"
                  >
                    Filter by mood
                  </label>
                  <select
                    id="diary-mood-filter"
                    value={selectedMoodId}
                    onChange={(e) => setSelectedMoodId(e.target.value)}
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#604B49] focus:outline-none"
                  >
                    <option value="all">All moods</option>
                    {moods.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="diary-tag-filter"
                    className="block text-xs font-medium text-[#846E6B] mb-1.5"
                  >
                    Filter by tag
                  </label>
                  <select
                    id="diary-tag-filter"
                    value={selectedTag}
                    onChange={(e) => setSelectedTag(e.target.value)}
                    className="w-full rounded-2xl bg-[#F5EEE5] border border-[#604B49]/15 px-3.5 py-2 text-sm text-[#604B49] focus:outline-none"
                  >
                    <option value="all">All tags</option>
                    {tags.map((t) => (
                      <option key={t.id} value={t.name}>
                        #{t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-sm text-[#604B49] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pinnedOnly}
                      onChange={(e) => setPinnedOnly(e.target.checked)}
                      className="accent-[#604B49] rounded"
                    />
                    <span>Pinned only</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-[#604B49] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={favoritesOnly}
                      onChange={(e) => setFavoritesOnly(e.target.checked)}
                      className="accent-[#604B49] rounded"
                    />
                    <span>Favorites only</span>
                  </label>
                </div>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 text-xs text-[#9A544E] hover:underline"
                  >
                    <X className="w-3.5 h-3.5" /> Reset all filters
                  </button>
                )}
              </div>
            </aside>

            {/* Diary Entries List */}
            <div className="lg:col-span-8 min-w-0 space-y-4">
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
                    onClick={() => void loadDiary()}
                    className="rounded-full bg-[#FAF6F0] px-3 py-1 font-medium text-[#604B49] hover:bg-[#E8DCD2]"
                  >
                    Retry
                  </button>
                </div>
              )}
              {filteredEntries.length === 0 ? (
                <EmptyState
                  icon={<CalendarIcon className="w-6 h-6" />}
                  title={
                    entries.length === 0
                      ? 'No diary entries yet'
                      : 'No pages match your filters'
                  }
                  description={
                    entries.length === 0
                      ? 'Begin with a spoken thought or a quiet paragraph. Your diary is completely private.'
                      : 'Try clearing your search or selecting another date on the calendar.'
                  }
                  action={
                    entries.length === 0 ? (
                      <Link
                        to="/speak"
                        className="inline-flex items-center gap-2 rounded-full bg-[#604B49] px-5 py-2.5 text-xs font-medium text-[#FAF6F0]"
                      >
                        <Mic className="w-3.5 h-3.5" />
                        <span>Write or Speak First Entry</span>
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="rounded-full bg-[#E8DCD2] px-5 py-2 text-xs font-medium text-[#604B49]"
                      >
                        Clear Filters
                      </button>
                    )
                  }
                />
              ) : (
                filteredEntries.map((entry) => {
                  const langInfo = getLanguageOption(entry.spoken_language);
                  return (
                    <Link
                      key={entry.id}
                      to={`/diary/${entry.id}`}
                      className="block paper-card rounded-3xl p-6 hover:-translate-y-0.5 transition-all"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#846E6B]">
                          <span className="font-medium text-[#604B49]">
                            {formatShortDate(entry.entry_date)}
                          </span>
                          <span>•</span>
                          <span>{formatJournalTime(entry.entry_date)}</span>
                          <span>•</span>
                          <span>{langInfo.label}</span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {entry.is_pinned && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#E8DCD2] px-2.5 py-0.5 text-[11px] font-medium text-[#604B49]">
                              <Pin className="w-3 h-3" /> Pinned
                            </span>
                          )}
                          {entry.mood && (
                            <span
                              style={{ backgroundColor: entry.mood.color_hex }}
                              className="rounded-full px-3 py-0.5 text-[11px] font-medium text-[#463533]"
                            >
                              {entry.mood.label}
                            </span>
                          )}
                          {entry.audio_path && (
                            <span
                              title="Includes voice recording"
                              className="p-1 rounded-full bg-[#E8DCD2]/70 text-[#604B49]"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                            </span>
                          )}
                          {(entry.photo_paths?.length ?? 0) > 0 && (
                            <span
                              title="Includes photos"
                              className="p-1 rounded-full bg-[#E8DCD2]/70 text-[#604B49]"
                            >
                              <ImageIcon className="w-3.5 h-3.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => void handleTogglePinned(e, entry)}
                            aria-label={
                              entry.is_pinned ? 'Unpin entry' : 'Pin entry'
                            }
                            title={entry.is_pinned ? 'Unpin entry' : 'Pin entry'}
                            className="p-1.5 rounded-full hover:bg-[#E8DCD2]/70 transition-colors"
                          >
                            <Pin
                              className={`w-4 h-4 ${
                                entry.is_pinned
                                  ? 'fill-[#604B49] text-[#604B49]'
                                  : 'text-[#846E6B]'
                              }`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => void handleToggleFavorite(e, entry)}
                            aria-label={
                              entry.is_favorite
                                ? 'Remove from favorites'
                                : 'Mark as favorite'
                            }
                            className="p-1.5 rounded-full hover:bg-[#E8DCD2]/70 transition-colors"
                          >
                            <Heart
                              className={`w-4 h-4 ${
                                entry.is_favorite
                                  ? 'fill-[#D9AFA8] text-[#9A544E]'
                                  : 'text-[#846E6B]'
                              }`}
                            />
                          </button>
                        </div>
                      </div>

                      <h2
                        dir={langInfo.direction || 'ltr'}
                        className="font-serif-display text-2xl font-semibold text-[#463533] mt-2 [overflow-wrap:anywhere]"
                      >
                        {entry.title || 'Untitled page'}
                      </h2>

                      <p
                        dir={langInfo.direction || 'ltr'}
                        className="mt-2 text-sm text-[#604B49]/90 leading-relaxed line-clamp-3 whitespace-pre-line [overflow-wrap:anywhere]"
                      >
                        {entry.content}
                      </p>

                      {(entry.tags?.length ?? 0) > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-4">
                          {entry.tags!.map((tag) => (
                            <span
                              key={tag.id}
                              className="rounded-full bg-[#C8B6D9]/30 px-2.5 py-0.5 text-[11px] text-[#604B49]"
                            >
                              #{tag.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </Link>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
