import type {
  DiaryEntry,
  InputMode,
  Mood,
  PublicProfile,
  PublicThoughtFeedItem,
  Tag,
  ThoughtCategory,
  ThoughtCommentFeedItem,
  ThoughtVisibility,
} from '../types/database';
import { requireSupabase } from './supabase';

// ---------------------------------------------------------------------------
// MOODS
// ---------------------------------------------------------------------------
export async function fetchMoods(): Promise<Mood[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('moods')
    .select('*')
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Mood[];
}

// ---------------------------------------------------------------------------
// DIARY ENTRIES (Strictly Private to Logged-in User via RLS)
// ---------------------------------------------------------------------------
interface RawEntryTagRow {
  tag: Tag | null;
}

interface RawDiaryRow extends Omit<DiaryEntry, 'tags' | 'mood'> {
  mood: Mood | null;
  entry_tags?: RawEntryTagRow[];
}

function mapDiaryRow(row: RawDiaryRow): DiaryEntry {
  const tags = (row.entry_tags ?? [])
    .map((et) => et.tag)
    .filter((t): t is Tag => Boolean(t));
  return {
    id: row.id,
    user_id: row.user_id,
    title: row.title,
    content: row.content,
    spoken_language: row.spoken_language,
    input_mode: row.input_mode,
    mood_id: row.mood_id,
    entry_date: row.entry_date,
    is_favorite: row.is_favorite,
    photo_paths: row.photo_paths ?? [],
    audio_path: row.audio_path,
    audio_duration_seconds: row.audio_duration_seconds,
    created_at: row.created_at,
    updated_at: row.updated_at,
    mood: row.mood ?? null,
    tags,
  };
}

export async function fetchDiaryEntries(userId: string): Promise<DiaryEntry[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('diary_entries')
    .select(
      `
      *,
      mood:moods(*),
      entry_tags(tag:tags(*))
    `,
    )
    .eq('user_id', userId)
    .order('entry_date', { ascending: false });

  if (error) throw error;
  return ((data ?? []) as unknown as RawDiaryRow[]).map(mapDiaryRow);
}

export async function fetchDiaryEntryById(
  entryId: string,
  userId: string,
): Promise<DiaryEntry | null> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('diary_entries')
    .select(
      `
      *,
      mood:moods(*),
      entry_tags(tag:tags(*))
    `,
    )
    .eq('id', entryId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;
  return mapDiaryRow(data as unknown as RawDiaryRow);
}

export async function fetchUserTags(userId: string): Promise<Tag[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('tags')
    .select('*')
    .eq('user_id', userId)
    .order('name', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Tag[];
}

async function syncEntryTags(
  entryId: string,
  userId: string,
  tagNames: string[],
): Promise<void> {
  const client = requireSupabase();
  const cleaned = Array.from(
    new Set(
      tagNames
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 30),
    ),
  );

  // Remove existing associations
  const { error: delError } = await client
    .from('entry_tags')
    .delete()
    .eq('entry_id', entryId);
  if (delError) throw delError;

  if (cleaned.length === 0) return;

  // Upsert tags for user
  const { data: upsertedTags, error: tagError } = await client
    .from('tags')
    .upsert(
      cleaned.map((name) => ({ user_id: userId, name })),
      { onConflict: 'user_id,name' },
    )
    .select('*');
  if (tagError) throw tagError;

  const tagIds = (upsertedTags ?? []).map((t) => (t as Tag).id);
  if (tagIds.length === 0) return;

  const { error: linkError } = await client
    .from('entry_tags')
    .insert(tagIds.map((tagId) => ({ entry_id: entryId, tag_id: tagId })));
  if (linkError) throw linkError;
}

export interface SaveDiaryEntryInput {
  userId: string;
  entryId?: string;
  title?: string | null;
  content: string;
  spokenLanguage: string;
  inputMode: InputMode;
  moodId?: string | null;
  entryDate?: string;
  isFavorite?: boolean;
  tags?: string[];
  newPhotoFiles?: File[];
  existingPhotoPaths?: string[];
  audioBlob?: Blob | null;
  audioDurationSeconds?: number | null;
  existingAudioPath?: string | null;
}

async function uploadPrivateMedia(
  userId: string,
  entryId: string,
  file: Blob,
  fileName: string,
): Promise<string> {
  const client = requireSupabase();
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${userId}/${entryId}/${Date.now()}-${safeName}`;
  const { error } = await client.storage.from('diary-media').upload(path, file, {
    cacheControl: '3600',
    upsert: false,
    contentType: file.type || undefined,
  });
  if (error) throw error;
  return path;
}

export async function saveDiaryEntry(input: SaveDiaryEntryInput): Promise<DiaryEntry> {
  const client = requireSupabase();
  const targetId = input.entryId ?? crypto.randomUUID();

  // Upload any new photos
  const uploadedPhotos: string[] = [...(input.existingPhotoPaths ?? [])];
  if (input.newPhotoFiles && input.newPhotoFiles.length > 0) {
    for (const file of input.newPhotoFiles) {
      const path = await uploadPrivateMedia(input.userId, targetId, file, file.name);
      uploadedPhotos.push(path);
    }
  }

  // Upload audio recording if provided
  let audioPath = input.existingAudioPath ?? null;
  if (input.audioBlob) {
    const ext = input.audioBlob.type.includes('mp4')
      ? 'm4a'
      : input.audioBlob.type.includes('ogg')
        ? 'ogg'
        : 'webm';
    audioPath = await uploadPrivateMedia(
      input.userId,
      targetId,
      input.audioBlob,
      `voice-note.${ext}`,
    );
  }

  const payload = {
    id: targetId,
    user_id: input.userId,
    title: input.title?.trim() ? input.title.trim() : null,
    content: input.content.trim(),
    spoken_language: input.spokenLanguage,
    input_mode: input.inputMode,
    mood_id: input.moodId || null,
    entry_date: input.entryDate || new Date().toISOString(),
    is_favorite: input.isFavorite ?? false,
    photo_paths: uploadedPhotos,
    audio_path: audioPath,
    audio_duration_seconds: input.audioDurationSeconds ?? null,
  };

  if (input.entryId) {
    const { error } = await client
      .from('diary_entries')
      .update(payload)
      .eq('id', input.entryId)
      .eq('user_id', input.userId);
    if (error) throw error;
  } else {
    const { error } = await client.from('diary_entries').insert(payload);
    if (error) throw error;
  }

  if (input.tags) {
    await syncEntryTags(targetId, input.userId, input.tags);
  }

  const saved = await fetchDiaryEntryById(targetId, input.userId);
  if (!saved) throw new Error('Unable to load saved diary entry.');
  return saved;
}

export async function toggleDiaryFavorite(
  entryId: string,
  userId: string,
  nextFavorite: boolean,
): Promise<void> {
  const client = requireSupabase();
  const { error } = await client
    .from('diary_entries')
    .update({ is_favorite: nextFavorite })
    .eq('id', entryId)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function deleteDiaryEntry(entry: DiaryEntry, userId: string): Promise<void> {
  const client = requireSupabase();
  const mediaToDelete = [
    ...(entry.photo_paths ?? []),
    ...(entry.audio_path ? [entry.audio_path] : []),
  ];
  if (mediaToDelete.length > 0) {
    await client.storage.from('diary-media').remove(mediaToDelete);
  }
  const { error } = await client
    .from('diary_entries')
    .delete()
    .eq('id', entry.id)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function getSignedDiaryMediaUrl(path: string): Promise<string | null> {
  const client = requireSupabase();
  const { data, error } = await client.storage
    .from('diary-media')
    .createSignedUrl(path, 3600);
  if (error) return null;
  return data.signedUrl;
}

// ---------------------------------------------------------------------------
// COMMUNITY ("Little Thoughts")
// ---------------------------------------------------------------------------
export async function fetchPublicThoughts(options?: {
  category?: ThoughtCategory | 'All';
  search?: string;
  limit?: number;
}): Promise<PublicThoughtFeedItem[]> {
  const client = requireSupabase();
  let query = client
    .from('public_thoughts_feed')
    .select('*')
    .order('created_at', { ascending: false });

  if (options?.category && options.category !== 'All') {
    query = query.eq('category', options.category);
  }
  if (options?.search && options.search.trim()) {
    query = query.ilike('content', `%${options.search.trim()}%`);
  }
  if (options?.limit) {
    query = query.limit(options.limit);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as PublicThoughtFeedItem[];
}

export async function publishThought(input: {
  userId: string;
  content: string;
  category: ThoughtCategory;
  visibility: ThoughtVisibility;
  language: string;
  sourceEntryId?: string | null;
}): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.from('public_thoughts').insert({
    user_id: input.userId,
    content: input.content.trim(),
    category: input.category,
    visibility: input.visibility,
    language: input.language,
    source_entry_id: input.sourceEntryId ?? null,
  });
  if (error) throw error;
}

export async function deletePublicThought(thoughtId: string, userId: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client
    .from('public_thoughts')
    .delete()
    .eq('id', thoughtId)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function toggleThoughtReaction(
  thoughtId: string,
  userId: string,
  currentlyReacted: boolean,
): Promise<void> {
  const client = requireSupabase();
  if (currentlyReacted) {
    const { error } = await client
      .from('reactions')
      .delete()
      .eq('thought_id', thoughtId)
      .eq('user_id', userId)
      .eq('reaction_type', 'heart');
    if (error) throw error;
  } else {
    const { error } = await client.from('reactions').insert({
      thought_id: thoughtId,
      user_id: userId,
      reaction_type: 'heart',
    });
    if (error) throw error;
  }
}

export async function fetchThoughtComments(
  thoughtId: string,
): Promise<ThoughtCommentFeedItem[]> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('thought_comments_feed')
    .select('*')
    .eq('thought_id', thoughtId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as ThoughtCommentFeedItem[];
}

export async function createThoughtComment(input: {
  thoughtId: string;
  userId: string;
  content: string;
  isAnonymous: boolean;
}): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.from('comments').insert({
    thought_id: input.thoughtId,
    user_id: input.userId,
    content: input.content.trim(),
    is_anonymous: input.isAnonymous,
  });
  if (error) throw error;
}

export async function deleteThoughtComment(commentId: string, userId: string): Promise<void> {
  const client = requireSupabase();
  const { error } = await client
    .from('comments')
    .delete()
    .eq('id', commentId)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function reportThought(input: {
  thoughtId: string;
  reporterId: string;
  reason: string;
  details?: string;
}): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.from('reports').insert({
    thought_id: input.thoughtId,
    reporter_id: input.reporterId,
    reason: input.reason,
    details: input.details?.trim() || null,
  });
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// PROFILES
// ---------------------------------------------------------------------------
export async function updateUserProfile(
  userId: string,
  updates: {
    username?: string;
    display_name?: string | null;
    bio?: string;
    preferred_language?: string;
    is_public?: boolean;
    avatar_url?: string | null;
  },
): Promise<void> {
  const client = requireSupabase();
  const { error } = await client.from('profiles').update(updates).eq('id', userId);
  if (error) throw error;
}

export async function uploadAvatar(userId: string, file: File): Promise<string> {
  const client = requireSupabase();
  const ext = file.name.split('.').pop()?.toLowerCase() || 'png';
  const path = `${userId}/avatar-${Date.now()}.${ext}`;
  const { error } = await client.storage.from('avatars').upload(path, file, {
    cacheControl: '3600',
    upsert: true,
    contentType: file.type,
  });
  if (error) throw error;
  const { data } = client.storage.from('avatars').getPublicUrl(path);
  return data.publicUrl;
}

export async function fetchPublicProfileByUsername(
  username: string,
): Promise<{ profile: PublicProfile | null; thoughts: PublicThoughtFeedItem[] }> {
  const client = requireSupabase();
  const { data: profileData, error: profileErr } = await client
    .from('public_profiles_view')
    .select('*')
    .ilike('username', username)
    .maybeSingle();

  if (profileErr) throw profileErr;
  if (!profileData) {
    return { profile: null, thoughts: [] };
  }

  const profile = profileData as PublicProfile;
  const { data: thoughtsData, error: thoughtsErr } = await client
    .from('public_thoughts_feed')
    .select('*')
    .eq('visibility', 'public')
    .eq('author_username', profile.username)
    .order('created_at', { ascending: false });

  if (thoughtsErr) throw thoughtsErr;
  return {
    profile,
    thoughts: (thoughtsData ?? []) as PublicThoughtFeedItem[],
  };
}

export async function fetchOwnPublicThoughts(
  userId: string,
): Promise<
  Array<{
    id: string;
    content: string;
    category: ThoughtCategory;
    visibility: ThoughtVisibility;
    language: string;
    created_at: string;
  }>
> {
  const client = requireSupabase();
  const { data, error } = await client
    .from('public_thoughts')
    .select('id, content, category, visibility, language, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as Array<{
    id: string;
    content: string;
    category: ThoughtCategory;
    visibility: ThoughtVisibility;
    language: string;
    created_at: string;
  }>;
}
