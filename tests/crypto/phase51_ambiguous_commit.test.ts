import { describe, expect, it } from 'vitest';
import {
  createDmkSessionKeys,
  generateDiaryMasterKey,
  utf8ToBytes,
} from '../../src/crypto/index.ts';
import {
  migrateAllLegacyEntries,
  migrateSingleLegacyEntry,
} from '../../src/lib/diaryMigrationService.ts';
import {
  downloadAndDecryptDiaryMedia,
  fetchDiaryEntryById,
  saveDiaryEntry,
} from '../../src/lib/diaryService.ts';

type RowRecord = Record<string, unknown>;

interface FaultyMockOptions {
  failMigrateRpcMode?: 'none' | 'commit_then_throw' | 'commit_then_error' | 'rollback_then_throw';
  failNextReconcileSelect?: boolean;
  failNextWriteAfterCommit?: 'insert' | 'update' | 'none';
  failNextWriteAfterRollback?: 'insert' | 'update' | 'none';
  failNextRemoveContains?: string | null;
}

class Phase51MockSupabase {
  diary_entries: RowRecord[] = [];
  tags: RowRecord[] = [];
  entry_tags: RowRecord[] = [];
  entry_translations: RowRecord[] = [];
  voice_recordings: RowRecord[] = [];
  user_encryption_keys: RowRecord[] = [];
  user_encryption_key_history: RowRecord[] = [];
  storageObjects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  removedPathsLog: string[] = [];

  seedE2eeUser(userId: string, dmkEpoch = 1) {
    if (!this.user_encryption_keys.some((k) => k.user_id === userId)) {
      this.user_encryption_keys.push({
        user_id: userId,
        history_seq: 1,
        dmk_epoch: dmkEpoch,
      });
      this.user_encryption_key_history.push({
        user_id: userId,
        history_seq: 1,
        dmk_epoch: dmkEpoch,
      });
    }
  }

  faults: FaultyMockOptions = {
    failMigrateRpcMode: 'none',
    failNextReconcileSelect: false,
    failNextWriteAfterCommit: 'none',
    failNextWriteAfterRollback: 'none',
    failNextRemoveContains: null,
  };

  private clone<T>(v: T): T {
    return structuredClone(v);
  }

  hydrateEntry(row: RowRecord): RowRecord {
    const out = this.clone(row);
    out.mood = null;
    out.entry_tags = this.entry_tags
      .filter((et) => et.entry_id === row.id)
      .map((et) => ({
        tag: this.clone(this.tags.find((t) => t.id === et.tag_id) ?? null),
      }));
    return out;
  }

  asClient() {
    return createPhase51Client(this);
  }
}

function createPhase51Client(db: Phase51MockSupabase) {
  const clone = <T>(v: T): T => structuredClone(v);
  const nowIso = () => new Date().toISOString();

    const storage = {
      from(bucket: string) {
        if (bucket !== 'diary-media') throw new Error(`Unexpected bucket ${bucket}`);
        return {
          async upload(path: string, blob: Blob, opts?: { contentType?: string }) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            db.storageObjects.set(path, {
              bytes,
              contentType: opts?.contentType ?? (blob.type || 'application/octet-stream'),
            });
            return { error: null };
          },
          async download(path: string) {
            const item = db.storageObjects.get(path);
            if (!item) return { data: null, error: new Error(`Not found: ${path}`) };
            const copy = new Uint8Array(item.bytes.byteLength);
            copy.set(item.bytes);
            return { data: new Blob([copy.buffer], { type: item.contentType }), error: null };
          },
          async remove(paths: string[]) {
            for (const p of paths) {
              if (db.faults.failNextRemoveContains && p.includes(db.faults.failNextRemoveContains)) {
                db.faults.failNextRemoveContains = null;
                return { error: new Error(`Simulated remove failure on ${p}`) };
              }
            }
            for (const p of paths) {
              db.removedPathsLog.push(p);
              db.storageObjects.delete(p);
            }
            return { error: null };
          },
          async createSignedUrl(path: string) {
            return { data: { signedUrl: `https://signed.local/${path}` }, error: null };
          },
        };
      },
    };

    const tables: Record<string, RowRecord[]> = {
      diary_entries: db.diary_entries,
      tags: db.tags,
      entry_tags: db.entry_tags,
      entry_translations: db.entry_translations,
      voice_recordings: db.voice_recordings,
      user_encryption_keys: db.user_encryption_keys,
      user_encryption_key_history: db.user_encryption_key_history,
      moods: [],
    };

    const from = (tableName: string) => {
      const filters: Array<(r: RowRecord) => boolean> = [];
      let mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
      let payload: unknown = null;
      let selectCols = '*';
      let wantSingle: 'none' | 'maybe' | 'single' = 'none';

      const execute = async (): Promise<{ data: unknown; error: Error | null }> => {
        const table = tables[tableName];
        if (!table) throw new Error(`Unknown table ${tableName}`);

        if (mode === 'insert') {
          const items = (Array.isArray(payload) ? payload : [payload]) as RowRecord[];
          if (tableName === 'diary_entries' && db.faults.failNextWriteAfterRollback === 'insert') {
            db.faults.failNextWriteAfterRollback = 'none';
            throw new Error('Network connection reset before DB insert executed');
          }
          for (const raw of items) {
            table.push({
              id: raw.id ?? crypto.randomUUID(),
              created_at: raw.created_at ?? nowIso(),
              updated_at: raw.updated_at ?? nowIso(),
              ...(tableName === 'diary_entries'
                ? {
                    encryption_version: 0,
                    dmk_epoch: null,
                    migration_state: 'plaintext',
                    migration_tx_id: null,
                    pending_legacy_media: [],
                  }
                : {}),
              ...clone(raw),
            });
          }
          if (tableName === 'diary_entries' && db.faults.failNextWriteAfterCommit === 'insert') {
            db.faults.failNextWriteAfterCommit = 'none';
            throw new Error('HTTP gateway timeout after DB insert committed');
          }
          return { data: null, error: null };
        }

        if (mode === 'update') {
          if (tableName === 'diary_entries' && db.faults.failNextWriteAfterRollback === 'update') {
            db.faults.failNextWriteAfterRollback = 'none';
            return { data: null, error: new Error('DB update rejected and rolled back') };
          }
          const matched = table.filter((r) => filters.every((fn) => fn(r)));
          const patch = clone(payload as RowRecord);
          for (const row of matched) {
            Object.assign(row, patch, { updated_at: nowIso() });
          }
          if (tableName === 'diary_entries' && db.faults.failNextWriteAfterCommit === 'update') {
            db.faults.failNextWriteAfterCommit = 'none';
            throw new Error('HTTP connection dropped after DB update committed');
          }
          return { data: null, error: null };
        }

        if (mode === 'delete') {
          const remaining = table.filter((r) => !filters.every((fn) => fn(r)));
          table.length = 0;
          table.push(...remaining);
          return { data: null, error: null };
        }

        // select (reconciliation queries select migration_tx_id WITHOUT title, or iv)
        if (
          tableName === 'diary_entries' &&
          db.faults.failNextReconcileSelect &&
          ((selectCols.includes('migration_tx_id') && !selectCols.includes('title')) ||
            selectCols === 'id, iv, photo_paths, audio_path')
        ) {
          db.faults.failNextReconcileSelect = false;
          if (selectCols === 'id, iv, photo_paths, audio_path') {
            throw new Error('Reconciliation query timed out');
          }
          return { data: null, error: new Error('Reconciliation query failed due to offline network') };
        }

        const matched = table
          .filter((r) => filters.every((fn) => fn(r)))
          .map((r) => (tableName === 'diary_entries' ? db.hydrateEntry(r) : clone(r)));

        if (wantSingle === 'maybe') return { data: matched[0] ?? null, error: null };
        if (wantSingle === 'single') {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: new Error('Row not found') };
        }
        return { data: matched, error: null };
      };

      const builder = {
        select(cols = '*') {
          selectCols = cols;
          mode = 'select';
          return builder;
        },
        insert(data: unknown) {
          mode = 'insert';
          payload = data;
          return builder;
        },
        update(data: unknown) {
          mode = 'update';
          payload = data;
          return builder;
        },
        delete() {
          mode = 'delete';
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        or(expr: string) {
          const parts = expr.split(',').map((p) => {
            const [col, op, val] = p.split('.');
            return { col, op, val };
          });
          filters.push((r) => parts.some((p) => p.op === 'eq' && String(r[p.col]) === p.val));
          return builder;
        },
        order() {
          return builder;
        },
        maybeSingle() {
          wantSingle = 'maybe';
          return execute();
        },
        single() {
          wantSingle = 'single';
          return execute();
        },
        then<TResult1 = { data: unknown; error: Error | null }, TResult2 = never>(
          onfulfilled?:
            | ((value: { data: unknown; error: Error | null }) => TResult1 | PromiseLike<TResult1>)
            | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return execute().then(onfulfilled, onrejected);
        },
      };

      return builder;
    };

    const rpc = async (fnName: string, args: Record<string, unknown>) => {
      if (fnName === 'migrate_entry_to_e2ee') {
        const faultMode = db.faults.failMigrateRpcMode ?? 'none';
        if (faultMode === 'rollback_then_throw') {
          db.faults.failMigrateRpcMode = 'none';
          throw new Error('503 Service Unavailable before RPC transaction committed');
        }

        const entryId = args.p_entry_id as string;
        const txId = args.p_tx_id as string;
        const dmkEpoch = args.p_dmk_epoch as number;
        const ciphertext = args.p_ciphertext as string;
        const iv = args.p_iv as string;
        const newPhotos = (args.p_new_photo_paths as string[]) ?? [];
        const newAudio = (args.p_new_audio_path as string | null) ?? null;

        const entry = db.diary_entries.find((e) => e.id === entryId);
        if (!entry) return { data: null, error: new Error('Entry not found') };

        if ((entry.encryption_version as number) >= 1) {
          return {
            data: {
              status: 'already_committed',
              won_by_self: entry.migration_tx_id === txId,
              committed_tx_id: entry.migration_tx_id,
              migration_state: entry.migration_state,
              pending_legacy_media: entry.pending_legacy_media ?? [],
            },
            error: null,
          };
        }

        const legacyMedia = Array.from(
          new Set([
            ...((entry.photo_paths as string[]) ?? []),
            ...(entry.audio_path ? [entry.audio_path as string] : []),
          ]),
        );
        const nextState =
          legacyMedia.length === 0 ? 'encrypted' : 'db_committed_cleanup_pending';

        Object.assign(entry, {
          encryption_version: 1,
          dmk_epoch: dmkEpoch,
          migration_state: nextState,
          migration_tx_id: txId,
          ciphertext,
          iv,
          photo_paths: newPhotos,
          audio_path: newAudio,
          pending_legacy_media: legacyMedia,
          title: null,
          content: null,
          mood_id: null,
          spoken_language: null,
          input_mode: null,
          audio_duration_seconds: null,
          is_favorite: false,
          is_pinned: false,
        });
        db.entry_tags = db.entry_tags.filter((et) => et.entry_id !== entryId);
        db.voice_recordings = db.voice_recordings.filter((vr) => vr.entry_id !== entryId);

        if (faultMode === 'commit_then_throw') {
          db.faults.failMigrateRpcMode = 'none';
          throw new Error('Failed to fetch: HTTP response dropped after commit');
        }
        if (faultMode === 'commit_then_error') {
          db.faults.failMigrateRpcMode = 'none';
          return { data: null, error: new Error('504 Gateway Timeout after commit') };
        }

        return {
          data: {
            status: 'committed',
            won_by_self: true,
            committed_tx_id: txId,
            migration_state: nextState,
            pending_legacy_media: legacyMedia,
          },
          error: null,
        };
      }

      if (fnName === 'complete_entry_media_cleanup') {
        const entryId = args.p_entry_id as string;
        const txId = args.p_tx_id as string;
        const entry = db.diary_entries.find((e) => e.id === entryId);
        if (!entry) return { data: null, error: new Error('Entry not found') };
        if (entry.migration_tx_id !== txId) {
          return { data: null, error: new Error('Tx mismatch') };
        }
        const remaining = ((entry.pending_legacy_media as string[]) ?? []).filter((p) =>
          db.storageObjects.has(p),
        );
        const nextState =
          remaining.length === 0 ? 'encrypted' : 'db_committed_cleanup_pending';
        entry.pending_legacy_media = remaining;
        entry.migration_state = nextState;
        return {
          data: {
            completed: remaining.length === 0,
            migration_state: nextState,
            remaining_paths: remaining,
          },
          error: null,
        };
      }

      throw new Error(`Unknown mock RPC ${fnName}`);
    };

    return {
      from,
      storage,
      rpc,
    } as unknown as Parameters<typeof saveDiaryEntry>[1];
}

describe('Phase 5.1 — HIGH-2 Ambiguous Commit Reconciliation & Media Preservation', () => {
  const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  async function seedLegacyEntryWithMedia(
    db: Phase51MockSupabase,
    client: Parameters<typeof saveDiaryEntry>[1],
  ) {
    const photoBytes = utf8ToBytes('LEGACY-PHOTO-BYTES-123');
    const audioBytes = utf8ToBytes('LEGACY-AUDIO-BYTES-456');
    const legacy = await saveDiaryEntry(
      {
        userId,
        title: 'Legacy Entry',
        content: 'Precious legacy memory with attachments.',
        spokenLanguage: 'en-US',
        inputMode: 'voice',
        newPhotoFiles: [new File([photoBytes], 'mem.png', { type: 'image/png' })],
        audioBlob: new Blob([audioBytes], { type: 'audio/webm' }),
        audioDurationSeconds: 15,
        e2ee: { e2eeEnabled: false, sessionKeys: null },
      },
      client,
    );
    return { legacy, photoBytes, audioBytes };
  }

  it('1. migrates cleanly when RPC commits and response succeeds', async () => {
    const db = new Phase51MockSupabase();
    const client = db.asClient();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userId, 1);
    const { legacy, photoBytes, audioBytes } = await seedLegacyEntryWithMedia(db, client);

    const outcome = await migrateSingleLegacyEntry({
      userId,
      entryId: legacy.id,
      sessionKeys: keys,
      clientOverride: client,
    });

    expect(outcome.status).toBe('migrated');
    expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(false);
    expect(db.storageObjects.has(legacy.audio_path!)).toBe(false);

    const hydrated = await fetchDiaryEntryById(
      legacy.id,
      userId,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    expect(hydrated?.encryption_version).toBe(1);
    const decPhoto = await downloadAndDecryptDiaryMedia({
      entry: hydrated!,
      path: hydrated!.photo_paths[0],
      kind: 'photo',
      userId,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    const decAudio = await downloadAndDecryptDiaryMedia({
      entry: hydrated!,
      path: hydrated!.audio_path!,
      kind: 'audio',
      userId,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    expect(new Uint8Array(await decPhoto.arrayBuffer())).toEqual(photoBytes);
    expect(new Uint8Array(await decAudio.arrayBuffer())).toEqual(audioBytes);
  });

  it('2. reconciles cleanly when RPC commits silently and HTTP response drops/errors, never deleting committed encrypted media', async () => {
    for (const mode of ['commit_then_throw', 'commit_then_error'] as const) {
      const db = new Phase51MockSupabase();
      const client = db.asClient();
      const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userId, 1);
      const { legacy, photoBytes, audioBytes } = await seedLegacyEntryWithMedia(db, client);

      db.faults.failMigrateRpcMode = mode;

      const outcome = await migrateSingleLegacyEntry({
        userId,
        entryId: legacy.id,
        sessionKeys: keys,
        clientOverride: client,
      });

      expect(outcome.status).toBe('migrated');

      // Committed encrypted .bin paths MUST NEVER have been passed to storage.remove
      const row = db.diary_entries[0];
      const committedEncPhoto = (row.photo_paths as string[])[0];
      const committedEncAudio = row.audio_path as string;
      expect(db.removedPathsLog).not.toContain(committedEncPhoto);
      expect(db.removedPathsLog).not.toContain(committedEncAudio);
      expect(db.storageObjects.has(committedEncPhoto)).toBe(true);
      expect(db.storageObjects.has(committedEncAudio)).toBe(true);

      // Legacy media was cleaned only after reconciliation confirmed DB commit
      expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(false);
      expect(db.storageObjects.has(legacy.audio_path!)).toBe(false);

      const hydrated = await fetchDiaryEntryById(
        legacy.id,
        userId,
        { e2eeEnabled: true, sessionKeys: keys },
        client,
      );
      const decPhoto = await downloadAndDecryptDiaryMedia({
        entry: hydrated!,
        path: committedEncPhoto,
        kind: 'photo',
        userId,
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
        clientOverride: client,
      });
      const decAudio = await downloadAndDecryptDiaryMedia({
        entry: hydrated!,
        path: committedEncAudio,
        kind: 'audio',
        userId,
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
        clientOverride: client,
      });
      expect(new Uint8Array(await decPhoto.arrayBuffer())).toEqual(photoBytes);
      expect(new Uint8Array(await decAudio.arrayBuffer())).toEqual(audioBytes);
    }
  });

  it('3. cleans up only unreferenced encrypted uploads when DB conclusively proves RPC did NOT commit', async () => {
    const db = new Phase51MockSupabase();
    const client = db.asClient();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userId, 1);
    const { legacy } = await seedLegacyEntryWithMedia(db, client);

    db.faults.failMigrateRpcMode = 'rollback_then_throw';

    const outcome = await migrateSingleLegacyEntry({
      userId,
      entryId: legacy.id,
      sessionKeys: keys,
      clientOverride: client,
    });

    expect(outcome.status).toBe('failed');
    // Unreferenced .bin uploads were cleaned after DB proof; original legacy media remains intact
    expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(true);
    expect(db.storageObjects.has(legacy.audio_path!)).toBe(true);
    expect(db.storageObjects.size).toBe(2);
    expect(db.diary_entries[0].encryption_version).toBe(0);

    // Retry cleanly succeeds
    const retry = await migrateSingleLegacyEntry({
      userId,
      entryId: legacy.id,
      sessionKeys: keys,
      clientOverride: client,
    });
    expect(retry.status).toBe('migrated');
    expect(db.storageObjects.size).toBe(2);
  });

  it('4. preserves uploaded encrypted objects AND legacy media when RPC outcome is unknown and reconciliation also fails, then completes idempotently on retry', async () => {
    const db = new Phase51MockSupabase();
    const client = db.asClient();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userId, 1);
    const { legacy, photoBytes } = await seedLegacyEntryWithMedia(db, client);

    // RPC commits silently, response drops, AND reconciliation select ALSO fails
    db.faults.failMigrateRpcMode = 'commit_then_throw';
    db.faults.failNextReconcileSelect = true;

    const batchOutcome = await migrateAllLegacyEntries({
      userId,
      sessionKeys: keys,
      clientOverride: client,
    });

    expect(batchOutcome.commitUnconfirmed).toBe(1);
    expect(batchOutcome.failed).toBe(0);
    expect(batchOutcome.outcomes[0].status).toBe('commit_unconfirmed');

    // CRITICAL: Neither committed encrypted objects NOR legacy objects were deleted
    const rowAfterAmbiguous = db.diary_entries[0];
    const encPhotoPath = (rowAfterAmbiguous.photo_paths as string[])[0];
    const encAudioPath = rowAfterAmbiguous.audio_path as string;
    expect(db.removedPathsLog).toHaveLength(0);
    expect(db.storageObjects.has(encPhotoPath)).toBe(true);
    expect(db.storageObjects.has(encAudioPath)).toBe(true);
    expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(true);
    expect(db.storageObjects.has(legacy.audio_path!)).toBe(true);
    expect(rowAfterAmbiguous.migration_state).toBe('db_committed_cleanup_pending');

    // Idempotent retry finishes cleanup cleanly without re-encrypting or deleting encrypted media
    const retryBatch = await migrateAllLegacyEntries({
      userId,
      sessionKeys: keys,
      clientOverride: client,
    });
    expect(retryBatch.migrated).toBe(1);
    expect(retryBatch.commitUnconfirmed).toBe(0);
    expect(db.storageObjects.has(encPhotoPath)).toBe(true);
    expect(db.storageObjects.has(encAudioPath)).toBe(true);
    expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(false);
    expect(db.storageObjects.has(legacy.audio_path!)).toBe(false);

    const hydrated = await fetchDiaryEntryById(
      legacy.id,
      userId,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    const decPhoto = await downloadAndDecryptDiaryMedia({
      entry: hydrated!,
      path: encPhotoPath,
      kind: 'photo',
      userId,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    expect(new Uint8Array(await decPhoto.arrayBuffer())).toEqual(photoBytes);
  });

  it('5. keeps legacy media cleanup recoverable if RPC committed silently and post-commit cleanup fails midway', async () => {
    const db = new Phase51MockSupabase();
    const client = db.asClient();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userId, 1);
    const { legacy } = await seedLegacyEntryWithMedia(db, client);

    db.faults.failMigrateRpcMode = 'commit_then_throw';
    db.faults.failNextRemoveContains = legacy.photo_paths[0];

    const first = await migrateSingleLegacyEntry({
      userId,
      entryId: legacy.id,
      sessionKeys: keys,
      clientOverride: client,
    });
    expect(first.status).toBe('cleanup_pending');
    expect(db.diary_entries[0].migration_state).toBe('db_committed_cleanup_pending');
    expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(true);

    // Retry finishes cleanup cleanly
    const second = await migrateSingleLegacyEntry({
      userId,
      entryId: legacy.id,
      sessionKeys: keys,
      clientOverride: client,
    });
    expect(second.status).toBe('migrated');
    expect(db.diary_entries[0].migration_state).toBe('encrypted');
    expect(db.storageObjects.has(legacy.photo_paths[0])).toBe(false);
  });

  it('6. saveDiaryEntry reconciles ambiguous DB commits safely (never deleting committed encrypted media)', async () => {
    const db = new Phase51MockSupabase();
    db.seedE2eeUser(userId);
    const client = db.asClient();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userId, 1);

    const photoBytes1 = utf8ToBytes('E2EE-SAVE-PHOTO-1');
    const photoBytes2 = utf8ToBytes('E2EE-SAVE-PHOTO-2');

    // (a) Insert commits silently, HTTP response drops -> reconciles and returns saved entry with media intact
    db.faults.failNextWriteAfterCommit = 'insert';
    const created = await saveDiaryEntry(
      {
        userId,
        title: 'Ambiguous Save Create',
        content: 'Created silently despite network timeout.',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        newPhotoFiles: [new File([photoBytes1], 'p1.png', { type: 'image/png' })],
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
      },
      client,
    );
    expect(created.photo_paths).toHaveLength(1);
    expect(db.storageObjects.has(created.photo_paths[0])).toBe(true);
    expect(db.removedPathsLog).not.toContain(created.photo_paths[0]);

    const dec1 = await downloadAndDecryptDiaryMedia({
      entry: created,
      path: created.photo_paths[0],
      kind: 'photo',
      userId,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    expect(new Uint8Array(await dec1.arrayBuffer())).toEqual(photoBytes1);

    // (b) Update commits silently, HTTP response drops -> preserves newly uploaded photo & updates cleanly
    db.faults.failNextWriteAfterCommit = 'update';
    const updated = await saveDiaryEntry(
      {
        userId,
        entryId: created.id,
        title: 'Ambiguous Save Edit',
        content: 'Updated silently despite network timeout.',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        existingPhotoPaths: created.photo_paths,
        newPhotoFiles: [new File([photoBytes2], 'p2.png', { type: 'image/png' })],
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
      },
      client,
    );
    expect(updated.photo_paths).toHaveLength(2);
    expect(db.storageObjects.has(updated.photo_paths[1])).toBe(true);
    expect(db.removedPathsLog).not.toContain(updated.photo_paths[1]);

    // (c) Update rolls back cleanly before DB write -> newly uploaded photo is deleted ONLY after proof
    const photoCountBeforeRollback = db.storageObjects.size;
    db.faults.failNextWriteAfterRollback = 'update';
    await expect(
      saveDiaryEntry(
        {
          userId,
          entryId: created.id,
          content: 'Rolled back update',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          existingPhotoPaths: updated.photo_paths,
          newPhotoFiles: [new File([utf8ToBytes('SHOULD-ROLLBACK')], 'p3.png', { type: 'image/png' })],
          e2ee: { e2eeEnabled: true, sessionKeys: keys },
        },
        client,
      ),
    ).rejects.toThrow('DB update rejected');
    expect(db.storageObjects.size).toBe(photoCountBeforeRollback);

    // (d) Update outcome unknown AND reconciliation fails -> preserves newly uploaded photo!
    const logsBeforeUnknown = db.removedPathsLog.length;
    db.faults.failNextWriteAfterCommit = 'update';
    db.faults.failNextReconcileSelect = true;
    await expect(
      saveDiaryEntry(
        {
          userId,
          entryId: created.id,
          content: 'Unknown save + failed reconciliation',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          existingPhotoPaths: updated.photo_paths,
          newPhotoFiles: [new File([utf8ToBytes('PRESERVE-WHEN-UNKNOWN')], 'p4.png', { type: 'image/png' })],
          e2ee: { e2eeEnabled: true, sessionKeys: keys },
        },
        client,
      ),
    ).rejects.toThrow(/preserved safely/);
    expect(db.storageObjects.size).toBe(photoCountBeforeRollback + 1);
    expect(db.removedPathsLog.length).toBe(logsBeforeUnknown);
  });
});
