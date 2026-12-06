import {
  computeTranslationSourceIntegrityHmac,
  DiaryCryptoError,
  type DmkSessionKeys,
} from '../crypto/index.ts';
import type {
  EncryptedMediaMetadata,
  InputMode,
  Tag,
  TranslationTargetLanguage,
} from '../types/database.ts';
import {
  assertUnlockedSessionKeys,
  buildEncryptedMediaPath,
  encryptDiaryEntryPayload,
  encryptEntryTranslationPayload,
  encryptMediaBlob,
  normalizeTagNames,
} from './diaryCrypto.ts';
import { inferMediaMimeType } from './diaryService.ts';
import { computeContentHash } from './hash.ts';
import { requireSupabase } from './supabase.ts';

type SupabaseClientLike = ReturnType<typeof requireSupabase>;

function resolveClient(clientOverride?: SupabaseClientLike): SupabaseClientLike {
  return clientOverride ?? requireSupabase();
}

export interface LegacyMigrationInspection {
  readonly plaintextCount: number;
  readonly cleanupPendingCount: number;
  readonly plaintextEntryIds: string[];
  readonly cleanupPendingEntryIds: string[];
}

export interface MigrateEntryOutcome {
  readonly entryId: string;
  readonly status:
    | 'migrated'
    | 'already_encrypted'
    | 'cleanup_pending'
    | 'commit_unconfirmed'
    | 'failed';
  readonly remainingPaths?: string[];
  readonly error?: string;
}

export interface LegacyBatchMigrationProgress {
  readonly total: number;
  readonly processed: number;
  readonly migrated: number;
  readonly alreadyEncrypted: number;
  readonly cleanupPending: number;
  readonly commitUnconfirmed: number;
  readonly failed: number;
  readonly currentEntryId: string | null;
}

export interface LegacyBatchMigrationResult {
  readonly total: number;
  readonly migrated: number;
  readonly alreadyEncrypted: number;
  readonly cleanupPending: number;
  readonly commitUnconfirmed: number;
  readonly failed: number;
  readonly outcomes: MigrateEntryOutcome[];
}

interface MigrationEntryRow {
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
  encryption_version: number;
  dmk_epoch: number | null;
  migration_state: 'plaintext' | 'db_committed_cleanup_pending' | 'encrypted';
  migration_tx_id: string | null;
  pending_legacy_media: string[] | null;
  entry_tags?: Array<{ tag: Tag | null }>;
}

interface LegacyTranslationRow {
  id: string;
  entry_id: string;
  user_id: string;
  encryption_version: number;
  source_language: string | null;
  target_language: TranslationTargetLanguage | null;
  source_content_hash: string | null;
  translated_text: string | null;
  provider: string | null;
}

interface MigrateRpcResponse {
  status: 'committed' | 'already_committed';
  won_by_self: boolean;
  committed_tx_id: string | null;
  migration_state: 'plaintext' | 'db_committed_cleanup_pending' | 'encrypted';
  pending_legacy_media: string[];
}

interface CleanupRpcResponse {
  completed: boolean;
  migration_state: 'plaintext' | 'db_committed_cleanup_pending' | 'encrypted';
  remaining_paths: string[];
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
    // Best-effort cleanup; remaining objects stay tracked in DB if post-commit
  }
}

export async function inspectLegacyMigrationStatus(
  userId: string,
  clientOverride?: SupabaseClientLike,
): Promise<LegacyMigrationInspection> {
  const client = resolveClient(clientOverride);
  const { data, error } = await client
    .from('diary_entries')
    .select('id, encryption_version, migration_state')
    .eq('user_id', userId)
    .or('encryption_version.eq.0,migration_state.eq.db_committed_cleanup_pending');

  if (error) throw error;

  const plaintextEntryIds: string[] = [];
  const cleanupPendingEntryIds: string[] = [];

  for (const row of (data ?? []) as Array<{
    id: string;
    encryption_version: number;
    migration_state: string;
  }>) {
    if (row.encryption_version === 0) {
      plaintextEntryIds.push(row.id);
    } else if (row.migration_state === 'db_committed_cleanup_pending') {
      cleanupPendingEntryIds.push(row.id);
    }
  }

  return {
    plaintextCount: plaintextEntryIds.length,
    cleanupPendingCount: cleanupPendingEntryIds.length,
    plaintextEntryIds,
    cleanupPendingEntryIds,
  };
}

/**
 * Removes plaintext `public.tags` rows belonging to `userId` that are no longer referenced
 * by any remaining unencrypted `entry_tags` rows. Never deletes tags still linked to v0 entries.
 */
async function cleanupOrphanedPlaintextTags(
  client: SupabaseClientLike,
  userId: string,
): Promise<void> {
  try {
    const { data: allTags } = await client
      .from('tags')
      .select('id')
      .eq('user_id', userId);
    const tagIds = ((allTags ?? []) as Array<{ id: string }>).map((t) => t.id);
    if (tagIds.length === 0) return;

    const { data: linkedRows } = await client
      .from('entry_tags')
      .select('tag_id')
      .in('tag_id', tagIds);
    const linkedSet = new Set(
      ((linkedRows ?? []) as Array<{ tag_id: string }>).map((r) => r.tag_id),
    );
    const orphanIds = tagIds.filter((id) => !linkedSet.has(id));
    if (orphanIds.length === 0) return;

    await client
      .from('tags')
      .delete()
      .eq('user_id', userId)
      .in('id', orphanIds);
  } catch {
    // Non-fatal post-migration hygiene
  }
}

async function runPostCommitLegacyMediaCleanup(
  client: SupabaseClientLike,
  entryId: string,
  txId: string,
  pendingPaths: readonly string[],
): Promise<MigrateEntryOutcome> {
  if (pendingPaths.length > 0) {
    await safeRemoveStorageObjects(client, pendingPaths);
  }

  const { data: cleanupData, error: cleanupErr } = await client.rpc(
    'complete_entry_media_cleanup',
    {
      p_entry_id: entryId,
      p_tx_id: txId,
    },
  );
  if (cleanupErr) {
    return {
      entryId,
      status: 'cleanup_pending',
      remainingPaths: [...pendingPaths],
      error:
        cleanupErr instanceof Error
          ? cleanupErr.message
          : 'Encrypted entry saved, but legacy media cleanup could not complete.',
    };
  }

  const res = cleanupData as unknown as CleanupRpcResponse;
  if (res.completed) {
    return { entryId, status: 'migrated' };
  }
  return {
    entryId,
    status: 'cleanup_pending',
    remainingPaths: res.remaining_paths ?? [],
  };
}

async function reconcileMigrationCommitOutcome(params: {
  client: SupabaseClientLike;
  userId: string;
  entryId: string;
  txId: string;
  uploadedEncPaths: readonly string[];
  rpcError: unknown;
}): Promise<MigrateEntryOutcome> {
  const { client, userId, entryId, txId, uploadedEncPaths, rpcError } = params;
  const rawErrorMsg =
    rpcError instanceof Error
      ? rpcError.message
      : typeof rpcError === 'object' && rpcError !== null && 'message' in rpcError
        ? String((rpcError as { message: unknown }).message)
        : 'Migration commit response was lost.';

  try {
    const { data: recData, error: recErr } = await client
      .from('diary_entries')
      .select(
        'id, encryption_version, migration_state, migration_tx_id, photo_paths, audio_path, pending_legacy_media',
      )
      .eq('id', entryId)
      .eq('user_id', userId)
      .maybeSingle();

    if (recErr || !recData) {
      return {
        entryId,
        status: 'commit_unconfirmed',
        error: `Migration outcome unknown and database reconciliation failed (${rawErrorMsg}). Uploaded encrypted media preserved safely; retry migration to finish.`,
      };
    }

    const row = recData as unknown as Pick<
      MigrationEntryRow,
      | 'id'
      | 'encryption_version'
      | 'migration_state'
      | 'migration_tx_id'
      | 'photo_paths'
      | 'audio_path'
      | 'pending_legacy_media'
    >;

    const referencedPaths = new Set<string>([
      ...(row.photo_paths ?? []),
      ...(row.audio_path ? [row.audio_path] : []),
    ]);
    const anyUploadedReferenced = uploadedEncPaths.some((p) => referencedPaths.has(p));

    // Case 1: Our transaction actually committed before the response failed.
    if (row.encryption_version >= 1 && row.migration_tx_id === txId) {
      const pending = row.pending_legacy_media ?? [];
      if (row.migration_state === 'db_committed_cleanup_pending' && pending.length > 0) {
        return await runPostCommitLegacyMediaCleanup(client, row.id, txId, pending);
      }
      return { entryId: row.id, status: 'migrated' };
    }

    // Case 2: Another concurrent transaction committed first and none of our uploads are referenced.
    if (row.encryption_version >= 1 && row.migration_tx_id !== txId) {
      if (!anyUploadedReferenced) {
        await safeRemoveStorageObjects(client, uploadedEncPaths);
      }
      if (row.migration_state === 'db_committed_cleanup_pending') {
        return {
          entryId: row.id,
          status: 'cleanup_pending',
          remainingPaths: row.pending_legacy_media ?? [],
        };
      }
      return { entryId: row.id, status: 'already_encrypted' };
    }

    // Case 3: DB conclusively proves migration did NOT commit (still v0 plaintext, null tx, zero references).
    if (
      row.encryption_version === 0 &&
      row.migration_state === 'plaintext' &&
      row.migration_tx_id === null &&
      !anyUploadedReferenced
    ) {
      await safeRemoveStorageObjects(client, uploadedEncPaths);
      return {
        entryId,
        status: 'failed',
        error: rawErrorMsg,
      };
    }

    // Any ambiguous or partially referenced state: preserve uploaded encrypted objects strictly.
    return {
      entryId,
      status: 'commit_unconfirmed',
      error: `Migration database state could not be conclusively rolled back (${rawErrorMsg}). Preserving uploaded encrypted media; retry safely.`,
    };
  } catch {
    return {
      entryId,
      status: 'commit_unconfirmed',
      error: `Migration outcome unknown and reconciliation threw (${rawErrorMsg}). Uploaded encrypted media preserved safely; retry migration to finish.`,
    };
  }
}

export async function migrateSingleLegacyEntry(params: {
  userId: string;
  entryId: string;
  sessionKeys: DmkSessionKeys | null | undefined;
  clientOverride?: SupabaseClientLike;
}): Promise<MigrateEntryOutcome> {
  const { userId, entryId } = params;
  const sessionKeys = assertUnlockedSessionKeys(
    params.sessionKeys,
    userId,
    'encrypt existing diary entries',
  );
  const client = resolveClient(params.clientOverride);

  const { data: entryData, error: entryErr } = await client
    .from('diary_entries')
    .select(
      `
      id, user_id, title, content, spoken_language, input_mode, mood_id,
      entry_date, is_favorite, is_pinned, photo_paths, audio_path,
      audio_duration_seconds, encryption_version, dmk_epoch,
      migration_state, migration_tx_id, pending_legacy_media,
      entry_tags(tag:tags(*))
    `,
    )
    .eq('id', entryId)
    .eq('user_id', userId)
    .maybeSingle();

  if (entryErr) {
    return {
      entryId,
      status: 'failed',
      error: entryErr instanceof Error ? entryErr.message : 'Unable to load diary entry.',
    };
  }
  if (!entryData) {
    return {
      entryId,
      status: 'failed',
      error: 'Diary entry not found or access denied.',
    };
  }

  const row = entryData as unknown as MigrationEntryRow;

  if (row.encryption_version >= 1) {
    if (row.migration_state === 'db_committed_cleanup_pending') {
      if (!row.migration_tx_id) {
        return {
          entryId,
          status: 'failed',
          error: 'Entry is missing migration transaction ID for legacy cleanup recovery.',
        };
      }
      return await runPostCommitLegacyMediaCleanup(
        client,
        row.id,
        row.migration_tx_id,
        row.pending_legacy_media ?? [],
      );
    }
    return { entryId, status: 'already_encrypted' };
  }

  const txId = crypto.randomUUID();
  const uploadedEncPaths: string[] = [];
  let commitState: 'not_started' | 'unknown' | 'committed_self' | 'committed_other' =
    'not_started';

  try {
    // 1. Load legacy voice_recordings MIME hints & unencrypted translations
    const [{ data: voiceRecs, error: voiceErr }, { data: rawTrans, error: transErr }] =
      await Promise.all([
        client
          .from('voice_recordings')
          .select('storage_path, mime_type')
          .eq('entry_id', row.id)
          .eq('user_id', userId),
        client
          .from('entry_translations')
          .select('*')
          .eq('entry_id', row.id)
          .eq('user_id', userId)
          .eq('encryption_version', 0),
      ]);

    if (voiceErr) throw voiceErr;
    if (transErr) throw transErr;

    const voiceMimeByPath = new Map<string, string>();
    for (const rec of (voiceRecs ?? []) as Array<{ storage_path: string; mime_type: string }>) {
      if (rec.storage_path && rec.mime_type) {
        voiceMimeByPath.set(rec.storage_path, rec.mime_type);
      }
    }

    // 2. Download, encrypt, and upload all legacy media BEFORE modifying DB row
    const newPhotoPaths: string[] = [];
    const mediaMetadata: Record<string, EncryptedMediaMetadata> = {};

    for (const legacyPhotoPath of row.photo_paths ?? []) {
      const { data: legacyBlob, error: dlErr } = await client.storage
        .from('diary-media')
        .download(legacyPhotoPath);
      if (dlErr || !legacyBlob) {
        throw new Error(`Unable to download legacy photo for encryption (${legacyPhotoPath}).`);
      }
      const encPath = buildEncryptedMediaPath(userId, row.id, txId);
      const mimeType = inferMediaMimeType(legacyPhotoPath, 'photo', legacyBlob.type);
      const { encryptedBlob } = await encryptMediaBlob({
        sessionKeys,
        userId,
        entryId: row.id,
        storagePath: encPath,
        kind: 'photo',
        blob: legacyBlob,
        resolvedMimeType: mimeType,
      });

      const { error: upErr } = await client.storage
        .from('diary-media')
        .upload(encPath, encryptedBlob, {
          cacheControl: '3600',
          upsert: false,
          contentType: 'application/octet-stream',
        });
      if (upErr) throw upErr;

      uploadedEncPaths.push(encPath);
      newPhotoPaths.push(encPath);
      mediaMetadata[encPath] = { kind: 'photo', mime_type: mimeType };
    }

    let newAudioPath: string | null = null;
    if (row.audio_path) {
      const { data: legacyAudioBlob, error: audioDlErr } = await client.storage
        .from('diary-media')
        .download(row.audio_path);
      if (audioDlErr || !legacyAudioBlob) {
        throw new Error(`Unable to download legacy audio for encryption (${row.audio_path}).`);
      }
      const encAudioPath = buildEncryptedMediaPath(userId, row.id, txId);
      const mimeType = inferMediaMimeType(
        row.audio_path,
        'audio',
        voiceMimeByPath.get(row.audio_path) || legacyAudioBlob.type,
      );
      const { encryptedBlob } = await encryptMediaBlob({
        sessionKeys,
        userId,
        entryId: row.id,
        storagePath: encAudioPath,
        kind: 'audio',
        blob: legacyAudioBlob,
        resolvedMimeType: mimeType,
      });

      const { error: upErr } = await client.storage
        .from('diary-media')
        .upload(encAudioPath, encryptedBlob, {
          cacheControl: '3600',
          upsert: false,
          contentType: 'application/octet-stream',
        });
      if (upErr) throw upErr;

      uploadedEncPaths.push(encAudioPath);
      newAudioPath = encAudioPath;
      mediaMetadata[encAudioPath] = { kind: 'audio', mime_type: mimeType };
    }

    // 3. Encrypt existing translations 1-to-1 while preserving stale indicators
    const plaintextContent = row.content ?? '';
    const legacySha256 = await computeContentHash(plaintextContent);
    const freshIntegrityHmac = await computeTranslationSourceIntegrityHmac(
      sessionKeys.sourceIntegrityHmacKey,
      plaintextContent,
    );

    const encryptedTranslations: Array<{
      id: string;
      target_language_hmac: string;
      ciphertext: string;
      iv: string;
    }> = [];

    for (const tr of (rawTrans ?? []) as unknown as LegacyTranslationRow[]) {
      if (!tr.target_language || !tr.translated_text) {
        throw new DiaryCryptoError(
          'INVALID_FORMAT',
          'Legacy translation row is missing required target_language or text.',
        );
      }
      const isFresh = tr.source_content_hash === legacySha256;
      const sourceContentHash = isFresh
        ? freshIntegrityHmac
        : `stale-v0:${tr.source_content_hash ?? 'unknown'}`;

      const encTr = await encryptEntryTranslationPayload({
        sessionKeys,
        userId,
        entryId: row.id,
        targetLanguage: tr.target_language,
        sourceLanguage: tr.source_language || row.spoken_language || 'en-US',
        sourceContentHash,
        translatedText: tr.translated_text,
        provider: tr.provider || 'groq-translate',
      });

      encryptedTranslations.push({
        id: tr.id,
        target_language_hmac: encTr.targetLanguageHmac,
        ciphertext: encTr.envelope.ciphertext,
        iv: encTr.envelope.iv,
      });
    }

    // 4. Encrypt diary entry payload (preserving tags, mood, pin, favorite, language, audio metadata)
    const tagNames = normalizeTagNames(
      (row.entry_tags ?? [])
        .map((et) => et.tag?.name)
        .filter((name): name is string => typeof name === 'string'),
    );

    const { envelope, dmkEpoch } = await encryptDiaryEntryPayload({
      sessionKeys,
      userId,
      entryId: row.id,
      payload: {
        title: row.title,
        content: plaintextContent,
        spoken_language: row.spoken_language || 'en-US',
        input_mode: row.input_mode || 'text',
        mood_id: row.mood_id,
        is_favorite: Boolean(row.is_favorite),
        is_pinned: Boolean(row.is_pinned),
        tags: tagNames,
        audio_duration_seconds: row.audio_duration_seconds,
        media_metadata: mediaMetadata,
      },
    });

    // 5. Commit atomically via 006_e2ee_schema.sql SECURITY DEFINER RPC
    commitState = 'unknown';
    let rpcResult: MigrateRpcResponse;
    try {
      const { data: rpcData, error: rpcErr } = await client.rpc('migrate_entry_to_e2ee', {
        p_entry_id: row.id,
        p_tx_id: txId,
        p_dmk_epoch: dmkEpoch,
        p_ciphertext: envelope.ciphertext,
        p_iv: envelope.iv,
        p_new_photo_paths: newPhotoPaths,
        p_new_audio_path: newAudioPath,
        p_encrypted_translations: encryptedTranslations,
      });
      if (rpcErr) {
        return await reconcileMigrationCommitOutcome({
          client,
          userId,
          entryId: row.id,
          txId,
          uploadedEncPaths,
          rpcError: rpcErr,
        });
      }
      rpcResult = rpcData as unknown as MigrateRpcResponse;
    } catch (rpcThrown) {
      return await reconcileMigrationCommitOutcome({
        client,
        userId,
        entryId: row.id,
        txId,
        uploadedEncPaths,
        rpcError: rpcThrown,
      });
    }

    if (rpcResult.status === 'already_committed' && !rpcResult.won_by_self) {
      commitState = 'committed_other';
      // Another worker/tab committed first; remove our unreferenced duplicate uploads cleanly
      await safeRemoveStorageObjects(client, uploadedEncPaths);
      if (rpcResult.migration_state === 'db_committed_cleanup_pending') {
        return {
          entryId: row.id,
          status: 'cleanup_pending',
          remainingPaths: rpcResult.pending_legacy_media ?? [],
        };
      }
      return { entryId: row.id, status: 'already_encrypted' };
    }

    commitState = 'committed_self';

    const pendingLegacyMedia = rpcResult.pending_legacy_media ?? [];
    if (
      rpcResult.migration_state === 'db_committed_cleanup_pending' &&
      rpcResult.committed_tx_id &&
      pendingLegacyMedia.length > 0
    ) {
      return await runPostCommitLegacyMediaCleanup(
        client,
        row.id,
        rpcResult.committed_tx_id,
        pendingLegacyMedia,
      );
    }

    return { entryId: row.id, status: 'migrated' };
  } catch (err) {
    // NEVER delete uploadedEncPaths unless failure happened strictly BEFORE invoking the migration RPC
    if (commitState === 'not_started') {
      await safeRemoveStorageObjects(client, uploadedEncPaths);
    }
    return {
      entryId,
      status: commitState === 'not_started' ? 'failed' : 'commit_unconfirmed',
      error: err instanceof Error ? err.message : 'Unable to encrypt diary entry.',
    };
  }
}

export async function migrateAllLegacyEntries(params: {
  userId: string;
  sessionKeys: DmkSessionKeys | null | undefined;
  entryIds?: string[];
  onProgress?: (progress: LegacyBatchMigrationProgress) => void;
  clientOverride?: SupabaseClientLike;
}): Promise<LegacyBatchMigrationResult> {
  const sessionKeys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'encrypt existing diary entries',
  );
  const client = resolveClient(params.clientOverride);

  let targetIds = params.entryIds;
  if (!targetIds) {
    const inspected = await inspectLegacyMigrationStatus(params.userId, client);
    targetIds = [...inspected.cleanupPendingEntryIds, ...inspected.plaintextEntryIds];
  }

  const outcomes: MigrateEntryOutcome[] = [];
  let migrated = 0;
  let alreadyEncrypted = 0;
  let cleanupPending = 0;
  let commitUnconfirmed = 0;
  let failed = 0;

  for (let i = 0; i < targetIds.length; i += 1) {
    const entryId = targetIds[i];
    params.onProgress?.({
      total: targetIds.length,
      processed: i,
      migrated,
      alreadyEncrypted,
      cleanupPending,
      commitUnconfirmed,
      failed,
      currentEntryId: entryId,
    });

    const outcome = await migrateSingleLegacyEntry({
      userId: params.userId,
      entryId,
      sessionKeys,
      clientOverride: client,
    });
    outcomes.push(outcome);

    if (outcome.status === 'migrated') migrated += 1;
    else if (outcome.status === 'already_encrypted') alreadyEncrypted += 1;
    else if (outcome.status === 'cleanup_pending') cleanupPending += 1;
    else if (outcome.status === 'commit_unconfirmed') commitUnconfirmed += 1;
    else failed += 1;
  }

  if (migrated > 0 || cleanupPending > 0 || alreadyEncrypted > 0) {
    await cleanupOrphanedPlaintextTags(client, params.userId);
  }

  params.onProgress?.({
    total: targetIds.length,
    processed: targetIds.length,
    migrated,
    alreadyEncrypted,
    cleanupPending,
    commitUnconfirmed,
    failed,
    currentEntryId: null,
  });

  return {
    total: targetIds.length,
    migrated,
    alreadyEncrypted,
    cleanupPending,
    commitUnconfirmed,
    failed,
    outcomes,
  };
}
