import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PG_BIN_DIR = 'C:\\Program Files\\PostgreSQL\\17\\bin';
const INITDB_EXE = path.join(PG_BIN_DIR, 'initdb.exe');
const PG_CTL_EXE = path.join(PG_BIN_DIR, 'pg_ctl.exe');
const PSQL_EXE = path.join(PG_BIN_DIR, 'psql.exe');
const MIGRATIONS_DIR = path.join(process.cwd(), 'supabase', 'migrations');

const HAS_LOCAL_PG17 =
  fs.existsSync(INITDB_EXE) && fs.existsSync(PG_CTL_EXE) && fs.existsSync(PSQL_EXE);

let clusterDir = '';
let port = 55910;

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
          // ignore fallback errors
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
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-q', '-tA'],
    { encoding: 'utf8', input: sql, stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}

function psqlFile(dbName: string, filePath: string, user = 'postgres'): string {
  return execFileSync(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', user, '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-f', filePath],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

function psqlAsync(dbName: string, sql: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      PSQL_EXE,
      ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-tA'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('close', (status) => {
      resolve({ status, stdout: stdout.trim(), stderr: stderr.trim() });
    });
    child.stdin.write(sql);
    child.stdin.end();
  });
}

function psqlExpectFail(dbName: string, sql: string): string {
  const res = spawnSync(
    PSQL_EXE,
    ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1'],
    { encoding: 'utf8', input: sql, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  if (res.status === 0) {
    throw new Error(`Expected SQL failure but succeeded:\n${sql}\n${res.stdout}`);
  }
  return `${res.stderr}\n${res.stdout}`;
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

describe.skipIf(!HAS_LOCAL_PG17)('009_revoke_direct_key_table_writes.sql hardening', () => {
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeAll(async () => {
    clusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diarine-pg17-009-'));
    const dataDir = path.join(clusterDir, 'data');
    const logFile = path.join(clusterDir, 'postgres.log');
    port = 55910 + Math.floor(Math.random() * 80);
    try {
      execFileSync(INITDB_EXE, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8'], {
        stdio: 'ignore',
        timeout: 30_000,
      });
      execFileSync(
        PG_CTL_EXE,
        ['-D', dataDir, '-l', logFile, '-o', `-p ${port} -k "${clusterDir.replace(/\\/g, '/')}"`, 'start'],
        { stdio: 'ignore', timeout: 10_000 },
      );
      await waitForPostgresReady(port, logFile, 15_000);

      psql('postgres', 'create database diarine_009;');
      psql('diarine_009', SHIM_SQL);
      psql(
        'diarine_009',
        `do $$
         begin
           if not exists (select 1 from pg_roles where rolname = 'diarine_migrator') then
             create role diarine_migrator login nosuperuser nocreatedb createrole nobypassrls inherit;
           end if;
         end $$;
         alter schema public owner to diarine_migrator;
         grant all on schema public to diarine_migrator with grant option;
         grant anon, authenticated to diarine_migrator with admin option;
         -- Simulate hosted Supabase restrictions: migrator and PUBLIC lack auth GRANT OPTION / schema auth USAGE
         revoke all on schema auth from public, diarine_migrator;
         revoke all on function auth.uid() from public, diarine_migrator;`,
      );
      for (const f of [
        '001_initial_schema.sql',
        '002_username_check.sql',
        '003_pinned_and_voice_recordings.sql',
        '004_table_grants.sql',
        '005_entry_translations.sql',
        '006_e2ee_schema.sql',
        '007_e2ee_atomic_key_operations.sql',
      ]) {
        psqlFile('diarine_009', path.join(MIGRATIONS_DIR, f));
      }
      // Hand ownership of key tables and RPCs to the non-superuser migration role
      psql(
        'diarine_009',
        `alter table public.user_encryption_keys owner to diarine_migrator;
         alter table public.user_encryption_key_history owner to diarine_migrator;
         alter function public.init_user_encryption_keys(
           text, text, jsonb, text, jsonb, text, text, jsonb, jsonb, text
         ) owner to diarine_migrator;
         alter function public.rotate_password_slot(
           bigint, integer, text, jsonb, text, jsonb, text, jsonb, text
         ) owner to diarine_migrator;`,
      );
      // Execute migration 009 and idempotent rerun using the non-superuser migration role
      psqlFile('diarine_009', path.join(MIGRATIONS_DIR, '009_revoke_direct_key_table_writes.sql'), 'diarine_migrator');
      psqlFile('diarine_009', path.join(MIGRATIONS_DIR, '009_revoke_direct_key_table_writes.sql'), 'diarine_migrator');

      psql(
        'diarine_009',
        `insert into auth.users (id, email) values ('${userA}', 'a@example.com'), ('${userB}', 'b@example.com');`,
      );
    } catch (err) {
      stopAndCleanCluster();
      throw err;
    }
  }, 90_000);

  afterAll(() => {
    stopAndCleanCluster();
  }, 30_000);

  function buildBody(opts: {
    uid: string;
    seq: number;
    pwVer: number;
    pwSalt: string;
    pwCt: string;
    prevHash: string | null;
    rkSalt?: string;
    rkCt?: string;
  }) {
    return JSON.stringify({
      user_id: opts.uid,
      history_seq: opts.seq,
      dmk_epoch: 1,
      pk_sign: 'pk-sign-1',
      prev_pk_sign: null,
      prev_record_hash: opts.prevHash,
      password_slot: {
        password_slot_version: opts.pwVer,
        kdf_alg: 'argon2id',
        kdf_params: { m: 32768, t: 2, p: 1 },
        pw_salt: opts.pwSalt,
        wrapped_dmk_pw: { v: 1, iv: 'iv-pw', ciphertext: opts.pwCt },
      },
      recovery_slot: {
        recovery_slot_version: 1,
        recovery_kdf_alg: 'hkdf-sha256-v1',
        rk_salt: opts.rkSalt ?? 'rk-salt-1',
        wrapped_dmk_rk: { v: 1, iv: 'iv-rk-1', ciphertext: opts.rkCt ?? 'ct-rk-1' },
      },
    });
  }

  it('1-3. enforces least-privilege diarine_key_manager owner and preserves RPC init, password rotation, recovery invariance, rollback, and concurrency', async () => {
    // Verify migration executor was non-superuser and least-privilege owner role attributes & final schema grants
    const migratorInfo = psql(
      'diarine_009',
      `select rolsuper || ':' || rolbypassrls || ':' || rolcreaterole
       from pg_roles where rolname = 'diarine_migrator';`,
    );
    expect(migratorInfo).toBe('false:false:true');

    const roleInfo = psql(
      'diarine_009',
      `select rolsuper || ':' || rolbypassrls || ':' || rolcanlogin || ':' || rolcreatedb || ':' || rolcreaterole || ':' || rolinherit
       from pg_roles where rolname = 'diarine_key_manager';`,
    );
    expect(roleInfo).toBe('false:false:false:false:false:false');

    const publicSchemaPrivs = psql(
      'diarine_009',
      `select has_schema_privilege('diarine_key_manager', 'public', 'USAGE')
          || ':' || has_schema_privilege('diarine_key_manager', 'public', 'CREATE')
          || ':' || has_schema_privilege('authenticated', 'public', 'CREATE')
          || ':' || has_schema_privilege('anon', 'public', 'CREATE')
          || ':' || has_schema_privilege('public', 'public', 'CREATE');`,
    );
    expect(publicSchemaPrivs).toBe('true:false:false:false:false');

    const authIsolation = psql(
      'diarine_009',
      `select has_schema_privilege('diarine_migrator', 'auth', 'USAGE WITH GRANT OPTION')
          || ':' || has_function_privilege('diarine_migrator', 'auth.uid()', 'EXECUTE WITH GRANT OPTION')
          || ':' || has_schema_privilege('diarine_key_manager', 'auth', 'USAGE')
          || ':' || has_function_privilege('diarine_key_manager', 'auth.uid()', 'EXECUTE');`,
    );
    expect(authIsolation).toBe('false:false:false:false');

    const helperMeta = psql(
      'diarine_009',
      `select p.prosecdef
          || ':' || r.rolname
          || ':' || coalesce(array_to_string(p.proconfig, '|'), '')
          || ':' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
          || ':' || has_function_privilege('diarine_key_manager', p.oid, 'EXECUTE')
          || ':' || has_function_privilege('anon', p.oid, 'EXECUTE')
          || ':' || has_function_privilege('public', p.oid, 'EXECUTE')
       from pg_proc p
       join pg_roles r on r.oid = p.proowner
       where p.proname = 'diarine_request_uid'
         and p.pronamespace = 'public'::regnamespace;`,
    );
    expect(helperMeta).toBe('false:diarine_key_manager:search_path=pg_catalog, pg_temp:true:true:false:false');

    const rpcOwners = psql(
      'diarine_009',
      `select count(*) from pg_proc p
       join pg_roles r on r.oid = p.proowner
       where p.proname in ('init_user_encryption_keys', 'rotate_password_slot')
         and p.prosecdef = true
         and r.rolname = 'diarine_key_manager';`,
    );
    expect(rpcOwners).toBe('2');

    expect(
      psql(
        'diarine_009',
        `select has_table_privilege('diarine_key_manager', 'public.diary_entries', 'SELECT');`,
      ),
    ).toBe('f');

    // Invalid rollback inside RPC leaves 0 partial history/key rows
    const badBody = JSON.parse(
      buildBody({ uid: userB, seq: 1, pwVer: 1, pwSalt: 's', pwCt: 'c', prevHash: null }),
    );
    badBody.password_slot.kdf_params = { m: 1024, t: 2, p: 1 };
    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userB}';
         select public.init_user_encryption_keys(
           'pk-sign-1', 'argon2id', '{"m":1024,"t":2,"p":1}'::jsonb, 's',
           '{"v":1,"iv":"iv-pw","ciphertext":"c"}'::jsonb,
           'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
           '${JSON.stringify(badBody)}'::jsonb, 'sig-b'
         );`,
      ),
    ).toContain('kdf_params');
    expect(psql('diarine_009', `select count(*) from public.user_encryption_key_history where user_id = '${userB}';`)).toBe('0');

    // Unauthenticated RPC execution fails
    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role anon;
         select public.init_user_encryption_keys(
           'pk-sign-1', 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 's',
           '{"v":1,"iv":"iv-pw","ciphertext":"c"}'::jsonb,
           'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
           '${buildBody({ uid: userA, seq: 1, pwVer: 1, pwSalt: 's', pwCt: 'c', prevHash: null })}'::jsonb, 'sig-a'
         );`,
      ),
    ).toContain('permission denied');

    // Legitimate authenticated initialization on userA
    const body1 = buildBody({ uid: userA, seq: 1, pwVer: 1, pwSalt: 'pw-1', pwCt: 'ct-1', prevHash: null });
    psql(
      'diarine_009',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
       select (public.init_user_encryption_keys(
         'pk-sign-1', 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-1',
         '{"v":1,"iv":"iv-pw","ciphertext":"ct-1"}'::jsonb,
         'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
         '${body1}'::jsonb, 'sig-1'
       )).history_seq;
       commit;`,
    );

    // Legitimate authenticated rotation (1 -> 2) preserves recovery slot
    const body2 = buildBody({ uid: userA, seq: 2, pwVer: 2, pwSalt: 'pw-2', pwCt: 'ct-2', prevHash: 'hash-1' });
    psql(
      'diarine_009',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
       select (public.rotate_password_slot(
         1, 2, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-2',
         '{"v":1,"iv":"iv-pw","ciphertext":"ct-2"}'::jsonb,
         'hash-1', '${body2}'::jsonb, 'sig-2'
       )).history_seq;
       commit;`,
    );
    expect(
      psql(
        'diarine_009',
        `select history_seq || ':' || password_slot_version || ':' || rk_salt || ':' || (wrapped_dmk_rk->>'ciphertext')
         from public.user_encryption_keys where user_id = '${userA}';`,
      ),
    ).toBe('2:2:rk-salt-1:ct-rk-1');

    // Concurrent rotations serialize cleanly (one succeeds -> seq 3, other rejects -> stale history_seq)
    const body3a = buildBody({ uid: userA, seq: 3, pwVer: 3, pwSalt: 'pw-3a', pwCt: 'ct-3a', prevHash: 'hash-2' });
    const body3b = buildBody({ uid: userA, seq: 3, pwVer: 3, pwSalt: 'pw-3b', pwCt: 'ct-3b', prevHash: 'hash-2' });
    const rotSql = (salt: string, ct: string, body: string) => `
      begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
      select (public.rotate_password_slot(
        2, 3, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, '${salt}',
        '{"v":1,"iv":"iv-pw","ciphertext":"${ct}"}'::jsonb,
        'hash-2', '${body}'::jsonb, 'sig-3'
      )).history_seq;
      commit;
    `;
    const [r1, r2] = await Promise.all([
      psqlAsync('diarine_009', rotSql('pw-3a', 'ct-3a', body3a)),
      psqlAsync('diarine_009', rotSql('pw-3b', 'ct-3b', body3b)),
    ]);
    expect([r1, r2].filter((r) => r.status === 0)).toHaveLength(1);
    expect([r1, r2].find((r) => r.status !== 0)!.stderr).toContain('stale history_seq');
  }, 30_000);

  it('4-7. denies all direct authenticated/anon/PUBLIC writes while preserving own-row SELECT, cross-user isolation, and diary_entries triggers', () => {
    const forgedBody = buildBody({
      uid: userA,
      seq: 99,
      pwVer: 99,
      pwSalt: 'evil',
      pwCt: 'evil-ct',
      prevHash: 'fake-hash',
      rkSalt: 'evil-rk',
      rkCt: 'evil-rk-ct',
    });

    // Direct INSERT into user_encryption_key_history denied for authenticated
    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         insert into public.user_encryption_key_history (
           user_id, history_seq, dmk_epoch, password_slot_version, recovery_slot_version,
           pk_sign, prev_pk_sign, prev_record_hash, signed_body, signature, transition_sig_old
         ) values (
           '${userA}', 99, 1, 99, 1, 'pk-sign-1', null, 'fake-hash', '${forgedBody}'::jsonb, 'forged', null
         );`,
      ),
    ).toContain('permission denied');

    // Direct INSERT, UPDATE, DELETE, TRUNCATE on user_encryption_keys denied for authenticated
    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userB}';
         insert into public.user_encryption_keys (
           user_id, history_seq, dmk_epoch, pk_sign, password_slot_version,
           kdf_alg, kdf_params, pw_salt, wrapped_dmk_pw,
           recovery_slot_version, recovery_kdf_alg, rk_salt, wrapped_dmk_rk
         ) values (
           '${userB}', 1, 1, 'pk', 1, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb,
           's', '{"v":1,"iv":"i","ciphertext":"c"}'::jsonb, 1, 'hkdf-sha256-v1', 'r',
           '{"v":1,"iv":"i","ciphertext":"c"}'::jsonb
         );`,
      ),
    ).toContain('permission denied');

    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         update public.user_encryption_keys set rk_salt = 'evil-rk' where user_id = '${userA}';`,
      ),
    ).toContain('permission denied');

    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         delete from public.user_encryption_keys where user_id = '${userA}';`,
      ),
    ).toContain('permission denied');

    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         truncate public.user_encryption_keys;`,
      ),
    ).toContain('permission denied');

    // anon denied on SELECT & writes
    expect(
      psqlExpectFail('diarine_009', `begin; set local role anon; select count(*) from public.user_encryption_keys;`),
    ).toContain('permission denied');

    // Legitimate authenticated SELECT works for owner, and cross-user SELECT returns 0 rows
    const selfSelect = psql(
      'diarine_009',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
       select count(*) || ':' || (select count(*) from public.user_encryption_key_history)
       from public.user_encryption_keys;
       commit;`,
    );
    expect(selfSelect).toBe('1:3');

    const crossSelect = psql(
      'diarine_009',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userB}';
       select count(*) || ':' || (select count(*) from public.user_encryption_key_history)
       from public.user_encryption_keys;
       commit;`,
    );
    expect(crossSelect).toBe('0:0');

    // Encrypted diary entry INSERT under authenticated still succeeds via SELECT on user_encryption_keys
    const entryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    psql(
      'diarine_009',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
       insert into public.diary_entries (
         id, user_id, encryption_version, dmk_epoch, migration_state, migration_tx_id,
         ciphertext, iv, title, content, spoken_language, input_mode, mood_id,
         is_favorite, is_pinned, photo_paths, audio_path, audio_duration_seconds, pending_legacy_media
       ) values (
         '${entryId}', '${userA}', 1, 1, 'encrypted', null,
         'ct-enc', 'iv-enc', null, null, null, null, null,
         false, false, '{}', null, null, '{}'
       );
       commit;`,
    );
    expect(psql('diarine_009', `select count(*) from public.diary_entries where id = '${entryId}';`)).toBe('1');
  }, 30_000);

  it('8. resolves both JWT claim formats cleanly and fails closed for absent, empty, or malformed subjects', () => {
    // 1. Both GUCs missing -> NULL & RPC fails closed
    expect(
      psql(
        'diarine_009',
        `begin; set local role authenticated;
         select coalesce(public.diarine_request_uid()::text, '<null>');
         commit;`,
      ),
    ).toBe('<null>');

    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role authenticated;
         select public.init_user_encryption_keys(
           'pk-sign-1', 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 's',
           '{"v":1,"iv":"iv-pw","ciphertext":"c"}'::jsonb,
           'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
           '${buildBody({ uid: userB, seq: 1, pwVer: 1, pwSalt: 's', pwCt: 'c', prevHash: null })}'::jsonb, 'sig-missing'
         );`,
      ),
    ).toContain('Authentication required');

    // 2. Whitespace/empty request.jwt.claim.sub and malformed subjects fail closed
    const badSubjectsSql = [
      `set local "request.jwt.claim.sub" = '';`,
      `set local "request.jwt.claim.sub" = '   ';`,
      `set local "request.jwt.claim.sub" = 'not-a-uuid'; set local "request.jwt.claims" = '{"sub":"${userB}"}';`,
      `set local "request.jwt.claims" = 'not-json';`,
      `set local "request.jwt.claims" = '[]';`,
      `set local "request.jwt.claims" = '{"role":"authenticated"}';`,
      `set local "request.jwt.claims" = '{"sub":""}';`,
      `set local "request.jwt.claims" = '{"sub":"invalid-uuid"}';`,
    ];
    for (const stmt of badSubjectsSql) {
      expect(
        psql(
          'diarine_009',
          `begin; set local role authenticated; ${stmt}
           select coalesce(public.diarine_request_uid()::text, '<null>');
           commit;`,
        ),
      ).toBe('<null>');
    }

    // anon cannot even execute public.diarine_request_uid()
    expect(
      psqlExpectFail(
        'diarine_009',
        `begin; set local role anon; select public.diarine_request_uid();`,
      ),
    ).toContain('permission denied');

    // 3. Valid request.jwt.claim.sub works
    expect(
      psql(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.diarine_request_uid()::text;
         commit;`,
      ),
    ).toBe(userA);

    // 4. Valid request.jwt.claims JSON object (with request.jwt.claim.sub empty) initializes, rotates, and enforces RLS for userB
    const claimsJson = JSON.stringify({ sub: userB, role: 'authenticated' });
    const bodyB1 = buildBody({ uid: userB, seq: 1, pwVer: 1, pwSalt: 'b-pw-1', pwCt: 'b-ct-1', prevHash: null });
    expect(
      psql(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = ''; set local "request.jwt.claims" = '${claimsJson}';
         select (public.init_user_encryption_keys(
           'pk-sign-1', 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'b-pw-1',
           '{"v":1,"iv":"iv-pw","ciphertext":"b-ct-1"}'::jsonb,
           'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
           '${bodyB1}'::jsonb, 'sig-b-1'
         )).user_id::text;
         commit;`,
      ),
    ).toBe(userB);

    // Cross-user isolation under request.jwt.claims: userB sees only its own key row (seq=1), never userA's
    expect(
      psql(
        'diarine_009',
        `begin; set local role authenticated; set local "request.jwt.claims" = '${claimsJson}';
         select count(*) || ':' || max(history_seq) || ':' || bool_and(user_id = '${userB}'::uuid)
         from public.user_encryption_keys;
         commit;`,
      ),
    ).toBe('1:1:true');
  }, 30_000);
});
