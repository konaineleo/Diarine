import type {
  DiaryEntry,
  EncryptedMediaMetadata,
  EntryMigrationState,
  EntryTranslation,
  InputMode,
  Mood,
  PublicProfile,
  PublicThoughtFeedItem,
  Tag,
  ThoughtCategory,
  ThoughtCommentFeedItem,
  ThoughtVisibility,
  TranslationTargetLanguage,
} from '../types/database';
import { DiaryCryptoError } from '../crypto/index.ts';
import {
  assertMatchingDmkEpoch,
  assertUnlockedSessionKeys,
  buildEncryptedMediaPath,
  decryptDiaryEntryPayload,
  decryptEntryTranslationRow,
  decryptMediaBlob,
  encryptDiaryEntryPayload,
  encryptEntryTranslationPayload,
  encryptMediaBlob,
  normalizeTagNames,
  type DiaryE2eeContext,
  type RawEncryptedTranslationRow,
} from './diaryCrypto';
import {
  addPreviewComment,
  deletePreviewComment,
  deletePreviewEntry,
  deletePreviewThought,
  deletePreviewTranslation,
  getPreviewComments,
  getPreviewEntries,
  getPreviewEntryById,
  getPreviewMoods,
  getPreviewOwnThoughts,
  getPreviewTags,
  getPreviewThoughts,
  getPreviewTranslations,
  isDevPreviewActive,
  isDevPreviewUser,
  publishPreviewThought,
  savePreviewEntry,
  togglePreviewFavorite,
  togglePreviewPinned,
  togglePreviewReaction,
  translatePreviewText,
  updatePreviewProfile,
  upsertPreviewTranslation,
} from './devPreviewStore';
import { requireSupabase } from './supabase';
import { inspectAccountEncryptionSummary } from './keyManagerService';

export type { DiaryE2eeContext };

type SupabaseClientLike = ReturnType<typeof requireSupabase>;

function resolveClient(clientOverride?: SupabaseClientLike): SupabaseClientLike {
  return clientOverride ?? requireSupabase();
}

export function inferMediaMimeType(
  pathOrName: string | null | undefined,
  kind: 'photo' | 'audio',
  fallbackType?: string | null,
): string {
  if (
    fallbackType &&
    fallbackType.trim().length > 0 &&
    fallbackType !== 'application/octet-stream'
  ) {
    return fallbackType;
  }
  const lower = (pathOrName ?? '').toLowerCase();
  if (kind === 'audio') {
    if (lower.endsWith('.m4a') || lower.includes('mp4')) return 'audio/mp4';
    if (lower.endsWith('.ogg')) return 'audio/ogg';
    if (lower.endsWith('.wav')) return 'audio/wav';
    if (lower.endsWith('.mp3') || lower.includes('mpeg')) return 'audio/mpeg';
    return 'audio/webm';
  }
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

function assertAuthorizedEntryMediaPath(
  userId: string,
  entryId: string,
  path: string,
  encrypted: boolean,
): void {
  if (!path || path.startsWith('/') || path.includes('..') || path.includes('//')) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Invalid diary media storage path.');
  }
  const requiredPrefix = encrypted ? `${userId}/enc/${entryId}/` : `${userId}/`;
  if (!path.startsWith(requiredPrefix)) {
    throw new DiaryCryptoError(
      'INVALID_FORMAT',
      'Storage media path failed user/entry ownership verification.',
    );
  }
}

async function safeRemoveStorageObjects(
  client: SupabaseClientLike,
  paths: readonly string[],
): Promise<void> {
  const unique = Array.from(new Set(paths.filter((p) => typeof p === 'string' && p.length > 0)));
  if (unique.length === 0) return;
  try {
    await client.storage.from('diary-media').remove(unique);
  } catch {
    // Best-effort cleanup for rollback / post-commit orphans
  }
}

// ---------------------------------------------------------------------------
// MOODS
// ---------------------------------------------------------------------------
export async function fetchMoods(clientOverride?: SupabaseClientLike): Promise<Mood[]> {
  if (import.meta.env.DEV && isDevPreviewActive() && !clientOverride) {
    return getPreviewMoods();
  }
  const client = resolveClient(clientOverride);
  const { data, error } = await client
    .from('moods')
    .select('*')
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Mood[];
}

// ---------------------------------------------------------------------------
// DIARY ENTRIES (Strictly Private to Logged-in User via RLS + E2EE)
// ---------------------------------------------------------------------------
interface RawEntryTagRow {
  tag: Tag | null;
}

export interface RawDiaryRow {
  id: string;
  user_id: string;
  title: string | null;
  content: string | null;
  spoken_language: string | null;
  input_mode: InputMode | null;
  mood_id: string | null;
  entry_date: string;
  is_favorite: boolean;
  is_pinned: boolean;
  photo_paths: string[] | null;
  audio_path: string | null;
  audio_duration_seconds: number | null;
  created_at: string;
  updated_at: string;
  encryption_version?: number | null;
  dmk_epoch?: number | null;
  migration_state?: EntryMigrationState | null;
  migration_tx_id?: string | null;
  ciphertext?: string | null;
  iv?: string | null;
  pending_legacy_media?: string[] | null;
  mood: Mood | null;
  entry_tags?: RawEntryTagRow[];
}

function mapPlaintextDiaryRow(row: RawDiaryRow): DiaryEntry {
  const tags = (row.entry_tags ?? [])
    .map((et) => et.tag)
    .filter((t): t is Tag => Boolean(t));
  return {
    id: row.id,
    user_id: row.user_id,
    title: row.title,
    content: row.content ?? '',
    spoken_language: row.spoken_language ?? 'en-US',
    input_mode: row.input_mode ?? 'text',
    mood_id: row.mood_id,
    entry_date: row.entry_date,
    is_favorite: row.is_favorite,
    is_pinned: Boolean(row.is_pinned),
    photo_paths: row.photo_paths ?? [],
    audio_path: row.audio_path,
    audio_duration_seconds: row.audio_duration_seconds,
    created_at: row.created_at,
    updated_at: row.updated_at,
    mood: row.mood ?? null,
    tags,
    encryption_version: 0,
    dmk_epoch: null,
    migration_state: row.migration_state ?? 'plaintext',
    migration_tx_id: null,
    pending_legacy_media: [],
  };
}

async function hydrateDiaryRow(
  row: RawDiaryRow,
  userId: string,
  e2ee: DiaryE2eeContext | undefined,
  getMoodMap: () => Promise<Map<string, Mood>>,
): Promise<DiaryEntry> {
  const encVersion = row.encryption_version ?? 0;
  if (encVersion === 0) {
    return mapPlaintextDiaryRow(row);
  }

  const sessionKeys = assertUnlockedSessionKeys(
    e2ee?.sessionKeys,
    userId,
    'decrypt your private diary entries',
  );
  const payload = await decryptDiaryEntryPayload({
    sessionKeys,
    userId: row.user_id,
    entryId: row.id,
    dmkEpoch: row.dmk_epoch,
    encryptionVersion: encVersion,
    iv: row.iv,
    ciphertext: row.ciphertext,
  });

  if (row.user_id !== userId) {
    throw new DiaryCryptoError('INVALID_KEY', 'Cross-user diary entry rejected.');
  }

  const photoPaths = row.photo_paths ?? [];
  for (const p of photoPaths) {
    assertAuthorizedEntryMediaPath(row.user_id, row.id, p, true);
  }
  if (row.audio_path) {
    assertAuthorizedEntryMediaPath(row.user_id, row.id, row.audio_path, true);
  }

  let resolvedMood: Mood | null = null;
  if (payload.mood_id) {
    const moodMap = await getMoodMap();
    resolvedMood = moodMap.get(payload.mood_id) ?? null;
  }

  const hydratedTags: Tag[] = payload.tags.map((name) => ({
    id: `enc-tag:${name}`,
    user_id: row.user_id,
    name,
    created_at: row.created_at,
  }));

  return {
    id: row.id,
    user_id: row.user_id,
    title: payload.title,
    content: payload.content,
    spoken_language: payload.spoken_language,
    input_mode: payload.input_mode,
    mood_id: payload.mood_id,
    entry_date: row.entry_date,
    is_favorite: payload.is_favorite,
    is_pinned: payload.is_pinned,
    photo_paths: photoPaths,
    audio_path: row.audio_path,
    audio_duration_seconds: payload.audio_duration_seconds,
    created_at: row.created_at,
    updated_at: row.updated_at,
    mood: resolvedMood,
    tags: hydratedTags,
    encryption_version: encVersion,
    dmk_epoch: row.dmk_epoch ?? sessionKeys.dmkEpoch,
    migration_state: row.migration_state ?? 'encrypted',
    migration_tx_id: row.migration_tx_id ?? null,
    pending_legacy_media: row.pending_legacy_media ?? [],
    media_metadata: payload.media_metadata,
  };
}

export async function fetchDiaryEntries(
  userId: string,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<DiaryEntry[]> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    return getPreviewEntries();
  }
  if (e2ee?.e2eeEnabled) {
    assertUnlockedSessionKeys(e2ee.sessionKeys, userId, 'view encrypted diary entries');
  }

  const client = resolveClient(clientOverride);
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
    .order('is_pinned', { ascending: false })
    .order('entry_date', { ascending: false });

  if (error) throw error;

  const rows = (data ?? []) as unknown as RawDiaryRow[];
  let cachedMoodMap: Map<string, Mood> | null = null;
  const getMoodMap = async () => {
    if (!cachedMoodMap) {
      const moodList = await fetchMoods(client).catch(() => []);
      cachedMoodMap = new Map(moodList.map((m) => [m.id, m]));
    }
    return cachedMoodMap;
  };

  const hydrated = await Promise.all(
    rows.map((row) => hydrateDiaryRow(row, userId, e2ee, getMoodMap)),
  );

  // Re-sort client-side because encrypted entries store `is_pinned` inside ciphertext
  return hydrated.sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
    return new Date(b.entry_date).getTime() - new Date(a.entry_date).getTime();
  });
}

export async function fetchDiaryEntryById(
  entryId: string,
  userId: string,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<DiaryEntry | null> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    return getPreviewEntryById(entryId);
  }
  if (e2ee?.e2eeEnabled) {
    assertUnlockedSessionKeys(e2ee.sessionKeys, userId, 'open encrypted diary pages');
  }

  const client = resolveClient(clientOverride);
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

  const getMoodMap = async () => {
    const moodList = await fetchMoods(client).catch(() => []);
    return new Map(moodList.map((m) => [m.id, m]));
  };

  return await hydrateDiaryRow(data as unknown as RawDiaryRow, userId, e2ee, getMoodMap);
}

export async function fetchUserTags(
  userId: string,
  clientOverride?: SupabaseClientLike,
): Promise<Tag[]> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    return getPreviewTags();
  }
  const client = resolveClient(clientOverride);
  const { data, error } = await client
    .from('tags')
    .select('*')
    .eq('user_id', userId)
    .order('name', { ascending: true });
  if (error) throw error;
  return (data ?? []) as Tag[];
}

async function syncEntryTags(
  client: SupabaseClientLike,
  entryId: string,
  userId: string,
  tagNames: string[],
): Promise<void> {
  const cleaned = normalizeTagNames(tagNames);

  const { error: delError } = await client
    .from('entry_tags')
    .delete()
    .eq('entry_id', entryId);
  if (delError) throw delError;

  if (cleaned.length === 0) return;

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
  isPinned?: boolean;
  tags?: string[];
  newPhotoFiles?: File[];
  existingPhotoPaths?: string[];
  audioBlob?: Blob | null;
  audioDurationSeconds?: number | null;
  existingAudioPath?: string | null;
  e2ee?: DiaryE2eeContext;
  /**
   * Required when an E2EE-configured user explicitly chooses to save edits to an
   * existing legacy plaintext (v0) entry rather than migrating it first.
   */
  confirmLegacyPlaintextEdit?: boolean;
}

async function uploadPlaintextMedia(
  client: SupabaseClientLike,
  userId: string,
  entryId: string,
  file: Blob,
  fileName: string,
): Promise<string> {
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

async function uploadEncryptedMediaObject(
  client: SupabaseClientLike,
  params: {
    sessionKeys: ReturnType<typeof assertUnlockedSessionKeys>;
    userId: string;
    entryId: string;
    batchId: string;
    kind: 'photo' | 'audio';
    blob: Blob;
    resolvedMimeType?: string;
  },
): Promise<{ path: string; metadata: EncryptedMediaMetadata }> {
  const storagePath = buildEncryptedMediaPath(params.userId, params.entryId, params.batchId);
  const { encryptedBlob, mimeType } = await encryptMediaBlob({
    sessionKeys: params.sessionKeys,
    userId: params.userId,
    entryId: params.entryId,
    storagePath,
    kind: params.kind,
    blob: params.blob,
    resolvedMimeType: params.resolvedMimeType,
  });

  const { error } = await client.storage.from('diary-media').upload(storagePath, encryptedBlob, {
    cacheControl: '3600',
    upsert: false,
    contentType: 'application/octet-stream',
  });
  if (error) throw error;

  return {
    path: storagePath,
    metadata: {
      kind: params.kind,
      mime_type: mimeType,
    },
  };
}

interface ReconciledDiaryRow {
  id: string;
  iv?: string | null;
  photo_paths?: string[] | null;
  audio_path?: string | null;
}

async function reconcileSaveEntryCommitOutcome(params: {
  client: SupabaseClientLike;
  userId: string;
  entryId: string;
  isUpdate: boolean;
  newlyUploadedPaths: readonly string[];
  expectedIv: string | null;
  writeError: unknown;
}): Promise<void> {
  const { client, userId, entryId, isUpdate, newlyUploadedPaths, expectedIv, writeError } = params;
  const rawErrMsg =
    writeError instanceof Error
      ? writeError.message
      : typeof writeError === 'object' && writeError !== null && 'message' in writeError
        ? String((writeError as { message: unknown }).message)
        : 'Unable to confirm diary save outcome.';

  const fetchReconciled = async (): Promise<ReconciledDiaryRow | null> => {
    const { data, error } = await client
      .from('diary_entries')
      .select('id, iv, photo_paths, audio_path')
      .eq('id', entryId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Diary save outcome is unknown and reconciliation failed (${rawErrMsg}). Uploaded media was preserved safely; refresh before retrying.`,
      );
    }
    return (data as ReconciledDiaryRow | null) ?? null;
  };

  let recRow: ReconciledDiaryRow | null = null;
  try {
    recRow = await fetchReconciled();
  } catch (err) {
    if (err instanceof Error && err.message.includes('Uploaded media was preserved safely')) {
      throw err;
    }
    throw new Error(
      `Diary save outcome is unknown and reconciliation failed (${rawErrMsg}). Uploaded media was preserved safely; refresh before retrying.`,
    );
  }

  // Insert did not commit: DB row does not exist -> safe to clean newlyUploadedPaths
  if (!isUpdate && !recRow) {
    await safeRemoveStorageObjects(client, newlyUploadedPaths);
    throw writeError instanceof Error ? writeError : new Error(rawErrMsg);
  }

  // New insert DID commit before connection dropped: NEVER delete newlyUploadedPaths
  if (!isUpdate && recRow) {
    return;
  }

  if (isUpdate && recRow) {
    const referencedPaths = new Set<string>([
      ...(recRow.photo_paths ?? []),
      ...(recRow.audio_path ? [recRow.audio_path] : []),
    ]);
    const anyNewMediaReferenced = newlyUploadedPaths.some((p) => referencedPaths.has(p));
    const encryptedUpdateMatched = expectedIv !== null && recRow.iv === expectedIv;

    if (anyNewMediaReferenced || encryptedUpdateMatched) {
      // Server committed this exact save: preserve newlyUploadedPaths
      return;
    }

    // DB conclusively holds pre-update state and references none of newlyUploadedPaths
    await safeRemoveStorageObjects(client, newlyUploadedPaths);
    throw writeError instanceof Error ? writeError : new Error(rawErrMsg);
  }

  // Any remaining unexpected state: preserve uploaded media rather than deleting blindly
  throw new Error(
    `Diary save outcome could not be verified (${rawErrMsg}). Uploaded media was preserved safely; refresh before retrying.`,
  );
}

async function assertAuthenticatedSessionForWrite(
  client: SupabaseClientLike,
  userId: string,
): Promise<void> {
  const authClient = (
    client as unknown as {
      auth?: {
        getSession?: () => Promise<{
          data?: { session?: { user?: { id?: string } } | null };
          error?: unknown;
        }>;
      };
    }
  ).auth;
  if (!authClient?.getSession) {
    return;
  }
  const sessionRes = await authClient.getSession();
  if (sessionRes.error || !sessionRes.data?.session?.user?.id) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      'Sign in with an active session before saving diary changes.',
    );
  }
  if (sessionRes.data.session.user.id !== userId) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      'Authenticated session does not match diary entry owner.',
    );
  }
}

async function resolveAuthoritativeWritePolicy(
  client: SupabaseClientLike,
  userId: string,
  e2ee: DiaryE2eeContext | undefined,
  actionDescription: string,
): Promise<{
  accountStatus: 'unconfigured' | 'configured';
  sessionKeys: ReturnType<typeof assertUnlockedSessionKeys> | null;
}> {
  await assertAuthenticatedSessionForWrite(client, userId);

  const summary = await inspectAccountEncryptionSummary(client, userId);
  if (summary.status === 'incomplete') {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      'Diary encryption setup is incomplete on the server. Resolve Private Diary Lock setup before writing.',
    );
  }

  if (summary.status === 'configured') {
    if (e2ee?.e2eeEnabled === false) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        'End-to-end encryption is configured on this account; plaintext mode is not permitted.',
      );
    }
    const unlocked = assertUnlockedSessionKeys(
      e2ee?.sessionKeys,
      userId,
      actionDescription,
    );
    assertMatchingDmkEpoch(unlocked, summary.dmkEpoch);
    return {
      accountStatus: 'configured',
      sessionKeys: unlocked,
    };
  }

  if (e2ee?.e2eeEnabled === true || e2ee?.sessionKeys) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      'E2EE context is inconsistent with server key configuration (no encryption keys exist on account).',
    );
  }

  return {
    accountStatus: 'unconfigured',
    sessionKeys: null,
  };
}

const entryMutationQueues = new Map<string, Promise<unknown>>();

function enqueueEntryMutation<T>(
  userId: string,
  entryId: string,
  task: () => Promise<T>,
): Promise<T> {
  const queueKey = `${userId}:${entryId}`;
  const prev = entryMutationQueues.get(queueKey) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(() => task());
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  entryMutationQueues.set(queueKey, tail);

  void tail.finally(() => {
    if (entryMutationQueues.get(queueKey) === tail) {
      entryMutationQueues.delete(queueKey);
    }
  });

  return run;
}

export function _getPendingEntryMutationQueueCountForTest(): number {
  return entryMutationQueues.size;
}

export async function saveDiaryEntry(
  input: SaveDiaryEntryInput,
  clientOverride?: SupabaseClientLike,
): Promise<DiaryEntry> {
  if (import.meta.env.DEV && isDevPreviewUser(input.userId) && !clientOverride) {
    return savePreviewEntry(input);
  }
  const client = resolveClient(clientOverride);
  const targetId = input.entryId ?? crypto.randomUUID();

  const executeSave = async (): Promise<DiaryEntry> => {
    const newlyUploadedPaths: string[] = [];
    let dbWriteState: 'not_started' | 'unknown' | 'committed' = 'not_started';

    try {
    const authPolicy = await resolveAuthoritativeWritePolicy(
      client,
      input.userId,
      input.e2ee,
      'save encrypted diary entries',
    );

    // Determine authoritative encryption mode:
    // - On edit: preserve existing entry's encryption_version (v=0 requires explicit legacy confirmation when E2EE is configured; v=1 stays v=1).
    // - On create: configured E2EE users ALWAYS write v=1 encrypted entries and never fall back to v=0 plaintext.
    let existingRow: RawDiaryRow | null = null;
    if (input.entryId) {
      const { data, error } = await client
        .from('diary_entries')
        .select('*')
        .eq('id', input.entryId)
        .eq('user_id', input.userId)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        throw new Error('Diary entry not found or access denied.');
      }
      existingRow = data as unknown as RawDiaryRow;
    }

    let useEncryptedMode: boolean;
    if (existingRow) {
      const existingEncVersion = existingRow.encryption_version ?? 0;
      if (existingEncVersion >= 1) {
        if (authPolicy.accountStatus !== 'configured' || !authPolicy.sessionKeys) {
          throw new DiaryCryptoError(
            'INVALID_KEY',
            'Cannot modify encrypted diary entry without configured unlocked E2EE keys.',
          );
        }
        useEncryptedMode = true;
      } else {
        if (authPolicy.accountStatus === 'configured' && !input.confirmLegacyPlaintextEdit) {
          throw new DiaryCryptoError(
            'INVALID_PARAMS',
            'This diary entry is still stored in legacy plaintext (v0) format. Explicitly confirm editing in legacy plaintext or encrypt legacy entries in Profile → Private Diary Lock.',
          );
        }
        useEncryptedMode = false;
      }
    } else {
      useEncryptedMode = authPolicy.accountStatus === 'configured';
    }

    if (useEncryptedMode) {
      const sessionKeys = assertUnlockedSessionKeys(
        authPolicy.sessionKeys,
        input.userId,
        'encrypt diary content and media',
      );
      const batchId = crypto.randomUUID();
      const nextMediaMetadata: Record<string, EncryptedMediaMetadata> = {};

      let existingEncryptedPayload: Awaited<ReturnType<typeof decryptDiaryEntryPayload>> | null =
        null;
      if (existingRow) {
        assertMatchingDmkEpoch(sessionKeys, existingRow.dmk_epoch);
        existingEncryptedPayload = await decryptDiaryEntryPayload({
          sessionKeys,
          userId: existingRow.user_id,
          entryId: existingRow.id,
          dmkEpoch: existingRow.dmk_epoch,
          encryptionVersion: existingRow.encryption_version ?? 1,
          iv: existingRow.iv,
          ciphertext: existingRow.ciphertext,
        });
      }

      // Preserve metadata for kept existing encrypted photos
      const keptPhotos = [...(input.existingPhotoPaths ?? [])];
      for (const path of keptPhotos) {
        assertAuthorizedEntryMediaPath(input.userId, targetId, path, true);
        const existingMeta = existingEncryptedPayload?.media_metadata?.[path];
        if (existingMeta) {
          nextMediaMetadata[path] = existingMeta;
        }
      }

      // Encrypt & upload newly added photos BEFORE touching database row
      const uploadedPhotos: string[] = [...keptPhotos];
      if (input.newPhotoFiles && input.newPhotoFiles.length > 0) {
        for (const file of input.newPhotoFiles) {
          const { path, metadata } = await uploadEncryptedMediaObject(client, {
            sessionKeys,
            userId: input.userId,
            entryId: targetId,
            batchId,
            kind: 'photo',
            blob: file,
            resolvedMimeType: inferMediaMimeType(file.name, 'photo', file.type),
          });
          newlyUploadedPaths.push(path);
          uploadedPhotos.push(path);
          nextMediaMetadata[path] = metadata;
        }
      }

      // Encrypt & upload audio if provided, or preserve existing encrypted audio metadata
      let audioPath = input.existingAudioPath ?? null;
      if (audioPath) {
        assertAuthorizedEntryMediaPath(input.userId, targetId, audioPath, true);
        const existingAudioMeta = existingEncryptedPayload?.media_metadata?.[audioPath];
        if (existingAudioMeta) {
          nextMediaMetadata[audioPath] = existingAudioMeta;
        }
      }
      if (input.audioBlob) {
        const { path, metadata } = await uploadEncryptedMediaObject(client, {
          sessionKeys,
          userId: input.userId,
          entryId: targetId,
          batchId,
          kind: 'audio',
          blob: input.audioBlob,
          resolvedMimeType: inferMediaMimeType(null, 'audio', input.audioBlob.type),
        });
        newlyUploadedPaths.push(path);
        audioPath = path;
        nextMediaMetadata[path] = metadata;
      }

      const { envelope, dmkEpoch } = await encryptDiaryEntryPayload({
        sessionKeys,
        userId: input.userId,
        entryId: targetId,
        payload: {
          title: input.title?.trim() ? input.title.trim() : null,
          content: input.content.trim(),
          spoken_language: input.spokenLanguage,
          input_mode: input.inputMode,
          mood_id: input.moodId || null,
          is_favorite: input.isFavorite ?? false,
          is_pinned: input.isPinned ?? false,
          tags: normalizeTagNames(input.tags ?? existingEncryptedPayload?.tags ?? []),
          audio_duration_seconds: input.audioDurationSeconds ?? null,
          media_metadata: nextMediaMetadata,
        },
      });

      const entryDate = input.entryDate || existingRow?.entry_date || new Date().toISOString();

      if (existingRow) {
        dbWriteState = 'unknown';
        try {
          // Direct UPDATE only touches columns granted in 006_e2ee_schema.sql
          const { error } = await client
            .from('diary_entries')
            .update({
              title: null,
              content: null,
              spoken_language: null,
              input_mode: null,
              mood_id: null,
              entry_date: entryDate,
              is_favorite: false,
              is_pinned: false,
              photo_paths: uploadedPhotos,
              audio_path: audioPath,
              audio_duration_seconds: null,
              ciphertext: envelope.ciphertext,
              iv: envelope.iv,
            })
            .eq('id', existingRow.id)
            .eq('user_id', input.userId);
          if (error) throw error;
          dbWriteState = 'committed';
        } catch (writeErr) {
          await reconcileSaveEntryCommitOutcome({
            client,
            userId: input.userId,
            entryId: existingRow.id,
            isUpdate: true,
            newlyUploadedPaths,
            expectedIv: envelope.iv,
            writeError: writeErr,
          });
          dbWriteState = 'committed';
        }

        // Clean up removed old encrypted media objects ONLY after DB update succeeded
        const removedOldPaths = [
          ...(existingRow.photo_paths ?? []).filter((p) => !uploadedPhotos.includes(p)),
          ...(existingRow.audio_path && existingRow.audio_path !== audioPath
            ? [existingRow.audio_path]
            : []),
        ];
        await safeRemoveStorageObjects(client, removedOldPaths);
      } else {
        dbWriteState = 'unknown';
        try {
          const { error } = await client.from('diary_entries').insert({
            id: targetId,
            user_id: input.userId,
            encryption_version: 1,
            dmk_epoch: dmkEpoch,
            migration_state: 'encrypted',
            migration_tx_id: null,
            pending_legacy_media: [],
            ciphertext: envelope.ciphertext,
            iv: envelope.iv,
            title: null,
            content: null,
            spoken_language: null,
            input_mode: null,
            mood_id: null,
            entry_date: entryDate,
            is_favorite: false,
            is_pinned: false,
            photo_paths: uploadedPhotos,
            audio_path: audioPath,
            audio_duration_seconds: null,
          });
          if (error) throw error;
          dbWriteState = 'committed';
        } catch (writeErr) {
          await reconcileSaveEntryCommitOutcome({
            client,
            userId: input.userId,
            entryId: targetId,
            isUpdate: false,
            newlyUploadedPaths,
            expectedIv: envelope.iv,
            writeError: writeErr,
          });
          dbWriteState = 'committed';
        }
      }

      const saved = await fetchDiaryEntryById(
        targetId,
        input.userId,
        { e2eeEnabled: true, sessionKeys },
        client,
      );
      if (!saved) throw new Error('Unable to load saved diary entry.');
      return saved;
    }

    // -----------------------------------------------------------------------
    // Legacy v=0 Plaintext Path (only when unconfigured, OR explicitly confirmed v=0 edit)
    // -----------------------------------------------------------------------
    if (authPolicy.accountStatus === 'configured' && !existingRow) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        'Configured E2EE accounts cannot create plaintext v0 diary entries.',
      );
    }
    if (existingRow && (existingRow.encryption_version ?? 0) >= 1) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        'Encrypted diary entries cannot fall back to plaintext writes.',
      );
    }
    const uploadedPhotos: string[] = [...(input.existingPhotoPaths ?? [])];
    if (input.newPhotoFiles && input.newPhotoFiles.length > 0) {
      for (const file of input.newPhotoFiles) {
        const path = await uploadPlaintextMedia(client, input.userId, targetId, file, file.name);
        newlyUploadedPaths.push(path);
        uploadedPhotos.push(path);
      }
    }

    let audioPath = input.existingAudioPath ?? null;
    if (input.audioBlob) {
      const ext = input.audioBlob.type.includes('mp4')
        ? 'm4a'
        : input.audioBlob.type.includes('ogg')
          ? 'ogg'
          : 'webm';
      audioPath = await uploadPlaintextMedia(
        client,
        input.userId,
        targetId,
        input.audioBlob,
        `voice-note.${ext}`,
      );
      newlyUploadedPaths.push(audioPath);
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
      is_pinned: input.isPinned ?? false,
      photo_paths: uploadedPhotos,
      audio_path: audioPath,
      audio_duration_seconds: input.audioDurationSeconds ?? null,
    };

    dbWriteState = 'unknown';
    try {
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
      dbWriteState = 'committed';
    } catch (writeErr) {
      await reconcileSaveEntryCommitOutcome({
        client,
        userId: input.userId,
        entryId: targetId,
        isUpdate: Boolean(input.entryId),
        newlyUploadedPaths,
        expectedIv: null,
        writeError: writeErr,
      });
      dbWriteState = 'committed';
    }

    if (input.audioBlob && audioPath) {
      const { error: recErr } = await client.from('voice_recordings').insert({
        user_id: input.userId,
        entry_id: targetId,
        storage_path: audioPath,
        mime_type: input.audioBlob.type || 'audio/webm',
        duration_seconds: input.audioDurationSeconds ?? null,
        language_code: input.spokenLanguage,
      });
      if (recErr) throw recErr;
    }

    if (input.tags) {
      await syncEntryTags(client, targetId, input.userId, input.tags);
    }

    const saved = await fetchDiaryEntryById(targetId, input.userId, input.e2ee, client);
    if (!saved) throw new Error('Unable to load saved diary entry.');
    return saved;
  } catch (err) {
    // Only delete uploaded media if the DB write was never started; after DB write starts,
    // reconciliation above proves rollback before cleaning anything.
      if (dbWriteState === 'not_started') {
        await safeRemoveStorageObjects(client, newlyUploadedPaths);
      }
      throw err;
    }
  };

  if (input.entryId) {
    return await enqueueEntryMutation(input.userId, targetId, executeSave);
  }
  return await executeSave();
}

export interface EntryBooleanToggleResult {
  readonly is_favorite: boolean;
  readonly is_pinned: boolean;
}

async function toggleEncryptedBooleanField(
  client: SupabaseClientLike,
  entryId: string,
  userId: string,
  field: 'is_favorite' | 'is_pinned',
  nextValue: boolean,
  e2ee?: DiaryE2eeContext,
): Promise<EntryBooleanToggleResult> {
  return await enqueueEntryMutation(userId, entryId, async () => {
    const authPolicy = await resolveAuthoritativeWritePolicy(
      client,
      userId,
      e2ee,
      'update encrypted entry status',
    );
    const { data, error } = await client
      .from('diary_entries')
      .select('*')
      .eq('id', entryId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Diary entry not found.');

    const row = data as unknown as RawDiaryRow;
    if ((row.encryption_version ?? 0) >= 1) {
      if (authPolicy.accountStatus !== 'configured' || !authPolicy.sessionKeys) {
        throw new DiaryCryptoError(
          'INVALID_KEY',
          'Cannot update encrypted entry without configured unlocked E2EE keys.',
        );
      }
      const sessionKeys = assertUnlockedSessionKeys(
        authPolicy.sessionKeys,
        userId,
        'update encrypted entry status',
      );
      const decrypted = await decryptDiaryEntryPayload({
        sessionKeys,
        userId: row.user_id,
        entryId: row.id,
        dmkEpoch: row.dmk_epoch,
        encryptionVersion: row.encryption_version ?? 1,
        iv: row.iv,
        ciphertext: row.ciphertext,
      });
      const updatedPayload = {
        ...decrypted,
        [field]: nextValue,
      };
      const { envelope } = await encryptDiaryEntryPayload({
        sessionKeys,
        userId,
        entryId,
        payload: updatedPayload,
      });
      const { error: updErr } = await client
        .from('diary_entries')
        .update({
          ciphertext: envelope.ciphertext,
          iv: envelope.iv,
        })
        .eq('id', entryId)
        .eq('user_id', userId);
      if (updErr) throw updErr;
      return {
        is_favorite: updatedPayload.is_favorite,
        is_pinned: updatedPayload.is_pinned,
      };
    }

    const { error: updErr } = await client
      .from('diary_entries')
      .update({ [field]: nextValue })
      .eq('id', entryId)
      .eq('user_id', userId);
    if (updErr) throw updErr;
    return {
      is_favorite: field === 'is_favorite' ? nextValue : Boolean(row.is_favorite),
      is_pinned: field === 'is_pinned' ? nextValue : Boolean(row.is_pinned),
    };
  });
}

export async function toggleDiaryFavorite(
  entryId: string,
  userId: string,
  nextFavorite: boolean,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<EntryBooleanToggleResult> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    togglePreviewFavorite(entryId, nextFavorite);
    const updated = getPreviewEntryById(entryId);
    return {
      is_favorite: updated?.is_favorite ?? nextFavorite,
      is_pinned: updated?.is_pinned ?? false,
    };
  }
  const client = resolveClient(clientOverride);
  return await toggleEncryptedBooleanField(
    client,
    entryId,
    userId,
    'is_favorite',
    nextFavorite,
    e2ee,
  );
}

export async function toggleDiaryPinned(
  entryId: string,
  userId: string,
  nextPinned: boolean,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<EntryBooleanToggleResult> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    togglePreviewPinned(entryId, nextPinned);
    const updated = getPreviewEntryById(entryId);
    return {
      is_favorite: updated?.is_favorite ?? false,
      is_pinned: updated?.is_pinned ?? nextPinned,
    };
  }
  const client = resolveClient(clientOverride);
  return await toggleEncryptedBooleanField(
    client,
    entryId,
    userId,
    'is_pinned',
    nextPinned,
    e2ee,
  );
}

export async function deleteDiaryEntry(
  entry: DiaryEntry,
  userId: string,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<void> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    deletePreviewEntry(entry.id);
    return;
  }
  const client = resolveClient(clientOverride);
  await resolveAuthoritativeWritePolicy(
    client,
    userId,
    e2ee,
    'delete diary entries',
  );

  // Collect media paths from both the authoritative DB row (if still present)
  // and caller entry snapshot so retry attempts after storage failures still
  // know which objects to remove even after the DB row has been deleted.
  const { data: existingRow, error: lookupError } = await client
    .from('diary_entries')
    .select('id, photo_paths, audio_path, pending_legacy_media')
    .eq('id', entry.id)
    .eq('user_id', userId)
    .maybeSingle();
  if (lookupError) throw lookupError;

  const rowMedia = existingRow as {
    photo_paths?: string[] | null;
    audio_path?: string | null;
    pending_legacy_media?: string[] | null;
  } | null;

  const mediaToDelete = Array.from(
    new Set(
      [
        ...(entry.photo_paths ?? []),
        ...(rowMedia?.photo_paths ?? []),
        ...(entry.audio_path ? [entry.audio_path] : []),
        ...(rowMedia?.audio_path ? [rowMedia.audio_path] : []),
        ...(entry.pending_legacy_media ?? []),
        ...(rowMedia?.pending_legacy_media ?? []),
      ].filter((p): p is string => typeof p === 'string' && p.length > 0),
    ),
  );

  // 1. Delete the database record FIRST; never remove storage media while DB may still reference it.
  const { error: deleteError } = await client
    .from('diary_entries')
    .delete()
    .eq('id', entry.id)
    .eq('user_id', userId);
  if (deleteError) throw deleteError;

  // 2. Confirm DB deletion committed cleanly (guards against ambiguous/partial outcomes).
  const { data: remainingRow, error: verifyError } = await client
    .from('diary_entries')
    .select('id')
    .eq('id', entry.id)
    .eq('user_id', userId)
    .maybeSingle();
  if (verifyError) throw verifyError;
  if (remainingRow) {
    throw new Error('Diary entry still exists in database; attached media was preserved.');
  }

  // 3. Remove attached storage media only after DB deletion is verified; surface errors
  // explicitly so callers do not navigate away or silently orphan storage objects.
  if (mediaToDelete.length > 0) {
    const { error: storageError } = await client.storage
      .from('diary-media')
      .remove(mediaToDelete);
    if (storageError) {
      throw new Error(
        `Diary entry deleted, but failed to delete attached media (${storageError.message}). Retry deletion to remove remaining storage objects.`,
      );
    }
  }
}

export function createMediaAbortError(message = 'Diary media operation was aborted.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isMediaAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function throwIfMediaAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createMediaAbortError();
  }
}

async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfMediaAborted(signal);
  if (!signal) {
    return await promise;
  }

  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(createMediaAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([promise, abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function assertEncryptedMediaSessionValid(params: {
  expectedKeys: ReturnType<typeof assertUnlockedSessionKeys> | null;
  e2ee?: DiaryE2eeContext;
  userId: string;
  signal?: AbortSignal;
  isSessionValid?: () => boolean;
  actionDescription: string;
}): void {
  throwIfMediaAborted(params.signal);
  if (params.isSessionValid && !params.isSessionValid()) {
    throw createMediaAbortError('Diary media session is no longer valid.');
  }
  if (params.expectedKeys) {
    if (params.expectedKeys.isCleared()) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        `Diary is locked. Unlock your diary with your Diary Password or Recovery Key to ${params.actionDescription}.`,
      );
    }
    if (params.e2ee && params.e2ee.sessionKeys !== params.expectedKeys) {
      throw createMediaAbortError('Diary session changed while processing media.');
    }
    assertUnlockedSessionKeys(
      params.expectedKeys,
      params.userId,
      params.actionDescription,
    );
  }
}

function revokeObjectUrlsSafely(urls: readonly string[]): void {
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore revoke errors
    }
  }
}

export async function getSignedDiaryMediaUrl(
  path: string,
  clientOverride?: SupabaseClientLike,
): Promise<string | null> {
  if (import.meta.env.DEV && isDevPreviewActive() && !clientOverride) {
    return null;
  }
  const client = resolveClient(clientOverride);
  const { data, error } = await client.storage
    .from('diary-media')
    .createSignedUrl(path, 3600);
  if (error) return null;
  return data.signedUrl;
}

export async function downloadAndDecryptDiaryMedia(params: {
  entry: DiaryEntry;
  path: string;
  kind: 'photo' | 'audio';
  userId: string;
  e2ee?: DiaryE2eeContext;
  clientOverride?: SupabaseClientLike;
  signal?: AbortSignal;
  isSessionValid?: () => boolean;
}): Promise<Blob> {
  const { entry, path, kind, userId, e2ee, signal, isSessionValid } = params;
  const isEncrypted = (entry.encryption_version ?? 0) >= 1;
  throwIfMediaAborted(signal);
  assertAuthorizedEntryMediaPath(userId, entry.id, path, isEncrypted);

  const allowedList =
    kind === 'photo' ? (entry.photo_paths ?? []) : entry.audio_path ? [entry.audio_path] : [];
  if (!allowedList.includes(path)) {
    throw new DiaryCryptoError(
      'INVALID_FORMAT',
      'Requested media path is not attached to this diary entry.',
    );
  }

  const expectedKeys = isEncrypted
    ? assertUnlockedSessionKeys(
        e2ee?.sessionKeys,
        userId,
        'decrypt private diary media',
      )
    : null;

  assertEncryptedMediaSessionValid({
    expectedKeys,
    e2ee,
    userId,
    signal,
    isSessionValid,
    actionDescription: 'decrypt private diary media',
  });

  const client = resolveClient(params.clientOverride);
  const { data, error } = await raceWithAbort(
    client.storage.from('diary-media').download(path),
    signal,
  );
  if (error || !data) {
    throw error ?? new Error('Unable to download diary media.');
  }

  assertEncryptedMediaSessionValid({
    expectedKeys,
    e2ee,
    userId,
    signal,
    isSessionValid,
    actionDescription: 'decrypt private diary media',
  });

  if (!isEncrypted) {
    return data;
  }

  const sessionKeys = expectedKeys!;
  const epoch = assertMatchingDmkEpoch(sessionKeys, entry.dmk_epoch);
  const meta = entry.media_metadata?.[path];
  if (!meta || meta.kind !== kind) {
    throw new DiaryCryptoError(
      'INVALID_FORMAT',
      'Encrypted media is missing authenticated metadata in its parent entry.',
    );
  }

  const decryptedBlob = await raceWithAbort(
    decryptMediaBlob({
      sessionKeys,
      userId,
      entryId: entry.id,
      dmkEpoch: epoch,
      storagePath: path,
      kind,
      mimeType: meta.mime_type,
      encryptedBlob: data,
    }),
    signal,
  );

  // Re-verify session and cancellation immediately after decryption completes
  assertEncryptedMediaSessionValid({
    expectedKeys,
    e2ee,
    userId,
    signal,
    isSessionValid,
    actionDescription: 'decrypt private diary media',
  });

  return decryptedBlob;
}

export interface ResolvedDiaryMediaItem {
  readonly path: string;
  readonly url: string;
  readonly revokable: boolean;
  readonly blob?: Blob;
}

export async function resolveDiaryEntryMedia(params: {
  entry: DiaryEntry;
  userId: string;
  e2ee?: DiaryE2eeContext;
  clientOverride?: SupabaseClientLike;
  signal?: AbortSignal;
  isSessionValid?: () => boolean;
}): Promise<{
  photos: ResolvedDiaryMediaItem[];
  audio: ResolvedDiaryMediaItem | null;
}> {
  const { entry, userId, e2ee, clientOverride, signal, isSessionValid } = params;
  const isEncrypted = (entry.encryption_version ?? 0) >= 1;

  throwIfMediaAborted(signal);
  const expectedKeys =
    isEncrypted || e2ee?.e2eeEnabled
      ? assertUnlockedSessionKeys(
          e2ee?.sessionKeys,
          userId,
          'view private diary media',
        )
      : null;

  assertEncryptedMediaSessionValid({
    expectedKeys,
    e2ee,
    userId,
    signal,
    isSessionValid,
    actionDescription: 'view private diary media',
  });

  const createdUrls: string[] = [];
  const createSessionBoundObjectUrl = (blob: Blob): string => {
    assertEncryptedMediaSessionValid({
      expectedKeys,
      e2ee,
      userId,
      signal,
      isSessionValid,
      actionDescription: 'view private diary media',
    });
    const url = URL.createObjectURL(blob);
    createdUrls.push(url);
    return url;
  };

  try {
    const photos: ResolvedDiaryMediaItem[] = [];
    if ((entry.photo_paths?.length ?? 0) > 0) {
      if (!isEncrypted) {
        for (const path of entry.photo_paths) {
          throwIfMediaAborted(signal);
          if (isSessionValid && !isSessionValid()) {
            throw createMediaAbortError('Diary media session is no longer valid.');
          }
          const url = await raceWithAbort(
            getSignedDiaryMediaUrl(path, clientOverride),
            signal,
          );
          throwIfMediaAborted(signal);
          if (isSessionValid && !isSessionValid()) {
            throw createMediaAbortError('Diary media session is no longer valid.');
          }
          if (url) {
            photos.push({ path, url, revokable: false });
          }
        }
      } else {
        for (const path of entry.photo_paths) {
          const blob = await downloadAndDecryptDiaryMedia({
            entry,
            path,
            kind: 'photo',
            userId,
            e2ee,
            clientOverride,
            signal,
            isSessionValid,
          });
          photos.push({
            path,
            url: createSessionBoundObjectUrl(blob),
            revokable: true,
            blob,
          });
        }
      }
    }

    let audio: ResolvedDiaryMediaItem | null = null;
    if (entry.audio_path) {
      if (!isEncrypted) {
        throwIfMediaAborted(signal);
        if (isSessionValid && !isSessionValid()) {
          throw createMediaAbortError('Diary media session is no longer valid.');
        }
        const url = await raceWithAbort(
          getSignedDiaryMediaUrl(entry.audio_path, clientOverride),
          signal,
        );
        throwIfMediaAborted(signal);
        if (isSessionValid && !isSessionValid()) {
          throw createMediaAbortError('Diary media session is no longer valid.');
        }
        if (url) {
          audio = { path: entry.audio_path, url, revokable: false };
        }
      } else {
        const blob = await downloadAndDecryptDiaryMedia({
          entry,
          path: entry.audio_path,
          kind: 'audio',
          userId,
          e2ee,
          clientOverride,
          signal,
          isSessionValid,
        });
        audio = {
          path: entry.audio_path,
          url: createSessionBoundObjectUrl(blob),
          revokable: true,
          blob,
        };
      }
    }

    assertEncryptedMediaSessionValid({
      expectedKeys,
      e2ee,
      userId,
      signal,
      isSessionValid,
      actionDescription: 'view private diary media',
    });

    return { photos, audio };
  } catch (err) {
    revokeObjectUrlsSafely(createdUrls);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// COMMUNITY ("Little Thoughts") — Intentionally Public / Shared Copies Only
// ---------------------------------------------------------------------------
export async function fetchPublicThoughts(options?: {
  category?: ThoughtCategory | 'All';
  search?: string;
  limit?: number;
}): Promise<PublicThoughtFeedItem[]> {
  if (import.meta.env.DEV && isDevPreviewActive()) {
    return getPreviewThoughts(options);
  }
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

export async function publishThought(
  input: {
    userId: string;
    content: string;
    category: ThoughtCategory;
    visibility: ThoughtVisibility;
    language: string;
    sourceEntryId?: string | null;
  },
  clientOverride?: SupabaseClientLike,
): Promise<void> {
  if (import.meta.env.DEV && isDevPreviewUser(input.userId) && !clientOverride) {
    publishPreviewThought(input);
    return;
  }
  const client = resolveClient(clientOverride);
  // Intentional shared plaintext copy only: never attach DMK, ciphertext, or encrypted media paths.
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
  if (import.meta.env.DEV && isDevPreviewUser(userId)) {
    deletePreviewThought(thoughtId);
    return;
  }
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
  if (import.meta.env.DEV && isDevPreviewUser(userId)) {
    togglePreviewReaction(thoughtId, currentlyReacted);
    return;
  }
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
  if (import.meta.env.DEV && isDevPreviewActive()) {
    return getPreviewComments(thoughtId);
  }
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
  if (import.meta.env.DEV && isDevPreviewUser(input.userId)) {
    addPreviewComment(input);
    return;
  }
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
  if (import.meta.env.DEV && isDevPreviewUser(userId)) {
    for (const t of getPreviewThoughts()) {
      deletePreviewComment(t.id, commentId);
    }
    return;
  }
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
  if (import.meta.env.DEV && isDevPreviewUser(input.reporterId)) {
    return;
  }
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
  if (import.meta.env.DEV && isDevPreviewUser(userId)) {
    updatePreviewProfile(updates);
    return;
  }
  const client = requireSupabase();
  const { error } = await client.from('profiles').update(updates).eq('id', userId);
  if (error) throw error;
}

export async function uploadAvatar(userId: string, file: File): Promise<string> {
  if (import.meta.env.DEV && isDevPreviewUser(userId)) {
    return URL.createObjectURL(file);
  }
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
  if (import.meta.env.DEV && isDevPreviewUser(userId)) {
    return getPreviewOwnThoughts();
  }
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

// ---------------------------------------------------------------------------
// OPTIONAL DIARY ENTRY TRANSLATIONS
// ---------------------------------------------------------------------------

export interface TranslateDiaryTextInput {
  text: string;
  sourceLanguage?: string;
  targetLanguage: TranslationTargetLanguage;
  entryId?: string;
}

export interface TranslateDiaryTextResult {
  translatedText: string;
  detectedSourceLanguage?: string;
  modelUsed?: string;
  provider: string;
}

export async function translateDiaryText(
  input: TranslateDiaryTextInput,
): Promise<TranslateDiaryTextResult> {
  const cleaned = input.text.trim();
  if (!cleaned) {
    throw new Error('There is no diary text to translate yet.');
  }

  // Keep Dev Preview completely isolated from external translation APIs.
  if (import.meta.env.DEV && isDevPreviewActive()) {
    return translatePreviewText({
      text: cleaned,
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
    });
  }

  const client = requireSupabase();
  const {
    data: { session },
  } = await client.auth.getSession();

  if (!session?.access_token) {
    throw new Error('Please sign in to translate your diary entry.');
  }

  // Explicit plaintext boundary: user-requested AI translation sends only the selected text
  // over TLS to /api/translate (Groq primary / OpenAI fallback).
  const response = await fetch('/api/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      text: cleaned,
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
      entryId: input.entryId,
    }),
  });

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(
      'Translation endpoint (/api/translate) is not running in plain Vite dev. Run `vercel dev --local` or deploy to Vercel with GROQ_API_KEY / OPENAI_API_KEY configured.',
    );
  }

  const payload = (await response.json()) as {
    translatedText?: string;
    detectedSourceLanguage?: string;
    modelUsed?: string;
    provider?: string;
    error?: string;
  };

  if (!response.ok || !payload.translatedText) {
    throw new Error(payload.error || 'Translation service returned an error.');
  }

  return {
    translatedText: payload.translatedText,
    detectedSourceLanguage: payload.detectedSourceLanguage,
    modelUsed: payload.modelUsed,
    provider: payload.provider || 'groq-translate',
  };
}

export async function fetchEntryTranslations(
  entryId: string,
  userId: string,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<EntryTranslation[]> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    return getPreviewTranslations(entryId);
  }
  if (e2ee?.e2eeEnabled) {
    assertUnlockedSessionKeys(
      e2ee.sessionKeys,
      userId,
      'view encrypted diary translations',
    );
  }

  const client = resolveClient(clientOverride);
  const { data, error } = await client
    .from('entry_translations')
    .select('*')
    .eq('entry_id', entryId)
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });
  if (error) throw error;

  const rows = (data ?? []) as unknown as RawEncryptedTranslationRow[];
  return await Promise.all(
    rows.map((row) =>
      decryptEntryTranslationRow({
        row,
        sessionKeys: e2ee?.sessionKeys,
        userId,
      }),
    ),
  );
}

export interface UpsertEntryTranslationInput {
  entryId: string;
  userId: string;
  sourceLanguage: string;
  targetLanguage: TranslationTargetLanguage;
  sourceContentHash: string;
  translatedText: string;
  provider: string;
  e2ee?: DiaryE2eeContext;
}

export async function upsertEntryTranslation(
  input: UpsertEntryTranslationInput,
  clientOverride?: SupabaseClientLike,
): Promise<EntryTranslation> {
  if (import.meta.env.DEV && isDevPreviewUser(input.userId) && !clientOverride) {
    return upsertPreviewTranslation(input);
  }
  const client = resolveClient(clientOverride);

  const authPolicy = await resolveAuthoritativeWritePolicy(
    client,
    input.userId,
    input.e2ee,
    'save encrypted diary translations',
  );

  // Always match parent diary_entries encryption_version & dmk_epoch (enforced by 006 trigger)
  const { data: parentRow, error: parentErr } = await client
    .from('diary_entries')
    .select('encryption_version, dmk_epoch')
    .eq('id', input.entryId)
    .eq('user_id', input.userId)
    .maybeSingle();
  if (parentErr) throw parentErr;
  if (!parentRow) {
    throw new Error('Parent diary entry not found.');
  }

  const parentEncVersion =
    (parentRow as { encryption_version?: number | null }).encryption_version ?? 0;
  const parentEpoch = (parentRow as { dmk_epoch?: number | null }).dmk_epoch ?? null;

  if (parentEncVersion >= 1) {
    if (authPolicy.accountStatus !== 'configured' || !authPolicy.sessionKeys) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        'Cannot save encrypted translation without configured unlocked E2EE keys.',
      );
    }
    const sessionKeys = assertUnlockedSessionKeys(
      authPolicy.sessionKeys,
      input.userId,
      'encrypt and save diary translation',
    );
    assertMatchingDmkEpoch(sessionKeys, parentEpoch);

    const encrypted = await encryptEntryTranslationPayload({
      sessionKeys,
      userId: input.userId,
      entryId: input.entryId,
      targetLanguage: input.targetLanguage,
      sourceLanguage: input.sourceLanguage,
      sourceContentHash: input.sourceContentHash,
      translatedText: input.translatedText,
      provider: input.provider,
    });

    const { data, error } = await client
      .from('entry_translations')
      .upsert(
        {
          entry_id: input.entryId,
          user_id: input.userId,
          encryption_version: 1,
          dmk_epoch: encrypted.dmkEpoch,
          target_language_hmac: encrypted.targetLanguageHmac,
          ciphertext: encrypted.envelope.ciphertext,
          iv: encrypted.envelope.iv,
          target_language: null,
          source_language: null,
          source_content_hash: null,
          translated_text: null,
          provider: null,
        },
        { onConflict: 'entry_id,target_language_hmac' },
      )
      .select('*')
      .single();
    if (error) throw error;

    return await decryptEntryTranslationRow({
      row: data as unknown as RawEncryptedTranslationRow,
      sessionKeys,
      userId: input.userId,
    });
  }

  const { data, error } = await client
    .from('entry_translations')
    .upsert(
      {
        entry_id: input.entryId,
        user_id: input.userId,
        source_language: input.sourceLanguage,
        target_language: input.targetLanguage,
        source_content_hash: input.sourceContentHash,
        translated_text: input.translatedText,
        provider: input.provider,
      },
      { onConflict: 'entry_id,target_language' },
    )
    .select('*')
    .single();
  if (error) throw error;
  return data as EntryTranslation;
}

export async function deleteEntryTranslation(
  translationId: string,
  userId: string,
  e2ee?: DiaryE2eeContext,
  clientOverride?: SupabaseClientLike,
): Promise<void> {
  if (import.meta.env.DEV && isDevPreviewUser(userId) && !clientOverride) {
    deletePreviewTranslation(translationId);
    return;
  }
  if (e2ee?.e2eeEnabled) {
    assertUnlockedSessionKeys(
      e2ee.sessionKeys,
      userId,
      'delete encrypted diary translations',
    );
  }
  const client = resolveClient(clientOverride);
  const { error } = await client
    .from('entry_translations')
    .delete()
    .eq('id', translationId)
    .eq('user_id', userId);
  if (error) throw error;
}
