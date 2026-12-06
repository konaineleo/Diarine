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
let port = 55810;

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

describe.skipIf(!HAS_LOCAL_PG17)('007_e2ee_atomic_key_operations.sql atomic RPCs', () => {
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeAll(async () => {
    clusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diarine-pg17-007-'));
    const dataDir = path.join(clusterDir, 'data');
    const logFile = path.join(clusterDir, 'postgres.log');
    port = 55800 + Math.floor(Math.random() * 190);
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

      psql('postgres', 'create database diarine_007;');
      psql('diarine_007', SHIM_SQL);
      for (const f of [
        '001_initial_schema.sql',
        '002_username_check.sql',
        '003_pinned_and_voice_recordings.sql',
        '004_table_grants.sql',
        '005_entry_translations.sql',
        '006_e2ee_schema.sql',
        '007_e2ee_atomic_key_operations.sql',
      ]) {
        psqlFile('diarine_007', path.join(MIGRATIONS_DIR, f));
      }
      // Verify 007 rerun idempotency
      psqlFile('diarine_007', path.join(MIGRATIONS_DIR, '007_e2ee_atomic_key_operations.sql'));

      psql(
        'diarine_007',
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
    rkVer?: number;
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
        recovery_slot_version: opts.rkVer ?? 1,
        recovery_kdf_alg: 'hkdf-sha256-v1',
        rk_salt: opts.rkSalt ?? 'rk-salt-1',
        wrapped_dmk_rk: { v: 1, iv: 'iv-rk-1', ciphertext: opts.rkCt ?? 'ct-rk-1' },
      },
    });
  }

  it('atomically initializes keys, rolls back failed init, and serializes concurrent initializations', async () => {
    // 1. Pre-check userB: invalid kdf_params fails AFTER history insert -> entire tx rolls back (0 rows left!)
    const badBodyB = buildBody({
      uid: userB,
      seq: 1,
      pwVer: 1,
      pwSalt: 'pw-salt-b',
      pwCt: 'ct-b',
      prevHash: null,
    });
    const parsedBad = JSON.parse(badBodyB);
    parsedBad.password_slot.kdf_params = { m: 1024, t: 2, p: 1 };

    const failMsg = psqlExpectFail(
      'diarine_007',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userB}';
       select public.init_user_encryption_keys(
         'pk-sign-1', 'argon2id', '{"m":1024,"t":2,"p":1}'::jsonb, 'pw-salt-b',
         '{"v":1,"iv":"iv-pw","ciphertext":"ct-b"}'::jsonb,
         'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
         '${JSON.stringify(parsedBad)}'::jsonb, 'sig-b'
       );`,
    );
    expect(failMsg).toContain('kdf_params');
    expect(psql('diarine_007', `select count(*) from public.user_encryption_key_history where user_id = '${userB}';`)).toBe('0');
    expect(psql('diarine_007', `select count(*) from public.user_encryption_keys where user_id = '${userB}';`)).toBe('0');

    // 2. Concurrent initializations on userA: one succeeds, one fails cleanly; exactly 1 history & 1 key row
    const bodyA1 = buildBody({ uid: userA, seq: 1, pwVer: 1, pwSalt: 'pw-salt-1', pwCt: 'ct-1', prevHash: null });
    const bodyA2 = buildBody({ uid: userA, seq: 1, pwVer: 1, pwSalt: 'pw-salt-2', pwCt: 'ct-2', prevHash: null });

    const sqlA = (salt: string, ct: string, body: string) => `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userA}';
      select (public.init_user_encryption_keys(
        'pk-sign-1', 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, '${salt}',
        '{"v":1,"iv":"iv-pw","ciphertext":"${ct}"}'::jsonb,
        'hkdf-sha256-v1', 'rk-salt-1', '{"v":1,"iv":"iv-rk-1","ciphertext":"ct-rk-1"}'::jsonb,
        '${body}'::jsonb, 'sig-1'
      )).history_seq;
      commit;
    `;

    const [res1, res2] = await Promise.all([
      psqlAsync('diarine_007', sqlA('pw-salt-1', 'ct-1', bodyA1)),
      psqlAsync('diarine_007', sqlA('pw-salt-2', 'ct-2', bodyA2)),
    ]);
    const successes = [res1, res2].filter((r) => r.status === 0);
    const failures = [res1, res2].filter((r) => r.status !== 0);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0].stderr).toContain('already been initialized');
    expect(psql('diarine_007', `select count(*) from public.user_encryption_key_history where user_id = '${userA}';`)).toBe('1');
    expect(psql('diarine_007', `select count(*) from public.user_encryption_keys where user_id = '${userA}';`)).toBe('1');
  }, 30_000);

  it('atomically rotates password slot, preserves recovery wrapper, rolls back failures, and rejects stale seq concurrently', async () => {
    // 1. Failed rotation attempting to alter recovery wrapper in signed_body rolls back completely
    const badRkBody = buildBody({
      uid: userA,
      seq: 2,
      pwVer: 2,
      pwSalt: 'pw-salt-2',
      pwCt: 'ct-2',
      prevHash: 'hash-1',
      rkSalt: 'tampered-rk-salt',
    });
    const failRk = psqlExpectFail(
      'diarine_007',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
       select public.rotate_password_slot(
         1, 2, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-salt-2',
         '{"v":1,"iv":"iv-pw","ciphertext":"ct-2"}'::jsonb,
         'hash-1', '${badRkBody}'::jsonb, 'sig-2'
       );`,
    );
    expect(failRk).toContain('alters recovery slot');
    expect(psql('diarine_007', `select history_seq from public.user_encryption_keys where user_id = '${userA}';`)).toBe('1');

    // 2. Successful rotation (1 -> 2) preserves recovery fields identically
    const body2 = buildBody({
      uid: userA,
      seq: 2,
      pwVer: 2,
      pwSalt: 'pw-salt-2',
      pwCt: 'ct-2',
      prevHash: 'hash-1',
    });
    psql(
      'diarine_007',
      `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
       select (public.rotate_password_slot(
         1, 2, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-salt-2',
         '{"v":1,"iv":"iv-pw","ciphertext":"ct-2"}'::jsonb,
         'hash-1', '${body2}'::jsonb, 'sig-2'
       )).history_seq;
       commit;`,
    );
    expect(
      psql(
        'diarine_007',
        `select history_seq || ':' || password_slot_version || ':' || recovery_slot_version || ':' || rk_salt || ':' || (wrapped_dmk_rk->>'ciphertext')
         from public.user_encryption_keys where user_id = '${userA}';`,
      ),
    ).toBe('2:2:1:rk-salt-1:ct-rk-1');

    // 3. Stale expected_prev_seq = 1 rejected safely
    const bodyStale = buildBody({
      uid: userA,
      seq: 2,
      pwVer: 2,
      pwSalt: 'pw-salt-stale',
      pwCt: 'ct-stale',
      prevHash: 'hash-1',
    });
    expect(
      psqlExpectFail(
        'diarine_007',
        `begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userA}';
         select public.rotate_password_slot(
           1, 2, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, 'pw-salt-stale',
           '{"v":1,"iv":"iv-pw","ciphertext":"ct-stale"}'::jsonb,
           'hash-1', '${bodyStale}'::jsonb, 'sig-stale'
         );`,
      ),
    ).toContain('stale history_seq');

    // 4. Concurrent password rotations with expected_prev_seq = 2 -> strictly one wins, other rejects cleanly
    const body3A = buildBody({ uid: userA, seq: 3, pwVer: 3, pwSalt: 'pw-salt-3a', pwCt: 'ct-3a', prevHash: 'hash-2' });
    const body3B = buildBody({ uid: userA, seq: 3, pwVer: 3, pwSalt: 'pw-salt-3b', pwCt: 'ct-3b', prevHash: 'hash-2' });
    const rotSql = (salt: string, ct: string, body: string) => `
      begin;
      set local role authenticated;
      set local "request.jwt.claim.sub" = '${userA}';
      select (public.rotate_password_slot(
        2, 3, 'argon2id', '{"m":32768,"t":2,"p":1}'::jsonb, '${salt}',
        '{"v":1,"iv":"iv-pw","ciphertext":"${ct}"}'::jsonb,
        'hash-2', '${body}'::jsonb, 'sig-3'
      )).history_seq;
      commit;
    `;
    const [r1, r2] = await Promise.all([
      psqlAsync('diarine_007', rotSql('pw-salt-3a', 'ct-3a', body3A)),
      psqlAsync('diarine_007', rotSql('pw-salt-3b', 'ct-3b', body3B)),
    ]);
    expect([r1, r2].filter((r) => r.status === 0)).toHaveLength(1);
    const failedRot = [r1, r2].find((r) => r.status !== 0)!;
    expect(failedRot.stderr).toContain('stale history_seq');
    expect(psql('diarine_007', `select history_seq from public.user_encryption_keys where user_id = '${userA}';`)).toBe('3');
    expect(psql('diarine_007', `select count(*) from public.user_encryption_key_history where user_id = '${userA}';`)).toBe('3');
  }, 30_000);
});
