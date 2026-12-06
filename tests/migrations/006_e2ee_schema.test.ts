import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PG_BIN_DIR = 'C:\\Program Files\\PostgreSQL\\17\\bin';
const INITDB_EXE = path.join(PG_BIN_DIR, 'initdb.exe');
const PG_CTL_EXE = path.join(PG_BIN_DIR, 'pg_ctl.exe');
const PSQL_EXE = path.join(PG_BIN_DIR, 'psql.exe');
const REPO_ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

const HAS_LOCAL_PG17 =
  fs.existsSync(INITDB_EXE) && fs.existsSync(PG_CTL_EXE) && fs.existsSync(PSQL_EXE);

let clusterDir = '';
let port = 55439;

function runPgBin(exe: string, args: string[], input?: string) {
  return execFileSync(exe, args, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function psql(dbName: string, sql: string): string {
  return runPgBin(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-tA'],
    sql,
  ).trim();
}

function psqlFile(dbName: string, filePath: string): string {
  return runPgBin(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-f', filePath],
  );
}

function extractJsonLine(psqlOutput: string): Record<string, unknown> {
  const line = psqlOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith('{'));
  if (!line) {
    throw new Error(`No JSON line found in psql output:\n${psqlOutput}`);
  }
  return JSON.parse(line) as Record<string, unknown>;
}

function psqlExpectFail(dbName: string, sql: string): string {
  const res = spawnSync(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1'],
    {
      encoding: 'utf8',
      input: sql,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  if (res.status === 0) {
    throw new Error(`Expected SQL to fail, but it succeeded.\nSQL:\n${sql}\nSTDOUT:\n${res.stdout}`);
  }
  return `${res.stderr}\n${res.stdout}`;
}

const SUPABASE_SHIM_SQL = `
create schema if not exists auth;
create schema if not exists storage;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'auth_inheritor') then
    create role auth_inheritor nologin inherit in role authenticated;
  end if;
end
$$;

create table if not exists auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb default '{}'::jsonb
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit integer,
  allowed_mime_types text[]
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets(id),
  name text not null,
  owner uuid,
  created_at timestamptz not null default now(),
  unique (bucket_id, name)
);

create or replace function storage.foldername(name text)
returns text[]
language sql
immutable
as $$
  select string_to_array(regexp_replace(name, '/[^/]*$', ''), '/');
$$;

alter table storage.objects enable row level security;

grant usage on schema public to anon, authenticated;
grant usage on schema auth to anon, authenticated;
grant usage on schema storage to anon, authenticated;
grant select on storage.buckets to anon, authenticated;
grant select, insert, update, delete on storage.objects to authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant execute on function storage.foldername(text) to anon, authenticated;
`;

function bootstrapDatabase(dbName: string, applyUpTo: number) {
  psql('postgres', `create database ${dbName};`);
  psql(dbName, SUPABASE_SHIM_SQL);
  const files = [
    '001_initial_schema.sql',
    '002_username_check.sql',
    '003_pinned_and_voice_recordings.sql',
    '004_table_grants.sql',
    '005_entry_translations.sql',
    '006_e2ee_schema.sql',
  ].slice(0, applyUpTo);

  for (const f of files) {
    psqlFile(dbName, path.join(MIGRATIONS_DIR, f));
  }
}

function stopAndCleanCluster() {
  if (!clusterDir) return;
  const dataDir = path.join(clusterDir, 'data');
  try {
    if (fs.existsSync(dataDir)) {
      try {
        execFileSync(PG_CTL_EXE, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], {
          stdio: 'ignore',
          timeout: 10_000,
        });
      } catch {
        try {
          execFileSync(PG_CTL_EXE, ['-D', dataDir, '-m', 'immediate', '-w', 'stop'], {
            stdio: 'ignore',
            timeout: 5_000,
          });
        } catch {
          // Ignore stop errors during cleanup fallback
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
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 2_000,
      },
    );
    if (check.status === 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const logTail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-2000) : '';
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for temporary PostgreSQL 17 on port ${targetPort}.\npostgres.log:\n${logTail}`,
  );
}

describe.skipIf(!HAS_LOCAL_PG17)('006_e2ee_schema.sql on disposable PostgreSQL 17', () => {
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const samplePwSlot = (salt = 'pw-salt-1', ct = 'ct-pw-1') => ({
    kdf_alg: 'argon2id',
    kdf_params: { m: 32768, t: 2, p: 1 },
    password_slot_version: 1,
    pw_salt: salt,
    wrapped_dmk_pw: { v: 1, iv: 'iv-pw-1', ciphertext: ct },
  });

  const sampleRkSlot = (salt = 'rk-salt-1', ct = 'ct-rk-1') => ({
    recovery_kdf_alg: 'hkdf-sha256-v1',
    recovery_slot_version: 1,
    rk_salt: salt,
    wrapped_dmk_rk: { v: 1, iv: 'iv-rk-1', ciphertext: ct },
  });

  function makeSignedBody(userId: string, opts?: { seq?: number; epoch?: number; pwVer?: number; rkVer?: number; prevHash?: string | null; pwSalt?: string; rkSalt?: string; pk?: string; prevPk?: string | null }) {
    const seq = opts?.seq ?? 1;
    const epoch = opts?.epoch ?? 1;
    const pwVer = opts?.pwVer ?? 1;
    const rkVer = opts?.rkVer ?? 1;
    const pw = { ...samplePwSlot(opts?.pwSalt), password_slot_version: pwVer };
    const rk = { ...sampleRkSlot(opts?.rkSalt), recovery_slot_version: rkVer };
    return JSON.stringify({
      user_id: userId,
      history_seq: seq,
      dmk_epoch: epoch,
      pk_sign: opts?.pk ?? 'pk-sign-1',
      prev_pk_sign: opts?.prevPk ?? null,
      prev_record_hash: opts?.prevHash ?? null,
      password_slot: pw,
      recovery_slot: rk,
    });
  }

  beforeAll(async () => {
    clusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diarine-pg17-'));
    const dataDir = path.join(clusterDir, 'data');
    const logFile = path.join(clusterDir, 'postgres.log');
    port = 55400 + Math.floor(Math.random() * 400);

    try {
      runPgBin(INITDB_EXE, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8']);
      // Use stdio: 'ignore' so background postgres.exe never inherits Node pipe handles on Windows.
      execFileSync(
        PG_CTL_EXE,
        [
          '-D',
          dataDir,
          '-l',
          logFile,
          '-o',
          `-p ${port} -k "${clusterDir.replace(/\\/g, '/')}"`,
          'start',
        ],
        {
          stdio: 'ignore',
          timeout: 10_000,
        },
      );
      await waitForPostgresReady(port, logFile, 15_000);
    } catch (err) {
      stopAndCleanCluster();
      throw err;
    }
  }, 30_000);

  afterAll(() => {
    stopAndCleanCluster();
  }, 30_000);

  it('applies 001–006 cleanly, is idempotent on rerun, and rolls back incomplete schemas', () => {
    // 1. Clean migration 001-005, seed plaintext v0 rows, then apply 006 and rerun 006
    bootstrapDatabase('diarine_clean', 5);
    psql(
      'diarine_clean',
      `
      insert into auth.users (id, email) values
        ('${userA}', 'a@example.com'),
        ('${userB}', 'b@example.com');
      insert into public.diary_entries (id, user_id, title, content, spoken_language, input_mode, is_favorite, is_pinned)
      values ('11111111-1111-4111-8111-111111111111', '${userA}', 'Plain title', 'Plain content', 'en-US', 'text', true, true);
      insert into public.entry_translations (id, entry_id, user_id, source_language, target_language, source_content_hash, translated_text, provider)
      values ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', '${userA}', 'en-US', 'hi', 'sha256-hex', 'सादा पाठ', 'groq-translate');
      `,
    );

    psqlFile('diarine_clean', path.join(MIGRATIONS_DIR, '006_e2ee_schema.sql'));
    // Second consecutive run (idempotency check)
    psqlFile('diarine_clean', path.join(MIGRATIONS_DIR, '006_e2ee_schema.sql'));

    // Verify bucket MIME update, schema objects, and untouched v0 rows
    const mimeCheck = psql(
      'diarine_clean',
      `select 'application/octet-stream' = any(allowed_mime_types) from storage.buckets where id = 'diary-media';`,
    );
    expect(mimeCheck).toBe('t');

    const v0Check = psql(
      'diarine_clean',
      `select encryption_version || ':' || migration_state || ':' || content || ':' || is_favorite || ':' || is_pinned
       from public.diary_entries where id = '11111111-1111-4111-8111-111111111111';`,
    );
    expect(v0Check).toBe('0:plaintext:Plain content:true:true');

    // 2. Partial schema failure: omit 003 (missing is_pinned) -> 006 fails cleanly and rolls back
    psql('postgres', 'create database diarine_missing_003;');
    psql('diarine_missing_003', SUPABASE_SHIM_SQL);
    psqlFile('diarine_missing_003', path.join(MIGRATIONS_DIR, '001_initial_schema.sql'));
    const failMissing003 = spawnSync(
      PSQL_EXE,
      ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'diarine_missing_003', '-v', 'ON_ERROR_STOP=1', '-f', path.join(MIGRATIONS_DIR, '006_e2ee_schema.sql')],
      { encoding: 'utf8' },
    );
    expect(failMissing003.status).not.toBe(0);
    expect(failMissing003.stderr).toContain('Precondition failed');
    expect(psql('diarine_missing_003', `select to_regclass('public.user_encryption_keys') is null;`)).toBe('t');

    // 3. Incomplete pre-existing user_encryption_keys table -> fails cleanly and rolls back
    bootstrapDatabase('diarine_partial_keys', 5);
    psql('diarine_partial_keys', `create table public.user_encryption_keys (user_id uuid primary key);`);
    const failPartial = spawnSync(
      PSQL_EXE,
      ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'diarine_partial_keys', '-v', 'ON_ERROR_STOP=1', '-f', path.join(MIGRATIONS_DIR, '006_e2ee_schema.sql')],
      { encoding: 'utf8' },
    );
    expect(failPartial.status).not.toBe(0);
    expect(failPartial.stderr).toContain('Incomplete existing public.user_encryption_keys');
    expect(
      psql(
        'diarine_partial_keys',
        `select exists(select 1 from information_schema.columns where table_name='diary_entries' and column_name='encryption_version');`,
      ),
    ).toBe('f');
  }, 45_000);

  it('enforces constraints, 3-valued NULL checks, key history immutability, and column privileges', () => {
    bootstrapDatabase('diarine_privs', 6);
    psql(
      'diarine_privs',
      `insert into auth.users (id, email) values ('${userA}', 'a@example.com'), ('${userB}', 'b@example.com');`,
    );

    // Initialize userA key history + keys cleanly
    const body1 = makeSignedBody(userA);
    psql(
      'diarine_privs',
      `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userA}';
      insert into public.user_encryption_key_history (
        user_id, history_seq, dmk_epoch, password_slot_version, recovery_slot_version,
        pk_sign, prev_pk_sign, prev_record_hash, signed_body, signature, transition_sig_old
      ) values (
        '${userA}', 1, 1, 1, 1, 'pk-sign-1', null, null, '${body1}'::jsonb, 'sig-1', null
      );
      insert into public.user_encryption_keys (
        user_id, history_seq, dmk_epoch, pk_sign, password_slot_version,
        kdf_alg, kdf_params, pw_salt, wrapped_dmk_pw,
        recovery_slot_version, recovery_kdf_alg, rk_salt, wrapped_dmk_rk
      ) values (
        '${userA}', 1, 1, 'pk-sign-1', 1,
        'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-salt-1', '{"v":1,"iv":"iv-pw-1","ciphertext":"ct-pw-1"}'::jsonb,
        1, 'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb
      );
      commit;
      `,
    );

    // Key history UPDATE and DELETE must fail for authenticated
    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         update public.user_encryption_key_history set signature = 'forged';`,
      ),
    ).toContain('permission denied');

    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         delete from public.user_encryption_key_history where user_id = '${userA}';`,
      ),
    ).toContain('permission denied');

    // Verify effective PostgreSQL privileges for both authenticated and inherited role
    const privResults = psql(
      'diarine_privs',
      `select
         has_column_privilege('authenticated', 'public.diary_entries', 'migration_state', 'UPDATE'),
         has_column_privilege('authenticated', 'public.diary_entries', 'pending_legacy_media', 'UPDATE'),
         has_column_privilege('authenticated', 'public.diary_entries', 'encryption_version', 'UPDATE'),
         has_column_privilege('auth_inheritor', 'public.diary_entries', 'migration_state', 'UPDATE'),
         has_column_privilege('auth_inheritor', 'public.diary_entries', 'ciphertext', 'UPDATE'),
         has_column_privilege('auth_inheritor', 'public.diary_entries', 'content', 'UPDATE');`,
    );
    expect(privResults).toBe('f|f|f|f|t|t');

    // Legitimate encrypted v=1 insert (with uploaded object in storage.objects)
    const entryEncId = '33333333-3333-4333-8333-333333333333';
    const encPath = `${userA}/enc/${entryEncId}/photo-1.enc`;
    psql(
      'diarine_privs',
      `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userA}';
      insert into storage.objects (bucket_id, name, owner) values ('diary-media', '${encPath}', '${userA}');
      insert into public.diary_entries (
        id, user_id, encryption_version, dmk_epoch, migration_state, migration_tx_id,
        title, content, mood_id, spoken_language, input_mode, audio_duration_seconds,
        is_favorite, is_pinned, photo_paths, audio_path, ciphertext, iv, pending_legacy_media
      ) values (
        '${entryEncId}', '${userA}', 1, 1, 'encrypted', null,
        null, null, null, null, null, null,
        false, false, array['${encPath}'], null, 'enc-ct-1', 'enc-iv-1', '{}'
      );
      commit;
      `,
    );

    // Legitimate v=0 plaintext insert for userB (who has NOT opted into E2EE) + unmodified update payload
    const entryPlainB = '44444444-4444-4444-8444-444444444444';
    psql(
      'diarine_privs',
      `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userB}';
      insert into public.diary_entries (id, user_id, title, content, spoken_language, input_mode)
      values ('${entryPlainB}', '${userB}', 'B title', 'B plain', 'en-US', 'text');
      update public.diary_entries
      set id = '${entryPlainB}', user_id = '${userB}', title = 'B updated', content = 'B plain 2'
      where id = '${entryPlainB}' and user_id = '${userB}';
      commit;
      `,
    );

    // Bypass test: direct UPDATE targeting migration_state fails for authenticated and auth_inheritor
    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role auth_inheritor; set local "request.jwt.claim.sub" = '${userA}';
         update public.diary_entries set migration_state = 'encrypted' where id = '${entryEncId}';`,
      ),
    ).toContain('permission denied');

    // 3-valued NULL check tests: v=1 with NULL dmk_epoch MUST FAIL on both tables!
    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         insert into public.diary_entries (id, user_id, encryption_version, dmk_epoch, migration_state, is_favorite, is_pinned, ciphertext, iv)
         values (gen_random_uuid(), '${userA}', 1, null, 'encrypted', false, false, 'ct', 'iv');`,
      ),
    ).toMatch(/chk_diary_entries_e2ee_consistency|guard_diary_entry_insert_state|dmk_epoch/);

    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         insert into public.entry_translations (entry_id, user_id, encryption_version, dmk_epoch, target_language_hmac, ciphertext, iv)
         values ('${entryEncId}', '${userA}', 1, null, 'l1:abc', 'ct', 'iv');`,
      ),
    ).toMatch(/chk_entry_translations_e2ee_state|guard_entry_translation_e2ee_match/);

    // Missing ciphertext, plaintext leak in v=1 (is_favorite=true / non-null content), cross-user path on INSERT
    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         insert into public.diary_entries (id, user_id, encryption_version, dmk_epoch, migration_state, is_favorite, is_pinned, ciphertext, iv)
         values (gen_random_uuid(), '${userA}', 1, 1, 'encrypted', true, false, 'ct', 'iv');`,
      ),
    ).toContain('chk_diary_entries_e2ee_consistency');

    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         insert into public.diary_entries (id, user_id, encryption_version, dmk_epoch, migration_state, photo_paths, ciphertext, iv)
         values (gen_random_uuid(), '${userA}', 1, 1, 'encrypted', array['${userB}/enc/x/y.enc'], 'ct', 'iv');`,
      ),
    ).toContain('Cross-user storage path rejected');

    // E2EE translation HMAC uniqueness + multiple rows with target_language = NULL & provider = NULL
    psql(
      'diarine_privs',
      `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userA}';
      insert into public.entry_translations (
        entry_id, user_id, encryption_version, dmk_epoch,
        target_language, source_language, source_content_hash, translated_text, provider,
        target_language_hmac, ciphertext, iv
      )
      values
        ('${entryEncId}', '${userA}', 1, 1, null, null, null, null, null, 'l1:hash_en', 'ct1', 'iv1'),
        ('${entryEncId}', '${userA}', 1, 1, null, null, null, null, null, 'l1:hash_hi', 'ct2', 'iv2');
      commit;
      `,
    );

    expect(
      psqlExpectFail(
        'diarine_privs',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         insert into public.entry_translations (
           entry_id, user_id, encryption_version, dmk_epoch,
           target_language, source_language, source_content_hash, translated_text, provider,
           target_language_hmac, ciphertext, iv
         )
         values ('${entryEncId}', '${userA}', 1, 1, null, null, null, null, null, 'l1:hash_en', 'ct3', 'iv3');`,
      ),
    ).toContain('uq_entry_translations_entry_target_hmac');
  }, 45_000);

  it('verifies migrate_entry_to_e2ee and complete_entry_media_cleanup atomicity, storage verification, concurrency, and cross-user isolation', () => {
    bootstrapDatabase('diarine_rpc', 6);
    psql(
      'diarine_rpc',
      `insert into auth.users (id, email) values ('${userA}', 'a@example.com'), ('${userB}', 'b@example.com');`,
    );

    const body1 = makeSignedBody(userA);
    const entryZeroMedia = '55555555-5555-4555-8555-555555555555';
    const entryWithMedia = '66666666-6666-4666-8666-666666666666';
    const transEnId = '77777777-7777-4777-8777-777777777777';
    const legacyPhoto = `${userA}/${entryWithMedia}/old-photo.jpg`;
    const legacyVoice = `${userA}/${entryWithMedia}/old-voice.webm`;
    const txA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const txB = 'bbbbbbbb-2222-4222-8222-222222222222';
    const encPhoto = `${userA}/enc/${entryWithMedia}/${txA}/new-photo.enc`;
    const encVoice = `${userA}/enc/${entryWithMedia}/${txA}/new-voice.enc`;

    psql(
      'diarine_rpc',
      `
      insert into public.user_encryption_key_history (
        user_id, history_seq, dmk_epoch, password_slot_version, recovery_slot_version,
        pk_sign, prev_pk_sign, prev_record_hash, signed_body, signature, transition_sig_old
      ) values (
        '${userA}', 1, 1, 1, 1, 'pk-sign-1', null, null, '${body1}'::jsonb, 'sig-1', null
      );
      insert into public.user_encryption_keys (
        user_id, history_seq, dmk_epoch, pk_sign, password_slot_version,
        kdf_alg, kdf_params, pw_salt, wrapped_dmk_pw,
        recovery_slot_version, recovery_kdf_alg, rk_salt, wrapped_dmk_rk
      ) values (
        '${userA}', 1, 1, 'pk-sign-1', 1,
        'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-salt-1', '{"v":1,"iv":"iv-pw-1","ciphertext":"ct-pw-1"}'::jsonb,
        1, 'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb
      );
      insert into storage.objects (bucket_id, name, owner) values
        ('diary-media', '${legacyPhoto}', '${userA}'),
        ('diary-media', '${legacyVoice}', '${userA}');
      insert into public.diary_entries (id, user_id, title, content, spoken_language, input_mode, is_favorite, is_pinned)
      values ('${entryZeroMedia}', '${userA}', 'Zero media', 'Only text', 'en-US', 'text', true, true);
      insert into public.diary_entries (
        id, user_id, title, content, spoken_language, input_mode, is_favorite, is_pinned,
        photo_paths, audio_path, audio_duration_seconds
      ) values (
        '${entryWithMedia}', '${userA}', 'With media', 'Text + media', 'en-US', 'voice', true, false,
        array['${legacyPhoto}'], '${legacyVoice}', 33
      );
      insert into public.voice_recordings (user_id, entry_id, storage_path, mime_type, duration_seconds)
      values ('${userA}', '${entryWithMedia}', '${legacyVoice}', 'audio/webm', 33);
      insert into public.entry_translations (
        id, entry_id, user_id, source_language, target_language, source_content_hash, translated_text, provider
      ) values (
        '${transEnId}', '${entryWithMedia}', '${userA}', 'en-US', 'en', 'sha256-old', 'Text + media', 'groq-translate'
      );
      `,
    );

    // 1. Unauthenticated / Cross-user RPC calls must fail
    expect(
      psqlExpectFail(
        'diarine_rpc',
        `begin; set local role anon;
         select public.migrate_entry_to_e2ee('${entryZeroMedia}', '${txA}', 1, 'ct', 'iv', '{}', null, '[]'::jsonb);`,
      ),
    ).toContain('permission denied');

    expect(
      psqlExpectFail(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userB}';
         select public.migrate_entry_to_e2ee('${entryZeroMedia}', '${txA}', 1, 'ct', 'iv', '{}', null, '[]'::jsonb);`,
      ),
    ).toContain('not initialized');

    // 2. Zero-media entry migrates straight to encrypted & empty pending_legacy_media
    const zeroRes = extractJsonLine(
      psql(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.migrate_entry_to_e2ee('${entryZeroMedia}', '${txA}', 1, 'ct-zero', 'iv-zero', '{}', null, '[]'::jsonb); commit;`,
      ),
    );
    expect(zeroRes.migration_state).toBe('encrypted');
    expect(zeroRes.pending_legacy_media).toEqual([]);

    // 3. Reject missing storage object before commit (rolls back atomically!)
    expect(
      psqlExpectFail(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.migrate_entry_to_e2ee(
           '${entryWithMedia}', '${txA}', 1, 'ct-media', 'iv-media',
           array['${encPhoto}'], '${encVoice}',
           '[{"id":"${transEnId}","target_language_hmac":"l1:en","ciphertext":"tct","iv":"tiv"}]'::jsonb
         );`,
      ),
    ).toContain('Missing encrypted media upload');

    // Upload only encPhoto -> still fails with missing upload
    psql(
      'diarine_rpc',
      `insert into storage.objects (bucket_id, name, owner) values ('diary-media', '${encPhoto}', '${userA}');`,
    );
    expect(
      psqlExpectFail(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.migrate_entry_to_e2ee(
           '${entryWithMedia}', '${txA}', 1, 'ct-media', 'iv-media',
           array['${encPhoto}'], '${encVoice}',
           '[{"id":"${transEnId}","target_language_hmac":"l1:en","ciphertext":"tct","iv":"tiv"}]'::jsonb
         );`,
      ),
    ).toContain('Missing encrypted media upload');

    // Upload encVoice + test omitted translation -> rolls back atomically leaving v=0 intact!
    psql(
      'diarine_rpc',
      `insert into storage.objects (bucket_id, name, owner) values ('diary-media', '${encVoice}', '${userA}');`,
    );
    expect(
      psqlExpectFail(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.migrate_entry_to_e2ee(
           '${entryWithMedia}', '${txA}', 1, 'ct-media', 'iv-media',
           array['${encPhoto}'], '${encVoice}', '[]'::jsonb
         );`,
      ),
    ).toContain('mismatch');
    expect(psql('diarine_rpc', `select encryption_version from public.diary_entries where id = '${entryWithMedia}';`)).toBe('0');

    // 4. Valid migrate_entry_to_e2ee commits to db_committed_cleanup_pending & hides translation language
    psql(
      'diarine_rpc',
      `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userA}';
      select public.migrate_entry_to_e2ee(
        '${entryWithMedia}', '${txA}', 1, 'ct-media', 'iv-media',
        array['${encPhoto}'], '${encVoice}',
        '[{"id":"${transEnId}","target_language_hmac":"l1:en","ciphertext":"tct","iv":"tiv"}]'::jsonb
      );
      commit;
      `,
    );

    expect(
      psql(
        'diarine_rpc',
        `select migration_state || ':' || cardinality(pending_legacy_media) || ':' || is_favorite || ':' || (content is null)
         from public.diary_entries where id = '${entryWithMedia}';`,
      ),
    ).toBe('db_committed_cleanup_pending:2:false:true');

    expect(
      psql(
        'diarine_rpc',
        `select encryption_version || ':' || (target_language is null) || ':' || target_language_hmac || ':' || (source_content_hash is null)
         from public.entry_translations where id = '${transEnId}';`,
      ),
    ).toBe('1:true:l1:en:true');

    // 5. Concurrent loser txB returns already_committed with won_by_self = false & committed_tx_id = txA
    const loser = extractJsonLine(
      psql(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.migrate_entry_to_e2ee('${entryWithMedia}', '${txB}', 1, 'ct2', 'iv2', '{}', null, '[]'::jsonb); commit;`,
      ),
    );
    expect(loser.status).toBe('already_committed');
    expect(loser.won_by_self).toBe(false);
    expect(loser.committed_tx_id).toBe(txA);

    // 6. Media cleanup: wrong tx_id rejected; premature call keeps 2; deleting 1 keeps 1; deleting 2 completes!
    expect(
      psqlExpectFail(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.complete_entry_media_cleanup('${entryWithMedia}', '${txB}');`,
      ),
    ).toContain('Transaction ID mismatch');

    const premature = extractJsonLine(
      psql(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.complete_entry_media_cleanup('${entryWithMedia}', '${txA}'); commit;`,
      ),
    );
    expect(premature.completed).toBe(false);
    expect(premature.remaining_paths).toHaveLength(2);

    // Delete 1 of 2 legacy objects
    psql('diarine_rpc', `delete from storage.objects where bucket_id = 'diary-media' and name = '${legacyPhoto}';`);
    const partial = extractJsonLine(
      psql(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.complete_entry_media_cleanup('${entryWithMedia}', '${txA}'); commit;`,
      ),
    );
    expect(partial.completed).toBe(false);
    expect(partial.remaining_paths).toEqual([legacyVoice]);

    // Delete 2nd legacy object -> completes transition to encrypted
    psql('diarine_rpc', `delete from storage.objects where bucket_id = 'diary-media' and name = '${legacyVoice}';`);
    const done = extractJsonLine(
      psql(
        'diarine_rpc',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.complete_entry_media_cleanup('${entryWithMedia}', '${txA}'); commit;`,
      ),
    );
    expect(done.completed).toBe(true);
    expect(done.migration_state).toBe('encrypted');
    expect(done.remaining_paths).toEqual([]);
  }, 45_000);
});
