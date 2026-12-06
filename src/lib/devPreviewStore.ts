import { MOOD_DEFINITIONS } from '../constants/moods';
import type { SaveDiaryEntryInput } from './diaryService';
import type {
  DiaryEntry,
  EntryTranslation,
  Mood,
  Profile,
  PublicThoughtFeedItem,
  Tag,
  ThoughtCategory,
  ThoughtCommentFeedItem,
  ThoughtVisibility,
  TranslationTargetLanguage,
} from '../types/database';

export const DEV_PREVIEW_USER_ID = 'dev-preview-user';
const PREVIEW_FLAG_KEY = 'diarine_dev_preview';
const PREVIEW_STATE_KEY = 'diarine_dev_preview_state';

export function isDevPreviewActive(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') {
    return false;
  }
  return window.sessionStorage.getItem(PREVIEW_FLAG_KEY) === '1';
}

export function isDevPreviewUser(userId?: string | null): boolean {
  return import.meta.env.DEV && userId === DEV_PREVIEW_USER_ID && isDevPreviewActive();
}

export function setDevPreviewActive(active: boolean): void {
  if (!import.meta.env.DEV || typeof window === 'undefined') return;
  if (active) {
    window.sessionStorage.setItem(PREVIEW_FLAG_KEY, '1');
    if (!window.sessionStorage.getItem(PREVIEW_STATE_KEY)) {
      window.sessionStorage.setItem(
        PREVIEW_STATE_KEY,
        JSON.stringify(createInitialPreviewState()),
      );
    }
  } else {
    window.sessionStorage.removeItem(PREVIEW_FLAG_KEY);
    window.sessionStorage.removeItem(PREVIEW_STATE_KEY);
  }
}

interface PreviewState {
  profile: Profile;
  moods: Mood[];
  entries: DiaryEntry[];
  tags: Tag[];
  thoughts: PublicThoughtFeedItem[];
  comments: Record<string, ThoughtCommentFeedItem[]>;
  translations?: EntryTranslation[];
}

function isoDaysAgo(daysAgo: number, hour = 19, minute = 30): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

function isoMonthsAgo(monthsAgo: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() - monthsAgo);
  d.setHours(16, 15, 0, 0);
  return d.toISOString();
}

function isoYearsAgo(yearsAgo: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - yearsAgo);
  d.setHours(21, 10, 0, 0);
  return d.toISOString();
}

function createInitialPreviewState(): PreviewState {
  const nowIso = new Date().toISOString();
  const moods: Mood[] = MOOD_DEFINITIONS.map((m) => ({
    id: `demo-mood-${m.slug}`,
    slug: m.slug,
    label: m.label,
    color_hex: m.color_hex,
    accent_hex: m.accent_hex,
    description: m.description,
    sort_order: m.sort_order,
  }));

  const findMood = (slug: string) => moods.find((m) => m.slug === slug) ?? null;

  const makeTag = (name: string): Tag => ({
    id: `demo-tag-${name}`,
    user_id: DEV_PREVIEW_USER_ID,
    name,
    created_at: nowIso,
  });

  const tagMorning = makeTag('morning');
  const tagRain = makeTag('rain');
  const tagFamily = makeTag('family');
  const tagGratitude = makeTag('gratitude');
  const tagQuiet = makeTag('quiet');

  const entries: DiaryEntry[] = [
    {
      id: 'demo-entry-1',
      user_id: DEV_PREVIEW_USER_ID,
      title: 'Sample: Morning Tea by the Window',
      content:
        'This is a sample diary entry for UI preview mode. The street outside was still quiet at seven, and writing down three small things I am looking forward to made the morning feel unhurried.',
      spoken_language: 'en-US',
      input_mode: 'voice',
      mood_id: findMood('peaceful')?.id ?? null,
      mood: findMood('peaceful'),
      entry_date: isoDaysAgo(0, 8, 20),
      is_favorite: true,
      is_pinned: true,
      photo_paths: [],
      audio_path: null,
      audio_duration_seconds: null,
      created_at: isoDaysAgo(0, 8, 20),
      updated_at: isoDaysAgo(0, 8, 20),
      tags: [tagMorning, tagQuiet],
    },
    {
      id: 'demo-entry-2',
      user_id: DEV_PREVIEW_USER_ID,
      title: 'Sample: వర్షం తర్వాత ప్రశాంతత',
      content:
        'ఈరోజు సాయంత్రం వర్షం ఆగిన తర్వాత బాల్కనీలో కూర్చుని టీ తాగుతుంటే మనసుకు చాలా ప్రశాంతంగా అనిపించింది. (Sample multilingual Telugu preview entry.)',
      spoken_language: 'te-IN',
      input_mode: 'voice',
      mood_id: findMood('grateful')?.id ?? null,
      mood: findMood('grateful'),
      entry_date: isoDaysAgo(1, 18, 45),
      is_favorite: false,
      is_pinned: true,
      photo_paths: [],
      audio_path: null,
      audio_duration_seconds: null,
      created_at: isoDaysAgo(1, 18, 45),
      updated_at: isoDaysAgo(1, 18, 45),
      tags: [tagRain, tagGratitude],
    },
    {
      id: 'demo-entry-3',
      user_id: DEV_PREVIEW_USER_ID,
      title: 'Sample: शाम की सैर',
      content:
        'बहुत दिनों बाद आज बिना फ़ोन देखे टहलने निकला। कभी-कभी बोल देने से दिल हल्का हो जाता है। (Sample Hindi preview entry.)',
      spoken_language: 'hi-IN',
      input_mode: 'voice',
      mood_id: findMood('hopeful')?.id ?? null,
      mood: findMood('hopeful'),
      entry_date: isoDaysAgo(3, 19, 15),
      is_favorite: false,
      is_pinned: false,
      photo_paths: [],
      audio_path: null,
      audio_duration_seconds: null,
      created_at: isoDaysAgo(3, 19, 15),
      updated_at: isoDaysAgo(3, 19, 15),
      tags: [tagQuiet],
    },
    {
      id: 'demo-entry-4',
      user_id: DEV_PREVIEW_USER_ID,
      title: 'Sample: صبح کی خاموشی',
      content:
        'آج دل بہت ہلکا محسوس ہو رہا ہے۔ کچھ احساسات لکھنے سے زیادہ بولنے میں آسان ہوتے ہیں۔ (Sample Urdu preview entry.)',
      spoken_language: 'ur-PK',
      input_mode: 'text',
      mood_id: findMood('peaceful')?.id ?? null,
      mood: findMood('peaceful'),
      entry_date: isoDaysAgo(5, 7, 10),
      is_favorite: false,
      is_pinned: false,
      photo_paths: [],
      audio_path: null,
      audio_duration_seconds: null,
      created_at: isoDaysAgo(5, 7, 10),
      updated_at: isoDaysAgo(5, 7, 10),
      tags: [tagMorning],
    },
    {
      id: 'demo-entry-5',
      user_id: DEV_PREVIEW_USER_ID,
      title: 'Sample: Little Bookshop Afternoon',
      content:
        'Found an old poetry paperback with a penciled note in the margin. Kept a ticket stub between pages 42 and 43 as a quiet souvenir.',
      spoken_language: 'en-US',
      input_mode: 'text',
      mood_id: findMood('happy')?.id ?? null,
      mood: findMood('happy'),
      entry_date: isoMonthsAgo(1),
      is_favorite: true,
      is_pinned: false,
      photo_paths: [],
      audio_path: null,
      audio_duration_seconds: null,
      created_at: isoMonthsAgo(1),
      updated_at: isoMonthsAgo(1),
      tags: [tagGratitude],
    },
    {
      id: 'demo-entry-6',
      user_id: DEV_PREVIEW_USER_ID,
      title: 'Sample: A Note to Future Me',
      content:
        'If you are reading this a year from now, I hope you remember how hard you worked to protect your peace—and how gentle small progress really is.',
      spoken_language: 'en-US',
      input_mode: 'voice',
      mood_id: findMood('grateful')?.id ?? null,
      mood: findMood('grateful'),
      entry_date: isoYearsAgo(1),
      is_favorite: true,
      is_pinned: false,
      photo_paths: [],
      audio_path: null,
      audio_duration_seconds: null,
      created_at: isoYearsAgo(1),
      updated_at: isoYearsAgo(1),
      tags: [tagFamily, tagGratitude],
    },
  ];

  const thoughts: PublicThoughtFeedItem[] = [
    {
      id: 'demo-thought-1',
      content:
        'Demo Thought: Sometimes a five-minute walk right after rain resets an entire week.',
      category: 'Gratitude',
      visibility: 'anonymous',
      language: 'en-US',
      created_at: isoDaysAgo(0, 10, 0),
      author_username: null,
      author_display_name: null,
      author_avatar_url: null,
      author_profile_public: false,
      is_owner: false,
      reaction_count: 4,
      comment_count: 1,
      has_reacted: false,
    },
    {
      id: 'demo-thought-2',
      content:
        'Demo Thought: Calling home just to hear the clink of tea cups in the background.',
      category: 'Memories',
      visibility: 'public',
      language: 'en-US',
      created_at: isoDaysAgo(2, 20, 0),
      author_username: 'demo_journaler',
      author_display_name: 'Demo Soul (Preview)',
      author_avatar_url: null,
      author_profile_public: false,
      is_owner: true,
      reaction_count: 2,
      comment_count: 0,
      has_reacted: true,
    },
  ];

  const comments: Record<string, ThoughtCommentFeedItem[]> = {
    'demo-thought-1': [
      {
        id: 'demo-comment-1',
        thought_id: 'demo-thought-1',
        content: 'Sample reply: That smell of wet pavement always helps me breathe easier too.',
        is_anonymous: true,
        created_at: isoDaysAgo(0, 11, 15),
        author_username: null,
        author_avatar_url: null,
        is_owner: false,
      },
    ],
  };

  return {
    profile: {
      id: DEV_PREVIEW_USER_ID,
      username: 'demo_journaler',
      display_name: 'Demo Soul (Preview)',
      bio: 'Sample profile for local Development Preview Mode.',
      avatar_url: null,
      preferred_language: 'en-US',
      is_public: false,
      created_at: isoYearsAgo(1),
      updated_at: nowIso,
    },
    moods,
    entries,
    tags: [tagMorning, tagRain, tagFamily, tagGratitude, tagQuiet],
    thoughts,
    comments,
    translations: [],
  };
}

function readState(): PreviewState {
  if (typeof window === 'undefined') return createInitialPreviewState();
  const raw = window.sessionStorage.getItem(PREVIEW_STATE_KEY);
  if (!raw) {
    const initial = createInitialPreviewState();
    window.sessionStorage.setItem(PREVIEW_STATE_KEY, JSON.stringify(initial));
    return initial;
  }
  try {
    return JSON.parse(raw) as PreviewState;
  } catch {
    const initial = createInitialPreviewState();
    window.sessionStorage.setItem(PREVIEW_STATE_KEY, JSON.stringify(initial));
    return initial;
  }
}

function writeState(next: PreviewState): void {
  if (typeof window === 'undefined') return;
  window.sessionStorage.setItem(PREVIEW_STATE_KEY, JSON.stringify(next));
}

export function getPreviewProfile(): Profile {
  return readState().profile;
}

export function getPreviewMoods(): Mood[] {
  return readState().moods;
}

export function getPreviewEntries(): DiaryEntry[] {
  return [...readState().entries].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
    return new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime();
  });
}

export function getPreviewEntryById(entryId: string): DiaryEntry | null {
  return readState().entries.find((e) => e.id === entryId) ?? null;
}

export function getPreviewTags(): Tag[] {
  return readState().tags;
}

export function savePreviewEntry(input: SaveDiaryEntryInput): DiaryEntry {
  const state = readState();
  const nowIso = new Date().toISOString();
  const targetId = input.entryId ?? `demo-entry-${crypto.randomUUID()}`;
  const moodObj = input.moodId
    ? state.moods.find((m) => m.id === input.moodId) ?? null
    : null;

  const cleanedTagNames = Array.from(
    new Set(
      (input.tags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 30),
    ),
  );

  const entryTags: Tag[] = cleanedTagNames.map((name) => {
    const existing = state.tags.find((t) => t.name === name);
    if (existing) return existing;
    const created: Tag = {
      id: `demo-tag-${crypto.randomUUID()}`,
      user_id: DEV_PREVIEW_USER_ID,
      name,
      created_at: nowIso,
    };
    state.tags.push(created);
    return created;
  });

  const existingIndex = state.entries.findIndex((e) => e.id === targetId);
  const previous = existingIndex >= 0 ? state.entries[existingIndex] : null;

  const entry: DiaryEntry = {
    id: targetId,
    user_id: DEV_PREVIEW_USER_ID,
    title: input.title?.trim() ? input.title.trim() : null,
    content: input.content.trim(),
    spoken_language: input.spokenLanguage,
    input_mode: input.inputMode,
    mood_id: moodObj?.id ?? null,
    mood: moodObj,
    entry_date: input.entryDate || nowIso,
    is_favorite: input.isFavorite ?? previous?.is_favorite ?? false,
    is_pinned: input.isPinned ?? previous?.is_pinned ?? false,
    photo_paths: input.existingPhotoPaths ?? previous?.photo_paths ?? [],
    audio_path: input.existingAudioPath ?? previous?.audio_path ?? null,
    audio_duration_seconds:
      input.audioDurationSeconds ?? previous?.audio_duration_seconds ?? null,
    created_at: previous?.created_at ?? nowIso,
    updated_at: nowIso,
    tags: input.tags ? entryTags : previous?.tags ?? [],
  };

  if (existingIndex >= 0) {
    state.entries[existingIndex] = entry;
  } else {
    state.entries.unshift(entry);
  }
  writeState(state);
  return entry;
}

export function togglePreviewFavorite(entryId: string, next: boolean): void {
  const state = readState();
  state.entries = state.entries.map((e) =>
    e.id === entryId ? { ...e, is_favorite: next } : e,
  );
  writeState(state);
}

export function togglePreviewPinned(entryId: string, next: boolean): void {
  const state = readState();
  state.entries = state.entries.map((e) =>
    e.id === entryId ? { ...e, is_pinned: next } : e,
  );
  writeState(state);
}

export function deletePreviewEntry(entryId: string): void {
  const state = readState();
  state.entries = state.entries.filter((e) => e.id !== entryId);
  state.translations = (state.translations ?? []).filter((t) => t.entry_id !== entryId);
  writeState(state);
}

export function getPreviewThoughts(options?: {
  category?: ThoughtCategory | 'All';
  search?: string;
  limit?: number;
}): PublicThoughtFeedItem[] {
  let rows = [...readState().thoughts];
  if (options?.category && options.category !== 'All') {
    rows = rows.filter((t) => t.category === options.category);
  }
  if (options?.search && options.search.trim()) {
    const q = options.search.trim().toLowerCase();
    rows = rows.filter((t) => t.content.toLowerCase().includes(q));
  }
  if (options?.limit) {
    rows = rows.slice(0, options.limit);
  }
  return rows;
}

export function publishPreviewThought(input: {
  content: string;
  category: ThoughtCategory;
  visibility: ThoughtVisibility;
  language: string;
}): void {
  const state = readState();
  const next: PublicThoughtFeedItem = {
    id: `demo-thought-${crypto.randomUUID()}`,
    content: input.content.trim(),
    category: input.category,
    visibility: input.visibility,
    language: input.language,
    created_at: new Date().toISOString(),
    author_username:
      input.visibility === 'public' ? state.profile.username : null,
    author_display_name:
      input.visibility === 'public' ? state.profile.display_name : null,
    author_avatar_url: null,
    author_profile_public: input.visibility === 'public' && state.profile.is_public,
    is_owner: true,
    reaction_count: 0,
    comment_count: 0,
    has_reacted: false,
  };
  state.thoughts.unshift(next);
  writeState(state);
}

export function deletePreviewThought(thoughtId: string): void {
  const state = readState();
  state.thoughts = state.thoughts.filter((t) => t.id !== thoughtId);
  delete state.comments[thoughtId];
  writeState(state);
}

export function togglePreviewReaction(
  thoughtId: string,
  currentlyReacted: boolean,
): void {
  const state = readState();
  state.thoughts = state.thoughts.map((t) =>
    t.id === thoughtId
      ? {
          ...t,
          has_reacted: !currentlyReacted,
          reaction_count: Math.max(
            0,
            t.reaction_count + (currentlyReacted ? -1 : 1),
          ),
        }
      : t,
  );
  writeState(state);
}

export function getPreviewComments(thoughtId: string): ThoughtCommentFeedItem[] {
  return readState().comments[thoughtId] ?? [];
}

export function addPreviewComment(input: {
  thoughtId: string;
  content: string;
  isAnonymous: boolean;
}): void {
  const state = readState();
  const list = state.comments[input.thoughtId] ?? [];
  list.push({
    id: `demo-comment-${crypto.randomUUID()}`,
    thought_id: input.thoughtId,
    content: input.content.trim(),
    is_anonymous: input.isAnonymous,
    created_at: new Date().toISOString(),
    author_username: input.isAnonymous ? null : state.profile.username,
    author_avatar_url: null,
    is_owner: true,
  });
  state.comments[input.thoughtId] = list;
  state.thoughts = state.thoughts.map((t) =>
    t.id === input.thoughtId ? { ...t, comment_count: list.length } : t,
  );
  writeState(state);
}

export function deletePreviewComment(thoughtId: string, commentId: string): void {
  const state = readState();
  const list = (state.comments[thoughtId] ?? []).filter((c) => c.id !== commentId);
  state.comments[thoughtId] = list;
  state.thoughts = state.thoughts.map((t) =>
    t.id === thoughtId ? { ...t, comment_count: list.length } : t,
  );
  writeState(state);
}

export function updatePreviewProfile(updates: Partial<Profile>): void {
  const state = readState();
  state.profile = {
    ...state.profile,
    ...updates,
    updated_at: new Date().toISOString(),
  };
  writeState(state);
}

export function getPreviewOwnThoughts() {
  return readState()
    .thoughts.filter((t) => t.is_owner)
    .map((t) => ({
      id: t.id,
      content: t.content,
      category: t.category,
      visibility: t.visibility,
      language: t.language,
      created_at: t.created_at,
    }));
}

const PREVIEW_TRANSLATION_LABELS: Record<TranslationTargetLanguage, string> = {
  en: 'English',
  hi: 'Hindi (हिन्दी)',
  te: 'Telugu (తెలుగు)',
  ur: 'Urdu (اردو)',
};

const PREVIEW_SAMPLE_TRANSLATIONS: Record<TranslationTargetLanguage, string> = {
  en: 'Today was a pretty good day for me. I completed my assignments and then met my friend.',
  hi: 'आज मेरा दिन काफी अच्छा था। मैंने अपने असाइनमेंट पूरे किए और फिर अपनी दोस्त से मिली।',
  te: 'ఈ రోజు నాకు చాలా మంచి రోజు. నేను నా అసైన్‌మెంట్లు పూర్తి చేసి, ఆ తర్వాత నా స్నేహితురాలిని కలిశాను.',
  ur: 'آج میرا دن کافی اچھا تھا۔ میں نے اپنے اسائنمنٹس مکمل کیے اور پھر اپنی دوست سے ملی۔',
};

export function translatePreviewText(input: {
  text: string;
  sourceLanguage?: string;
  targetLanguage: TranslationTargetLanguage;
}): {
  translatedText: string;
  detectedSourceLanguage: string;
  modelUsed: string;
  provider: string;
} {
  const trimmed = input.text.trim();
  const isDefaultHinglishSample =
    trimmed.toLowerCase().includes('aaj mera din kaafi achha tha');
  const langLabel = PREVIEW_TRANSLATION_LABELS[input.targetLanguage];

  const translatedText = isDefaultHinglishSample
    ? `${PREVIEW_SAMPLE_TRANSLATIONS[input.targetLanguage]} [Dev Preview sample]`
    : `[Dev Preview ${langLabel} sample] ${trimmed}`;

  return {
    translatedText,
    detectedSourceLanguage: input.sourceLanguage || 'hi-Latn',
    modelUsed: 'dev-preview-local',
    provider: 'dev-preview-local',
  };
}

export function getPreviewTranslations(entryId: string): EntryTranslation[] {
  return (readState().translations ?? [])
    .filter((t) => t.entry_id === entryId)
    .sort(
      (a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    );
}

export function upsertPreviewTranslation(input: {
  entryId: string;
  userId: string;
  sourceLanguage: string;
  targetLanguage: TranslationTargetLanguage;
  sourceContentHash: string;
  translatedText: string;
  provider: string;
}): EntryTranslation {
  const state = readState();
  const existingList = state.translations ?? [];
  const nowIso = new Date().toISOString();
  const idx = existingList.findIndex(
    (t) =>
      t.entry_id === input.entryId && t.target_language === input.targetLanguage,
  );
  const existing = idx >= 0 ? existingList[idx] : null;

  const record: EntryTranslation = {
    id: existing?.id ?? `demo-translation-${crypto.randomUUID()}`,
    entry_id: input.entryId,
    user_id: input.userId,
    source_language: input.sourceLanguage,
    target_language: input.targetLanguage,
    source_content_hash: input.sourceContentHash,
    translated_text: input.translatedText,
    provider: input.provider,
    created_at: existing?.created_at ?? nowIso,
    updated_at: nowIso,
  };

  if (idx >= 0) {
    existingList[idx] = record;
  } else {
    existingList.push(record);
  }
  state.translations = existingList;
  writeState(state);
  return record;
}

export function deletePreviewTranslation(translationId: string): void {
  const state = readState();
  state.translations = (state.translations ?? []).filter(
    (t) => t.id !== translationId,
  );
  writeState(state);
}
