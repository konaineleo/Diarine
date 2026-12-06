import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executeArgon2WorkerRequest,
  type Argon2WorkerRequest,
} from '../../src/crypto/argon2.worker.ts';
import {
  computeTranslationSourceIntegrityHmac,
  createDmkSessionKeys,
  initializeKeySlots,
  signKeyHistoryRecord,
  unwrapDmkWithRecoveryKey,
  wipeBytes,
  type SignedKeyHistoryBody,
  type WorkerLike,
} from '../../src/crypto/index.ts';

function testWorkerFactory(): WorkerLike {
  const listeners = new Set<(ev: unknown) => void>();
  return {
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
    postMessage(message) {
      queueMicrotask(() => {
        void executeArgon2WorkerRequest(message as Argon2WorkerRequest).then((resp) => {
          for (const fn of listeners) fn({ data: resp });
        });
      });
    },
    terminate() {},
  };
}
import {
  buildEncryptedMediaPath,
  decryptDiaryEntryPayload,
  decryptEntryTranslationRow,
  encryptDiaryEntryPayload,
  encryptEntryTranslationPayload,
  type RawEncryptedTranslationRow,
} from '../../src/lib/diaryCrypto.ts';

const PG_BIN_DIR = 'C:\\Program Files\\PostgreSQL\\17\\bin';
const INITDB_EXE = path.join(PG_BIN_DIR, 'initdb.exe');
const PG_CTL_EXE = path.join(PG_BIN_DIR, 'pg_ctl.exe');
const PSQL_EXE = path.join(PG_BIN_DIR, 'psql.exe');
const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase', 'migrations');

const HAS_LOCAL_PG17 =
  fs.existsSync(INITDB_EXE) && fs.existsSync(PG_CTL_EXE) && fs.existsSync(PSQL_EXE);

let clusterDir = '';
const port = 55840;

function stopAndCleanCluster() {
  if (!clusterDir) return;
  const dataDir = path.join(clusterDir, 'data');
  try {
    if (fs.existsSync(dataDir)) {
      try {
        execFileSync(PG_CTL_EXE, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], {
          stdio: 'ignore',
          timeout: 8_000,
        });
      } catch {
        try {
          execFileSync(PG_CTL_EXE, ['-D', dataDir, '-m', 'immediate', '-w', 'stop'], {
            stdio: 'ignore',
            timeout: 5_000,
          });
        } catch {
          // Ignore fallback errors
        }
      }
    }
  } finally {
    fs.rmSync(clusterDir, { recursive: true, force: true });
    clusterDir = '';
  }
}

async function waitForPostgresReady(targetPort: number, logFile: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const check = spawnSync(
      PSQL_EXE,
      ['-h', '127.0.0.1', '-p', String(targetPort), '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1;'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2_000 },
    );
    if (check.status === 0) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-2000) : '';
  throw new Error(`Timed out waiting for Postgres 17 on port ${targetPort}.\n${tail}`);
}

function psql(dbName: string, sql: string): string {
  return execFileSync(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-tA'],
    { encoding: 'utf8', input: sql, stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}

function psqlFile(dbName: string, filePath: string): string {
  return execFileSync(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-f', filePath],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

function sqlLit(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const SHIM_SQL = `
create schema if not exists auth;
create schema if not exists storage;
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit; end if;
end $$;
create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
create table if not exists storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit integer, allowed_mime_types text[]);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id), name text not null, owner uuid, created_at timestamptz not null default now(), unique (bucket_id, name));
create or replace function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(regexp_replace(name, '/[^/]*$', ''), '/'); $$;
grant usage on schema public, auth, storage to anon, authenticated;
grant select on storage.buckets to anon, authenticated;
grant select, insert, update, delete on storage.objects to authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant execute on function storage.foldername(text) to anon, authenticated;
`;

describe.skipIf(!HAS_LOCAL_PG17)('Phase 4 real PostgreSQL 17 SQL & column-grant roundtrip', () => {
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  beforeAll(async () => {
    clusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diarine-pg17-p4-'));
    const dataDir = path.join(clusterDir, 'data');
    const logFile = path.join(clusterDir, 'postgres.log');
    try {
      execFileSync(INITDB_EXE, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8'], {
        stdio: 'ignore',
        timeout: 30_000,
      });
      execFileSync(
        PG_CTL_EXE,
        ['-D', dataDir, '-l', logFile, '-o', `-p ${port} -k "${clusterDir.replace(/\\/g, '/')}"`, '-w', 'start'],
        { stdio: 'ignore', timeout: 25_000 },
      );
      await waitForPostgresReady(port, logFile);

      psql('postgres', 'CREATE DATABASE diarine_p4;');
      psql('diarine_p4', SHIM_SQL);
      for (const file of [
        '001_initial_schema.sql',
        '002_username_check.sql',
        '003_pinned_and_voice_recordings.sql',
        '004_table_grants.sql',
        '005_entry_translations.sql',
        '006_e2ee_schema.sql',
        '007_e2ee_atomic_key_operations.sql',
      ]) {
        psqlFile('diarine_p4', path.join(MIGRATIONS_DIR, file));
      }
      psql('diarine_p4', `INSERT INTO auth.users (id, email) VALUES ('${userA}', 'p4@diarine.local');`);
    } catch (err) {
      stopAndCleanCluster();
      throw err;
    }
  }, 90_000);

  afterAll(() => {
    stopAndCleanCluster();
  }, 30_000);

  it('persists client E2EE entry, direct column-granted update, translation upsert, and migration RPCs cleanly in PostgreSQL 17', async () => {
    const init = await initializeKeySlots({
      userId: userA,
      diaryPassword: 'phase4-strong-diary-password',
      kdfParams: { m: 19456, t: 2, p: 1 },
      workerOptions: { workerFactory: testWorkerFactory },
    });
    const dmk = await unwrapDmkWithRecoveryKey({
      userId: userA,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: init.recoverySlot,
      recoveryKey: init.recoveryKeyFormatted,
    });
    const signedBody: SignedKeyHistoryBody = {
      user_id: userA,
      history_seq: 1,
      dmk_epoch: 1,
      pk_sign: init.pkSign,
      prev_pk_sign: null,
      prev_record_hash: null,
      password_slot: {
        password_slot_version: init.passwordSlot.passwordSlotVersion,
        kdf_alg: init.passwordSlot.kdfAlg,
        kdf_params: init.passwordSlot.kdfParams,
        pw_salt: init.passwordSlot.pwSalt,
        wrapped_dmk_pw: init.passwordSlot.wrappedDmkPw,
      },
      recovery_slot: {
        recovery_slot_version: init.recoverySlot.recoverySlotVersion,
        recovery_kdf_alg: init.recoverySlot.recoveryKdfAlg,
        rk_salt: init.recoverySlot.rkSalt,
        wrapped_dmk_rk: init.recoverySlot.wrappedDmkRk,
      },
    };
    const signedRecord = await signKeyHistoryRecord({ body: signedBody, dmk });

    // 1. Initialize user_encryption_keys via 007 RPC as authenticated userA
    psql(
      'diarine_p4',
      `
      begin;
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${userA}', true);
      select public.init_user_encryption_keys(
        ${sqlLit(init.pkSign)},
        'argon2id',
        ${sqlLit(JSON.stringify(init.passwordSlot.kdfParams))}::jsonb,
        ${sqlLit(init.passwordSlot.pwSalt)},
        ${sqlLit(JSON.stringify(init.passwordSlot.wrappedDmkPw))}::jsonb,
        'hkdf-sha256-v1',
        ${sqlLit(init.recoverySlot.rkSalt)},
        ${sqlLit(JSON.stringify(init.recoverySlot.wrappedDmkRk))}::jsonb,
        ${sqlLit(JSON.stringify(signedRecord.signedBody))}::jsonb,
        ${sqlLit(signedRecord.signature)}
      );
      commit;
      `,
    );

    const sessionKeys = await createDmkSessionKeys(dmk, userA, 1);
    wipeBytes(dmk);
    const entryId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const mediaPath = buildEncryptedMediaPath(userA, entryId, 'batch1');

    // 2. Direct v=1 INSERT + direct v=1 UPDATE (favorite/pin toggle) + v=1 translation UPSERT
    const createdEnc = await encryptDiaryEntryPayload({
      sessionKeys,
      userId: userA,
      entryId,
      payload: {
        title: 'PG17 Encrypted Entry',
        content: 'Stored directly as ciphertext under 006 constraints.',
        spoken_language: 'en-US',
        input_mode: 'text',
        mood_id: null,
        is_favorite: false,
        is_pinned: true,
        tags: ['pg17', 'verified'],
        audio_duration_seconds: null,
        media_metadata: { [mediaPath]: { kind: 'photo', mime_type: 'image/png' } },
      },
    });

    psql(
      'diarine_p4',
      `
      begin;
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${userA}', true);
      insert into storage.objects (bucket_id, name, owner)
      values ('diary-media', ${sqlLit(mediaPath)}, '${userA}');
      insert into public.diary_entries (
        id, user_id, encryption_version, dmk_epoch, migration_state, migration_tx_id,
        pending_legacy_media, ciphertext, iv, title, content, spoken_language, input_mode,
        mood_id, is_favorite, is_pinned, photo_paths, audio_path, audio_duration_seconds
      ) values (
        '${entryId}', '${userA}', 1, 1, 'encrypted', null,
        '{}', ${sqlLit(createdEnc.envelope.ciphertext)}, ${sqlLit(createdEnc.envelope.iv)},
        null, null, null, null, null, false, false,
        array[${sqlLit(mediaPath)}], null, null
      );
      commit;
      `,
    );

    // Direct column-granted update (simulating toggleDiaryFavorite -> true)
    const updatedEnc = await encryptDiaryEntryPayload({
      sessionKeys,
      userId: userA,
      entryId,
      payload: {
        title: 'PG17 Encrypted Entry',
        content: 'Stored directly as ciphertext under 006 constraints.',
        spoken_language: 'en-US',
        input_mode: 'text',
        mood_id: null,
        is_favorite: true,
        is_pinned: true,
        tags: ['pg17', 'verified'],
        audio_duration_seconds: null,
        media_metadata: { [mediaPath]: { kind: 'photo', mime_type: 'image/png' } },
      },
    });

    psql(
      'diarine_p4',
      `
      begin;
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${userA}', true);
      update public.diary_entries
      set ciphertext = ${sqlLit(updatedEnc.envelope.ciphertext)},
          iv = ${sqlLit(updatedEnc.envelope.iv)}
      where id = '${entryId}' and user_id = '${userA}';
      commit;
      `,
    );

    const rowJson = psql(
      'diarine_p4',
      `
      select json_build_object(
        'encryption_version', encryption_version,
        'dmk_epoch', dmk_epoch,
        'iv', iv,
        'ciphertext', ciphertext
      )::text
      from public.diary_entries
      where id = '${entryId}';
      `,
    );
    const parsedEntry = JSON.parse(rowJson) as {
      encryption_version: number;
      dmk_epoch: number;
      iv: string;
      ciphertext: string;
    };
    const decryptedEntry = await decryptDiaryEntryPayload({
      sessionKeys,
      userId: userA,
      entryId,
      dmkEpoch: parsedEntry.dmk_epoch,
      encryptionVersion: parsedEntry.encryption_version,
      iv: parsedEntry.iv,
      ciphertext: parsedEntry.ciphertext,
    });
    expect(decryptedEntry.is_favorite).toBe(true);
    expect(decryptedEntry.tags).toEqual(['pg17', 'verified']);

    // 3. Upsert & conflict-update v=1 entry_translations on (entry_id, target_language_hmac)
    const srcHash = await computeTranslationSourceIntegrityHmac(
      sessionKeys.sourceIntegrityHmacKey,
      decryptedEntry.content,
    );
    const trFirst = await encryptEntryTranslationPayload({
      sessionKeys,
      userId: userA,
      entryId,
      targetLanguage: 'hi',
      sourceLanguage: 'en-US',
      sourceContentHash: srcHash,
      translatedText: 'पहला अनुवाद',
      provider: 'groq-translate',
    });
    const trSecond = await encryptEntryTranslationPayload({
      sessionKeys,
      userId: userA,
      entryId,
      targetLanguage: 'hi',
      sourceLanguage: 'en-US',
      sourceContentHash: srcHash,
      translatedText: 'अपडेट किया गया अनुवाद',
      provider: 'openai-translate',
    });

    psql(
      'diarine_p4',
      `
      begin;
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${userA}', true);
      insert into public.entry_translations (
        entry_id, user_id, encryption_version, dmk_epoch, target_language_hmac,
        ciphertext, iv, target_language, source_language, source_content_hash,
        translated_text, provider
      ) values (
        '${entryId}', '${userA}', 1, 1, ${sqlLit(trFirst.targetLanguageHmac)},
        ${sqlLit(trFirst.envelope.ciphertext)}, ${sqlLit(trFirst.envelope.iv)},
        null, null, null, null, null
      )
      on conflict (entry_id, target_language_hmac) do update set
        ciphertext = excluded.ciphertext,
        iv = excluded.iv,
        encryption_version = excluded.encryption_version,
        dmk_epoch = excluded.dmk_epoch;

      insert into public.entry_translations (
        entry_id, user_id, encryption_version, dmk_epoch, target_language_hmac,
        ciphertext, iv, target_language, source_language, source_content_hash,
        translated_text, provider
      ) values (
        '${entryId}', '${userA}', 1, 1, ${sqlLit(trSecond.targetLanguageHmac)},
        ${sqlLit(trSecond.envelope.ciphertext)}, ${sqlLit(trSecond.envelope.iv)},
        null, null, null, null, null
      )
      on conflict (entry_id, target_language_hmac) do update set
        ciphertext = excluded.ciphertext,
        iv = excluded.iv,
        encryption_version = excluded.encryption_version,
        dmk_epoch = excluded.dmk_epoch;
      commit;
      `,
    );

    const trJson = psql(
      'diarine_p4',
      `
      select json_build_object(
        'id', id,
        'entry_id', entry_id,
        'user_id', user_id,
        'encryption_version', encryption_version,
        'dmk_epoch', dmk_epoch,
        'target_language', target_language,
        'target_language_hmac', target_language_hmac,
        'source_language', source_language,
        'source_content_hash', source_content_hash,
        'translated_text', translated_text,
        'provider', provider,
        'ciphertext', ciphertext,
        'iv', iv,
        'created_at', created_at,
        'updated_at', updated_at
      )::text
      from public.entry_translations
      where entry_id = '${entryId}';
      `,
    );
    const decryptedTr = await decryptEntryTranslationRow({
      row: JSON.parse(trJson) as RawEncryptedTranslationRow,
      sessionKeys,
      userId: userA,
    });
    expect(decryptedTr.target_language).toBe('hi');
    expect(decryptedTr.translated_text).toBe('अपडेट किया गया अनुवाद');
    expect(decryptedTr.provider).toBe('openai-translate');
  });
});
