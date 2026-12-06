import { describe, expect, it } from 'vitest';
import {
  bytesToUtf8,
  computeTranslationSourceIntegrityHmac,
  createDmkSessionKeys,
  DiaryCryptoError,
  generateDiaryMasterKey,
  utf8ToBytes,
} from '../../src/crypto/index.ts';
import {
  buildEncryptedMediaPath,
  decryptDiaryEntryPayload,
  decryptEntryTranslationRow,
  decryptMediaBytes,
  encryptDiaryEntryPayload,
  encryptMediaBytes,
  type RawEncryptedTranslationRow,
} from '../../src/lib/diaryCrypto.ts';
import {
  inspectLegacyMigrationStatus,
  migrateAllLegacyEntries,
  migrateSingleLegacyEntry,
} from '../../src/lib/diaryMigrationService.ts';
import {
  deleteDiaryEntry,
  downloadAndDecryptDiaryMedia,
  fetchDiaryEntries,
  fetchDiaryEntryById,
  fetchEntryTranslations,
  publishThought,
  resolveDiaryEntryMedia,
  saveDiaryEntry,
  toggleDiaryFavorite,
  toggleDiaryPinned,
  upsertEntryTranslation,
} from '../../src/lib/diaryService.ts';
import { computeContentHash } from '../../src/lib/hash.ts';
import type { Mood } from '../../src/types/database.ts';

type RowRecord = Record<string, unknown>;

/**
 * Stateful in-memory Supabase client harness supporting table queries, joins (`mood`, `entry_tags`),
 * `storage.from('diary-media')` upload/download/remove with injectable failures, and 006-parity RPCs
 * (`migrate_entry_to_e2ee`, `complete_entry_media_cleanup`).
 */
class MockSupabaseHarness {
  moods: Mood[] = [
    {
      id: '11111111-1111-4111-8111-111111111101',
      slug: 'peaceful',
      label: 'Peaceful',
      color_hex: '#DCE8E1',
      accent_hex: '#5D8570',
      description: 'Quiet breath',
      sort_order: 2,
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      slug: 'grateful',
      label: 'Grateful',
      color_hex: '#E9DDD0',
      accent_hex: '#8E6D53',
      description: 'Holding onto something tender',
      sort_order: 3,
    },
  ];
  diary_entries: RowRecord[] = [];
  tags: RowRecord[] = [];
  entry_tags: RowRecord[] = [];
  entry_translations: RowRecord[] = [];
  voice_recordings: RowRecord[] = [];
  public_thoughts: RowRecord[] = [];
  user_encryption_keys: RowRecord[] = [];
  user_encryption_key_history: RowRecord[] = [];
  storageObjects = new Map<string, { bytes: Uint8Array; contentType: string }>();

  seedE2eeUser(userId: string, dmkEpoch = 1) {
    if (!this.user_encryption_keys.some((k) => k.user_id === userId)) {
      this.user_encryption_keys.push({
        user_id: userId,
        history_seq: 1,
        dmk_epoch: dmkEpoch,
        pk_sign: 'pk',
        password_slot_version: 1,
        kdf_alg: 'argon2id',
        kdf_params: {},
        pw_salt: 'salt',
        wrapped_dmk_pw: {},
        recovery_slot_version: 1,
        recovery_kdf_alg: 'hkdf-sha256-v1',
        rk_salt: 'rksalt',
        wrapped_dmk_rk: {},
      });
      this.user_encryption_key_history.push({
        user_id: userId,
        history_seq: 1,
        dmk_epoch: dmkEpoch,
      });
    }
  }

  failNextUploadPathContains: string | null = null;
  failNextInsertTable: string | null = null;
  failNextUpdateTable: string | null = null;
  failNextDownloadPathContains: string | null = null;
  failNextRemovePathContains: string | null = null;

  private cloneRow<T>(row: T): T {
    return structuredClone(row);
  }

  hydrateEntryRow(row: RowRecord): RowRecord {
    const hydrated = this.cloneRow(row);
    hydrated.mood = this.moods.find((m) => m.id === row.mood_id) ?? null;
    hydrated.entry_tags = this.entry_tags
      .filter((et) => et.entry_id === row.id)
      .map((et) => ({
        tag: this.cloneRow(this.tags.find((t) => t.id === et.tag_id) ?? null),
      }));
    return hydrated;
  }

  asClient() {
    return createHarnessClient(this);
  }
}

function createHarnessClient(harness: MockSupabaseHarness) {
  const nowIso = () => new Date().toISOString();
  const cloneRow = <T>(row: T): T => structuredClone(row);

    const storage = {
      from(bucket: string) {
        if (bucket !== 'diary-media') {
          throw new Error(`Unexpected bucket ${bucket}`);
        }
        return {
          async upload(
            path: string,
            file: Blob,
            opts?: { contentType?: string },
          ): Promise<{ error: Error | null }> {
            if (
              harness.failNextUploadPathContains &&
              path.includes(harness.failNextUploadPathContains)
            ) {
              harness.failNextUploadPathContains = null;
              return { error: new Error('Simulated upload failure') };
            }
            const bytes = new Uint8Array(await file.arrayBuffer());
            harness.storageObjects.set(path, {
              bytes,
              contentType: opts?.contentType ?? (file.type || 'application/octet-stream'),
            });
            return { error: null };
          },

          async download(path: string): Promise<{ data: Blob | null; error: Error | null }> {
            if (
              harness.failNextDownloadPathContains &&
              path.includes(harness.failNextDownloadPathContains)
            ) {
              harness.failNextDownloadPathContains = null;
              return { data: null, error: new Error('Simulated storage download failure') };
            }
            const stored = harness.storageObjects.get(path);
            if (!stored) {
              return { data: null, error: new Error(`Object not found: ${path}`) };
            }
            const copy = new Uint8Array(stored.bytes.byteLength);
            copy.set(stored.bytes);
            return {
              data: new Blob([copy.buffer], { type: stored.contentType }),
              error: null,
            };
          },

          async remove(paths: string[]): Promise<{ error: Error | null }> {
            for (const p of paths) {
              if (
                harness.failNextRemovePathContains &&
                p.includes(harness.failNextRemovePathContains)
              ) {
                harness.failNextRemovePathContains = null;
                return { error: new Error(`Simulated remove failure on ${p}`) };
              }
            }
            for (const p of paths) {
              harness.storageObjects.delete(p);
            }
            return { error: null };
          },

          async createSignedUrl(
            path: string,
          ): Promise<{ data: { signedUrl: string }; error: Error | null }> {
            return {
              data: { signedUrl: `https://signed.example.local/${encodeURIComponent(path)}` },
              error: null,
            };
          },
        };
      },
    };

    const getTable = (name: string): RowRecord[] => {
      switch (name) {
        case 'moods':
          return harness.moods as unknown as RowRecord[];
        case 'diary_entries':
          return harness.diary_entries;
        case 'tags':
          return harness.tags;
        case 'entry_tags':
          return harness.entry_tags;
        case 'entry_translations':
          return harness.entry_translations;
        case 'voice_recordings':
          return harness.voice_recordings;
        case 'public_thoughts':
          return harness.public_thoughts;
        case 'user_encryption_keys':
          return harness.user_encryption_keys;
        case 'user_encryption_key_history':
          return harness.user_encryption_key_history;
        default:
          throw new Error(`Unsupported mock table ${name}`);
      }
    };

    const makeQuery = (tableName: string) => {
      let filters: Array<(r: RowRecord) => boolean> = [];
      let orderCols: Array<{ col: string; asc: boolean }> = [];
      let mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
      let payloadData: unknown = null;
      let upsertOnConflict = '';
      let returnRows = false;
      let wantSingle: 'none' | 'maybe' | 'single' = 'none';

      const applyFilters = (rows: RowRecord[]) =>
        rows.filter((r) => filters.every((fn) => fn(r)));

      const applySort = (rows: RowRecord[]) => {
        if (orderCols.length === 0) return rows;
        return [...rows].sort((a, b) => {
          for (const { col, asc } of orderCols) {
            const va = a[col];
            const vb = b[col];
            if (va === vb) continue;
            if (va === undefined || va === null) return asc ? 1 : -1;
            if (vb === undefined || vb === null) return asc ? -1 : 1;
            const cmp = va < vb ? -1 : 1;
            return asc ? cmp : -cmp;
          }
          return 0;
        });
      };

      const execute = async (): Promise<{ data: unknown; error: Error | null }> => {
        const table = getTable(tableName);

        if (mode === 'insert') {
          if (harness.failNextInsertTable === tableName) {
            harness.failNextInsertTable = null;
            return { data: null, error: new Error(`Simulated insert failure on ${tableName}`) };
          }
          const items = (Array.isArray(payloadData) ? payloadData : [payloadData]) as RowRecord[];
          const inserted: RowRecord[] = [];
          for (const raw of items) {
            const next: RowRecord = {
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
              ...(tableName === 'entry_translations'
                ? {
                    encryption_version: 0,
                    dmk_epoch: null,
                    target_language_hmac: null,
                  }
                : {}),
              ...cloneRow(raw),
            };
            table.push(next);
            inserted.push(cloneRow(next));
          }
          if (!returnRows) return { data: null, error: null };
          if (wantSingle === 'single') return { data: inserted[0] ?? null, error: null };
          return { data: inserted, error: null };
        }

        if (mode === 'upsert') {
          const items = (Array.isArray(payloadData) ? payloadData : [payloadData]) as RowRecord[];
          const conflictCols = upsertOnConflict.split(',').map((s) => s.trim()).filter(Boolean);
          const out: RowRecord[] = [];
          for (const raw of items) {
            const matchIdx = table.findIndex((existing) =>
              conflictCols.every((col) => existing[col] === raw[col]),
            );
            if (matchIdx >= 0) {
              const updated = {
                ...table[matchIdx],
                ...cloneRow(raw),
                updated_at: nowIso(),
              };
              table[matchIdx] = updated;
              out.push(cloneRow(updated));
            } else {
              const inserted: RowRecord = {
                id: raw.id ?? crypto.randomUUID(),
                created_at: nowIso(),
                updated_at: nowIso(),
                encryption_version: 0,
                dmk_epoch: null,
                target_language_hmac: null,
                ...cloneRow(raw),
              };
              table.push(inserted);
              out.push(cloneRow(inserted));
            }
          }
          if (!returnRows) return { data: null, error: null };
          if (wantSingle === 'single') return { data: out[0] ?? null, error: null };
          return { data: out, error: null };
        }

        if (mode === 'update') {
          if (harness.failNextUpdateTable === tableName) {
            harness.failNextUpdateTable = null;
            return { data: null, error: new Error(`Simulated update failure on ${tableName}`) };
          }
          const matching = applyFilters(table);
          const patch = cloneRow(payloadData as RowRecord);
          for (const row of matching) {
            Object.assign(row, patch, { updated_at: nowIso() });
          }
          return { data: null, error: null };
        }

        if (mode === 'delete') {
          const remaining = table.filter((r) => !filters.every((fn) => fn(r)));
          table.length = 0;
          table.push(...remaining);
          return { data: null, error: null };
        }

        // select
        const matched = applySort(applyFilters(table)).map((r) =>
          tableName === 'diary_entries' ? harness.hydrateEntryRow(r) : cloneRow(r),
        );
        if (wantSingle === 'maybe') {
          return { data: matched[0] ?? null, error: null };
        }
        if (wantSingle === 'single') {
          if (matched.length === 0) {
            return { data: null, error: new Error('Row not found') };
          }
          return { data: matched[0], error: null };
        }
        return { data: matched, error: null };
      };

      const builder = {
        select(_cols?: string) {
          if (mode === 'insert' || mode === 'upsert') {
            returnRows = true;
          } else {
            mode = 'select';
          }
          return builder;
        },
        insert(data: unknown) {
          mode = 'insert';
          payloadData = data;
          return builder;
        },
        update(data: unknown) {
          mode = 'update';
          payloadData = data;
          return builder;
        },
        upsert(data: unknown, opts?: { onConflict?: string }) {
          mode = 'upsert';
          payloadData = data;
          upsertOnConflict = opts?.onConflict ?? '';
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
          // Supports 'encryption_version.eq.0,migration_state.eq.db_committed_cleanup_pending'
          const parts = expr.split(',').map((p) => {
            const [col, op, val] = p.split('.');
            return { col, op, val };
          });
          filters.push((r) =>
            parts.some((p) => {
              if (p.op === 'eq') {
                return String(r[p.col]) === p.val;
              }
              return false;
            }),
          );
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCols.push({ col, asc: opts?.ascending ?? true });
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

    const rpc = async (
      fnName: string,
      args: Record<string, unknown>,
    ): Promise<{ data: unknown; error: Error | null }> => {
      if (fnName === 'migrate_entry_to_e2ee') {
        const entryId = args.p_entry_id as string;
        const txId = args.p_tx_id as string;
        const dmkEpoch = args.p_dmk_epoch as number;
        const ciphertext = args.p_ciphertext as string;
        const iv = args.p_iv as string;
        const newPhotos = (args.p_new_photo_paths as string[]) ?? [];
        const newAudio = (args.p_new_audio_path as string | null) ?? null;
        const encTrans = (args.p_encrypted_translations as Array<{
          id: string;
          target_language_hmac: string;
          ciphertext: string;
          iv: string;
        }>) ?? [];

        const entry = harness.diary_entries.find((e) => e.id === entryId);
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

        // Verify uploaded encrypted media objects exist in storage
        const expectedNew = [...newPhotos, ...(newAudio ? [newAudio] : [])];
        for (const p of expectedNew) {
          if (!harness.storageObjects.has(p)) {
            return { data: null, error: new Error(`Missing encrypted upload: ${p}`) };
          }
        }

        const dbTrans = harness.entry_translations.filter(
          (t) => t.entry_id === entryId && t.encryption_version === 0,
        );
        if (dbTrans.length !== encTrans.length) {
          return { data: null, error: new Error('Translation count mismatch') };
        }

        const legacyMedia = Array.from(
          new Set([
            ...((entry.photo_paths as string[]) ?? []),
            ...(entry.audio_path ? [entry.audio_path as string] : []),
            ...harness.voice_recordings
              .filter((vr) => vr.entry_id === entryId)
              .map((vr) => vr.storage_path as string),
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

        for (const tPayload of encTrans) {
          const row = dbTrans.find((t) => t.id === tPayload.id);
          if (!row) {
            return { data: null, error: new Error(`Missing translation id ${tPayload.id}`) };
          }
          Object.assign(row, {
            encryption_version: 1,
            dmk_epoch: dmkEpoch,
            target_language_hmac: tPayload.target_language_hmac,
            ciphertext: tPayload.ciphertext,
            iv: tPayload.iv,
            target_language: null,
            source_language: null,
            source_content_hash: null,
            translated_text: null,
            provider: null,
          });
        }

        harness.entry_tags = harness.entry_tags.filter((et) => et.entry_id !== entryId);
        harness.voice_recordings = harness.voice_recordings.filter(
          (vr) => vr.entry_id !== entryId,
        );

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
        const entry = harness.diary_entries.find((e) => e.id === entryId);
        if (!entry) return { data: null, error: new Error('Entry not found') };
        if (entry.migration_tx_id !== txId) {
          return { data: null, error: new Error('Transaction ID mismatch') };
        }
        const remaining = ((entry.pending_legacy_media as string[]) ?? []).filter((p) =>
          harness.storageObjects.has(p),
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
      from: (table: string) => makeQuery(table),
      storage,
      rpc,
    } as unknown as Parameters<typeof fetchDiaryEntries>[2];
}

describe('Phase 4: Actual Diary Encryption, Media, Translations, Migration & Community Separation', () => {
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('1. encrypts & decrypts diary entries cleanly, uses unique IVs, and protects tags & moods in DB', async () => {
    const harness = new MockSupabaseHarness();
    harness.seedE2eeUser(userA);
    const client = harness.asClient();
    const dmkA = generateDiaryMasterKey();
    const keysA = await createDmkSessionKeys(dmkA, userA, 1);

    const photoBytes = utf8ToBytes('PNG-FAKE-PHOTO-SECRET-PIXELS');
    const audioBytes = utf8ToBytes('WEBM-FAKE-VOICE-SECRET-AUDIO');
    const photoFile = new File([photoBytes], 'sunset.png', { type: 'image/png' });
    const audioBlob = new Blob([audioBytes], { type: 'audio/webm' });

    const saved = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Secret Night Thoughts',
        content: 'Only my keys can unlock this confidential memory.',
        spokenLanguage: 'te-IN',
        inputMode: 'voice',
        moodId: harness.moods[0].id,
        isFavorite: true,
        isPinned: true,
        tags: ['Gratitude', 'Night'],
        newPhotoFiles: [photoFile],
        audioBlob,
        audioDurationSeconds: 42,
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      },
      client,
    );

    // 1. Check decrypted hydrated result returned to app
    expect(saved.title).toBe('Secret Night Thoughts');
    expect(saved.content).toBe('Only my keys can unlock this confidential memory.');
    expect(saved.mood?.id).toBe(harness.moods[0].id);
    expect(saved.mood?.label).toBe('Peaceful');
    expect(saved.is_favorite).toBe(true);
    expect(saved.is_pinned).toBe(true);
    expect(saved.tags?.map((t) => t.name)).toEqual(['gratitude', 'night']);
    expect(saved.photo_paths).toHaveLength(1);
    expect(saved.audio_path).toBeTruthy();

    // 2. Verify raw DB row stores ZERO plaintext metadata, mood, tags, favorites, pins, or voice_recordings
    const rawDb = harness.diary_entries[0];
    expect(rawDb.encryption_version).toBe(1);
    expect(rawDb.dmk_epoch).toBe(1);
    expect(rawDb.title).toBeNull();
    expect(rawDb.content).toBeNull();
    expect(rawDb.mood_id).toBeNull();
    expect(rawDb.spoken_language).toBeNull();
    expect(rawDb.input_mode).toBeNull();
    expect(rawDb.audio_duration_seconds).toBeNull();
    expect(rawDb.is_favorite).toBe(false);
    expect(rawDb.is_pinned).toBe(false);
    expect(typeof rawDb.ciphertext).toBe('string');
    expect(typeof rawDb.iv).toBe('string');
    expect(JSON.stringify(rawDb)).not.toContain('Secret Night Thoughts');
    expect(JSON.stringify(rawDb)).not.toContain('confidential memory');
    expect(JSON.stringify(rawDb)).not.toContain('gratitude');
    expect(harness.tags).toHaveLength(0);
    expect(harness.entry_tags).toHaveLength(0);
    expect(harness.voice_recordings).toHaveLength(0);

    // 3. Verify media uploaded to storage is encrypted binary DRNE frame & opaque .bin path
    const storedPhoto = harness.storageObjects.get(saved.photo_paths[0]);
    const storedAudio = harness.storageObjects.get(saved.audio_path!);
    expect(storedPhoto?.contentType).toBe('application/octet-stream');
    expect(storedAudio?.contentType).toBe('application/octet-stream');
    expect(saved.photo_paths[0]).toMatch(new RegExp(`^${userA}/enc/${saved.id}/.+\\.bin$`));
    expect(bytesToUtf8(storedPhoto!.bytes.slice(0, 4))).toBe('DRNE');
    expect(storedPhoto!.bytes).not.toEqual(photoBytes);
    expect(storedAudio!.bytes).not.toEqual(audioBytes);

    // 4. Verify media download decrypts cleanly back to exact bytes & MIME type
    const decryptedPhotoBlob = await downloadAndDecryptDiaryMedia({
      entry: saved,
      path: saved.photo_paths[0],
      kind: 'photo',
      userId: userA,
      e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      clientOverride: client,
    });
    expect(decryptedPhotoBlob.type).toBe('image/png');
    expect(new Uint8Array(await decryptedPhotoBlob.arrayBuffer())).toEqual(photoBytes);

    // 5. Verify toggleDiaryFavorite & toggleDiaryPinned re-encrypt with fresh unique IVs while DB columns stay false
    const ivBefore = rawDb.iv as string;
    await toggleDiaryFavorite(
      saved.id,
      userA,
      false,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    const ivAfterFav = rawDb.iv as string;
    expect(ivAfterFav).not.toBe(ivBefore);
    expect(rawDb.is_favorite).toBe(false);

    await toggleDiaryPinned(
      saved.id,
      userA,
      false,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    const ivAfterPin = rawDb.iv as string;
    expect(ivAfterPin).not.toBe(ivAfterFav);
    expect(rawDb.is_pinned).toBe(false);

    const reloaded = await fetchDiaryEntryById(
      saved.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    expect(reloaded?.is_favorite).toBe(false);
    expect(reloaded?.is_pinned).toBe(false);
  });

  it('2. rejects wrong keys, modified ciphertext/IV, AAD identity mismatch, and cross-user isolation', async () => {
    const dmkA = generateDiaryMasterKey();
    const dmkB = generateDiaryMasterKey();
    const keysA = await createDmkSessionKeys(dmkA, userA, 1);
    const keysAOther = await createDmkSessionKeys(dmkB, userA, 1);
    const keysB = await createDmkSessionKeys(dmkB, userB, 1);

    const entryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const { envelope } = await encryptDiaryEntryPayload({
      sessionKeys: keysA,
      userId: userA,
      entryId,
      payload: {
        title: 'Private',
        content: 'Authentic payload',
        spoken_language: 'en-US',
        input_mode: 'text',
        mood_id: null,
        is_favorite: false,
        is_pinned: false,
        tags: ['solo'],
        audio_duration_seconds: null,
        media_metadata: {},
      },
    });

    // Wrong key for same user
    await expect(
      decryptDiaryEntryPayload({
        sessionKeys: keysAOther,
        userId: userA,
        entryId,
        dmkEpoch: 1,
        encryptionVersion: 1,
        iv: envelope.iv,
        ciphertext: envelope.ciphertext,
      }),
    ).rejects.toThrow(DiaryCryptoError);

    // Cross-user isolation
    await expect(
      decryptDiaryEntryPayload({
        sessionKeys: keysB,
        userId: userA,
        entryId,
        dmkEpoch: 1,
        encryptionVersion: 1,
        iv: envelope.iv,
        ciphertext: envelope.ciphertext,
      }),
    ).rejects.toThrow(/does not match/);

    // Modified ciphertext
    const tamperedCiphertext = `${envelope.ciphertext.slice(0, -4)}AAAA`;
    await expect(
      decryptDiaryEntryPayload({
        sessionKeys: keysA,
        userId: userA,
        entryId,
        dmkEpoch: 1,
        encryptionVersion: 1,
        iv: envelope.iv,
        ciphertext: tamperedCiphertext,
      }),
    ).rejects.toThrow(DiaryCryptoError);

    // AAD identity mismatch: wrong entryId
    await expect(
      decryptDiaryEntryPayload({
        sessionKeys: keysA,
        userId: userA,
        entryId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        dmkEpoch: 1,
        encryptionVersion: 1,
        iv: envelope.iv,
        ciphertext: envelope.ciphertext,
      }),
    ).rejects.toThrow(DiaryCryptoError);

    // Media AAD binding: moving ciphertext blob to a different storagePath fails decryption
    const mediaPath1 = buildEncryptedMediaPath(userA, entryId, 'batch1');
    const mediaPath2 = buildEncryptedMediaPath(userA, entryId, 'batch1');
    const frame = await encryptMediaBytes({
      sessionKeys: keysA,
      userId: userA,
      entryId,
      storagePath: mediaPath1,
      kind: 'photo',
      mimeType: 'image/png',
      plaintextBytes: utf8ToBytes('secret-image'),
    });
    await expect(
      decryptMediaBytes({
        sessionKeys: keysA,
        userId: userA,
        entryId,
        dmkEpoch: 1,
        storagePath: mediaPath2,
        kind: 'photo',
        mimeType: 'image/png',
        encryptedFrame: frame,
      }),
    ).rejects.toThrow(DiaryCryptoError);
  });

  it('3. preserves legacy v0 compatibility and encrypts/decrypts private translations with target_language_hmac', async () => {
    const harness = new MockSupabaseHarness();
    const client = harness.asClient();
    const keysA = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);

    // Unconfigured legacy user creates v0 entry cleanly without keys
    const legacyEntry = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Legacy Page',
        content: 'Plaintext journal note before E2EE opt-in.',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        tags: ['legacy'],
        e2ee: { e2eeEnabled: false, sessionKeys: null },
      },
      client,
    );
    expect(legacyEntry.encryption_version).toBe(0);

    // Legacy user saves v0 translation
    const v0Trans = await upsertEntryTranslation(
      {
        entryId: legacyEntry.id,
        userId: userA,
        sourceLanguage: 'en-US',
        targetLanguage: 'hi',
        sourceContentHash: await computeContentHash(legacyEntry.content),
        translatedText: 'ई2ईई ऑप्ट-इन से पहले का सादा जर्नल नोट।',
        provider: 'groq-translate',
      },
      client,
    );
    expect(v0Trans.encryption_version ?? 0).toBe(0);

    // Now user enables E2EE and saves a NEW encrypted entry + encrypted translation
    harness.seedE2eeUser(userA);
    const encEntry = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Encrypted Page',
        content: 'Aaj shaam bahut sukoon mila.',
        spokenLanguage: 'hi-Latn',
        inputMode: 'text',
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      },
      client,
    );

    const encHash = await computeTranslationSourceIntegrityHmac(
      keysA.sourceIntegrityHmacKey,
      encEntry.content,
    );
    const savedTr = await upsertEntryTranslation(
      {
        entryId: encEntry.id,
        userId: userA,
        sourceLanguage: 'hi-Latn',
        targetLanguage: 'en',
        sourceContentHash: encHash,
        translatedText: 'Felt deep peace this evening.',
        provider: 'groq-translate',
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      },
      client,
    );

    expect(savedTr.target_language).toBe('en');
    expect(savedTr.translated_text).toBe('Felt deep peace this evening.');
    expect(savedTr.target_language_hmac).toMatch(/^tl1:/);

    // Upsert same target_language conflicts cleanly on target_language_hmac
    const updatedTr = await upsertEntryTranslation(
      {
        entryId: encEntry.id,
        userId: userA,
        sourceLanguage: 'hi-Latn',
        targetLanguage: 'en',
        sourceContentHash: encHash,
        translatedText: 'Felt immense peace tonight.',
        provider: 'openai-translate',
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      },
      client,
    );
    expect(updatedTr.id).toBe(savedTr.id);
    expect(updatedTr.translated_text).toBe('Felt immense peace tonight.');

    // Raw DB translation row holds zero plaintext target_language or translated_text
    const rawTr = harness.entry_translations.find((r) => r.id === savedTr.id)!;
    expect(rawTr.encryption_version).toBe(1);
    expect(rawTr.target_language).toBeNull();
    expect(rawTr.translated_text).toBeNull();
    expect(rawTr.source_language).toBeNull();
    expect(rawTr.source_content_hash).toBeNull();
    expect(rawTr.provider).toBeNull();

    // Swapped target_language_hmac fails decryption check
    const tamperedRow: RawEncryptedTranslationRow = {
      ...(rawTr as unknown as RawEncryptedTranslationRow),
      target_language_hmac: 'tl1:0000',
    };
    await expect(
      decryptEntryTranslationRow({ row: tamperedRow, sessionKeys: keysA, userId: userA }),
    ).rejects.toThrow(DiaryCryptoError);

    // Both v0 legacy & v1 encrypted entries remain readable together after opt-in
    const allEntries = await fetchDiaryEntries(
      userA,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    expect(allEntries.map((e) => e.id).sort()).toEqual([encEntry.id, legacyEntry.id].sort());

    const fetchedTranslations = await fetchEntryTranslations(
      encEntry.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    expect(fetchedTranslations).toHaveLength(1);
    expect(fetchedTranslations[0].translated_text).toBe('Felt immense peace tonight.');
  });

  it('4. handles failed encrypted uploads safely without losing data or leaking orphaned ciphertext blobs', async () => {
    const harness = new MockSupabaseHarness();
    harness.seedE2eeUser(userA);
    const client = harness.asClient();
    const keysA = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);

    // Inject upload failure on the 2nd photo
    const photo1 = new File([utf8ToBytes('photo-one')], 'one.png', { type: 'image/png' });
    const photo2 = new File([utf8ToBytes('photo-two')], 'two.png', { type: 'image/png' });

    // Intercept upload failure by targeting the 2nd upload sequentially
    let uploadCalls = 0;
    const baseClient = client;
    const flakyStorageClient = {
      ...baseClient,
      storage: {
        from(bucket: string) {
          const inner = baseClient.storage.from(bucket);
          return {
            ...inner,
            async upload(path: string, blob: Blob, opts?: { contentType?: string }) {
              uploadCalls += 1;
              if (uploadCalls === 2) {
                return { error: new Error('Network interrupted on second photo') };
              }
              return inner.upload(path, blob, opts);
            },
          };
        },
      },
    } as unknown as Parameters<typeof saveDiaryEntry>[1];

    await expect(
      saveDiaryEntry(
        {
          userId: userA,
          content: 'Trip memories',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          newPhotoFiles: [photo1, photo2],
          e2ee: { e2eeEnabled: true, sessionKeys: keysA },
        },
        flakyStorageClient,
      ),
    ).rejects.toThrow('Network interrupted on second photo');

    // First uploaded photo must be rolled back; DB row must not exist
    expect(harness.diary_entries).toHaveLength(0);
    expect(harness.storageObjects.size).toBe(0);

    // Also test DB insert failure rollback after successful encrypted media upload
    harness.failNextInsertTable = 'diary_entries';
    await expect(
      saveDiaryEntry(
        {
          userId: userA,
          content: 'Retry trip memories',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          newPhotoFiles: [photo1],
          e2ee: { e2eeEnabled: true, sessionKeys: keysA },
        },
        client,
      ),
    ).rejects.toThrow('Simulated insert failure');
    expect(harness.storageObjects.size).toBe(0);

    // Retry cleanly succeeds
    const created = await saveDiaryEntry(
      {
        userId: userA,
        content: 'Retry trip memories',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        newPhotoFiles: [photo1, photo2],
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      },
      client,
    );
    expect(created.photo_paths).toHaveLength(2);
    expect(harness.storageObjects.size).toBe(2);
  });

  it('5. recovers cleanly from partial legacy migration failures & cleanup-pending state while preserving all metadata', async () => {
    const harness = new MockSupabaseHarness();
    const client = harness.asClient();
    const keysA = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);

    // Seed 3 legacy v0 entries (one text-only with translation+tags+mood+pin, one with failing media download, one with cleanup failure)
    const e1 = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Entry One',
        content: 'Preserved entry one text',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        moodId: harness.moods[1].id,
        entryDate: '2026-10-01T10:00:00.000Z',
        isFavorite: true,
        isPinned: true,
        tags: ['alpha', 'shared'],
        e2ee: { e2eeEnabled: false, sessionKeys: null },
      },
      client,
    );
    await upsertEntryTranslation(
      {
        entryId: e1.id,
        userId: userA,
        sourceLanguage: 'en-US',
        targetLanguage: 'ur',
        sourceContentHash: await computeContentHash(e1.content),
        translatedText: 'محفوظ اندراج ایک متن',
        provider: 'groq-translate',
      },
      client,
    );

    const e2 = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Entry Two',
        content: 'Entry two with photo',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        tags: ['shared'],
        newPhotoFiles: [
          new File([utf8ToBytes('legacy-photo-e2')], 'e2.jpg', { type: 'image/jpeg' }),
        ],
        e2ee: { e2eeEnabled: false, sessionKeys: null },
      },
      client,
    );

    const e3 = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Entry Three',
        content: 'Entry three with audio',
        spokenLanguage: 'hi-IN',
        inputMode: 'voice',
        audioBlob: new Blob([utf8ToBytes('legacy-audio-e3')], { type: 'audio/webm' }),
        audioDurationSeconds: 18,
        e2ee: { e2eeEnabled: false, sessionKeys: null },
      },
      client,
    );

    // Inject download failure on e2's legacy photo AND remove failure on e3's legacy audio
    harness.failNextDownloadPathContains = e2.photo_paths[0];
    harness.failNextRemovePathContains = e3.audio_path!;

    const firstRun = await migrateAllLegacyEntries({
      userId: userA,
      sessionKeys: keysA,
      clientOverride: client,
    });

    expect(firstRun.migrated).toBe(1); // e1 migrated cleanly
    expect(firstRun.failed).toBe(1); // e2 failed download before DB commit
    expect(firstRun.cleanupPending).toBe(1); // e3 committed encrypted DB, legacy audio cleanup pending

    // Verify e2 is completely untouched v0 with legacy photo intact
    const e2AfterFail = await fetchDiaryEntryById(
      e2.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    expect(e2AfterFail?.encryption_version).toBe(0);
    expect(e2AfterFail?.content).toBe('Entry two with photo');
    expect(harness.storageObjects.has(e2.photo_paths[0])).toBe(true);

    // Tag 'shared' is still linked to e2, so it was NOT prematurely pruned
    expect(harness.tags.some((t) => t.name === 'shared')).toBe(true);

    const pendingBeforeRetry = await inspectLegacyMigrationStatus(userA, client);
    expect(pendingBeforeRetry.plaintextEntryIds).toEqual([e2.id]);
    expect(pendingBeforeRetry.cleanupPendingEntryIds).toEqual([e3.id]);

    // Retry safely without faults
    const secondRun = await migrateAllLegacyEntries({
      userId: userA,
      sessionKeys: keysA,
      clientOverride: client,
    });
    expect(secondRun.total).toBe(2);
    expect(secondRun.migrated).toBe(2);
    expect(secondRun.failed).toBe(0);
    expect(secondRun.cleanupPending).toBe(0);

    // Verify all 3 entries are now encrypted, all legacy media gone, and all metadata preserved
    const finalStatus = await inspectLegacyMigrationStatus(userA, client);
    expect(finalStatus.plaintextCount).toBe(0);
    expect(finalStatus.cleanupPendingCount).toBe(0);
    expect(harness.storageObjects.has(e2.photo_paths[0])).toBe(false);
    expect(harness.storageObjects.has(e3.audio_path!)).toBe(false);
    expect(harness.tags).toHaveLength(0); // Plaintext tags cleaned up after all entries encrypted

    const hydratedE1 = await fetchDiaryEntryById(
      e1.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    expect(hydratedE1?.entry_date).toBe('2026-10-01T10:00:00.000Z');
    expect(hydratedE1?.mood?.id).toBe(harness.moods[1].id);
    expect(hydratedE1?.is_favorite).toBe(true);
    expect(hydratedE1?.is_pinned).toBe(true);
    expect(hydratedE1?.tags?.map((t) => t.name)).toEqual(['alpha', 'shared']);

    const hydratedE1Trans = await fetchEntryTranslations(
      e1.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keysA },
      client,
    );
    expect(hydratedE1Trans[0].target_language).toBe('ur');
    expect(hydratedE1Trans[0].translated_text).toBe('محفوظ اندراج ایک متن');

    // Also calling migrateSingleLegacyEntry again is idempotent
    const noopRetry = await migrateSingleLegacyEntry({
      userId: userA,
      entryId: e1.id,
      sessionKeys: keysA,
      clientOverride: client,
    });
    expect(noopRetry.status).toBe('already_encrypted');
  });

  it('6. keeps Community Thoughts cleanly separated and enforces fail-closed lock checks everywhere', async () => {
    const harness = new MockSupabaseHarness();
    harness.seedE2eeUser(userA);
    const client = harness.asClient();
    const keysA = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);

    const encEntry = await saveDiaryEntry(
      {
        userId: userA,
        title: 'Private Soul Note',
        content: 'Private context around a shared reflection.',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
      },
      client,
    );

    // Intentionally publish a thought excerpt to Little Thoughts
    await publishThought(
      {
        userId: userA,
        content: 'Shared reflection snippet for others.',
        category: 'Gratitude',
        visibility: 'anonymous',
        language: 'en-US',
        sourceEntryId: encEntry.id,
      },
      client,
    );

    expect(harness.public_thoughts).toHaveLength(1);
    const thoughtRow = harness.public_thoughts[0];
    expect(thoughtRow.content).toBe('Shared reflection snippet for others.');
    expect(thoughtRow.source_entry_id).toBe(encEntry.id);
    expect(JSON.stringify(thoughtRow)).not.toContain('ciphertext');
    expect(JSON.stringify(thoughtRow)).not.toContain('Private Soul Note');

    // Lock the diary (clear keys in RAM) and verify ALL private operations fail closed!
    keysA.clear();

    await expect(
      fetchDiaryEntries(userA, { e2eeEnabled: true, sessionKeys: keysA }, client),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      fetchDiaryEntryById(encEntry.id, userA, { e2eeEnabled: true, sessionKeys: null }, client),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      saveDiaryEntry(
        {
          userId: userA,
          content: 'Should never silently downgrade to plaintext',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: null },
        },
        client,
      ),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      toggleDiaryFavorite(
        encEntry.id,
        userA,
        true,
        { e2eeEnabled: true, sessionKeys: keysA },
        client,
      ),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      toggleDiaryPinned(
        encEntry.id,
        userA,
        true,
        { e2eeEnabled: true, sessionKeys: keysA },
        client,
      ),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      deleteDiaryEntry(encEntry, userA, { e2eeEnabled: true, sessionKeys: null }, client),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      fetchEntryTranslations(encEntry.id, userA, { e2eeEnabled: true, sessionKeys: null }, client),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      upsertEntryTranslation(
        {
          entryId: encEntry.id,
          userId: userA,
          sourceLanguage: 'en-US',
          targetLanguage: 'en',
          sourceContentHash: 'v1:00',
          translatedText: 'Blocked',
          provider: 'groq-translate',
          e2ee: { e2eeEnabled: true, sessionKeys: null },
        },
        client,
      ),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      resolveDiaryEntryMedia({
        entry: encEntry,
        userId: userA,
        e2ee: { e2eeEnabled: true, sessionKeys: keysA },
        clientOverride: client,
      }),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      migrateSingleLegacyEntry({
        userId: userA,
        entryId: encEntry.id,
        sessionKeys: keysA,
        clientOverride: client,
      }),
    ).rejects.toThrow(/Diary is locked/);

    // Verify no plaintext v0 entry was silently inserted when locked
    expect(harness.diary_entries).toHaveLength(1);
    expect(harness.diary_entries[0].encryption_version).toBe(1);
  });
});
