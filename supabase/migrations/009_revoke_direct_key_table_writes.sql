-- ============================================================================
-- diarine. — 009: Revoke Direct Key-Table Writes & Harden Key-Management RPCs
-- ============================================================================
-- Closes MEDIUM-4 by revoking direct INSERT/UPDATE/DELETE/TRUNCATE privileges
-- from PUBLIC, anon, and authenticated on user_encryption_key_history and
-- user_encryption_keys, while converting init_user_encryption_keys and
-- rotate_password_slot to SECURITY DEFINER owned by a dedicated least-privilege
-- NOLOGIN NOBYPASSRLS role (`diarine_key_manager`).
--
-- Compatibility with hosted Supabase permissions:
-- On hosted Supabase, the SQL Editor role (`postgres`) does not hold
-- WITH GRANT OPTION on schema `auth` or `auth.uid()`. Therefore, `diarine_key_manager`
-- cannot be granted `USAGE` on `auth` or `EXECUTE` on `auth.uid()` by `postgres`.
-- Instead, this migration provides a hardened SECURITY INVOKER helper
-- `public.diarine_request_uid()` using the exact same PostgREST JWT claim GUCs
-- (`request.jwt.claim.sub` and `request.jwt.claims`), replaces `auth.uid()` calls
-- inside the two key-management RPCs and key-table RLS policies, and keeps all
-- `auth` schema grants untouched.
--
-- Authenticated SELECT access is preserved for client key verification and
-- E2EE write-policy checks. Additive and rerun-safe (idempotent).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 0. PRECONDITIONS
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.user_encryption_key_history') is null
     or to_regclass('public.user_encryption_keys') is null then
    raise exception 'Precondition failed: run 006_e2ee_schema.sql before 009.';
  end if;

  if to_regprocedure('public.init_user_encryption_keys(text,text,jsonb,text,jsonb,text,text,jsonb,jsonb,text)') is null
     or to_regprocedure('public.rotate_password_slot(bigint,integer,text,jsonb,text,jsonb,text,jsonb,text)') is null then
    raise exception 'Precondition failed: run 007_e2ee_atomic_key_operations.sql before 009.';
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 1. DEDICATED LEAST-PRIVILEGE OWNER ROLE (NON-SUPERUSER, NOBYPASSRLS)
-- ----------------------------------------------------------------------------
do $$
declare
  v_rolsuper boolean;
  v_rolbypassrls boolean;
  v_rolcreatedb boolean;
  v_rolcanlogin boolean;
  v_rolcreaterole boolean;
  v_rolinherit boolean;
begin
  if not exists (select 1 from pg_roles where rolname = 'diarine_key_manager') then
    create role diarine_key_manager
      nologin
      nosuperuser
      nocreatedb
      nocreaterole
      noinherit
      nobypassrls;
  else
    select rolsuper, rolbypassrls, rolcreatedb, rolcanlogin, rolcreaterole, rolinherit
      into v_rolsuper, v_rolbypassrls, v_rolcreatedb, v_rolcanlogin, v_rolcreaterole, v_rolinherit
    from pg_roles
    where rolname = 'diarine_key_manager';

    if v_rolsuper or v_rolbypassrls or v_rolcreatedb then
      raise exception
        'Existing role diarine_key_manager must not have SUPERUSER, BYPASSRLS, or CREATEDB privileges';
    end if;

    if v_rolcanlogin or v_rolcreaterole or v_rolinherit then
      alter role diarine_key_manager
        nologin
        nocreaterole
        noinherit;
    end if;
  end if;

  -- Ensure the migration executor holds SET/INHERIT authority on diarine_key_manager
  -- required by PostgreSQL for non-superuser ALTER FUNCTION ... OWNER TO and idempotent reruns.
  if not pg_has_role(current_user, 'diarine_key_manager', 'USAGE')
     or not pg_has_role(current_user, 'diarine_key_manager', 'SET') then
    execute format(
      'grant diarine_key_manager to %I with inherit true, set true',
      current_user
    );
  end if;

  if not pg_has_role(current_user, 'diarine_key_manager', 'SET') then
    raise exception
      'Migration executor % lacks SET ROLE authority on diarine_key_manager',
      current_user;
  end if;
end
$$;

-- Least-privilege schema access for the dedicated RPC owner.
-- Temporarily grant CREATE on schema public so a non-superuser executor can
-- create/replace functions owned by diarine_key_manager; CREATE is revoked immediately afterward.
revoke all on schema public from diarine_key_manager;
grant usage, create on schema public to diarine_key_manager;

revoke create on schema public from public, anon, authenticated;

-- Grant ONLY the minimum key-table privileges required by the two RPCs
revoke all on public.user_encryption_key_history from diarine_key_manager;
revoke all on public.user_encryption_keys from diarine_key_manager;
grant select, insert on public.user_encryption_key_history to diarine_key_manager;
grant select, insert, update on public.user_encryption_keys to diarine_key_manager;

-- ----------------------------------------------------------------------------
-- 2. HARDENED CALLER UID HELPER (SECURITY INVOKER, HOSTED-COMPATIBLE)
-- ----------------------------------------------------------------------------
create or replace function public.diarine_request_uid()
returns uuid
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  v_sub_text    text;
  v_claims_text text;
  v_claims_json pg_catalog.jsonb;
begin
  v_sub_text := nullif(
    pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claim.sub', true)),
    ''
  );
  if v_sub_text is not null then
    return v_sub_text::pg_catalog.uuid;
  end if;

  v_claims_text := nullif(
    pg_catalog.btrim(pg_catalog.current_setting('request.jwt.claims', true)),
    ''
  );
  if v_claims_text is null then
    return null;
  end if;

  v_claims_json := v_claims_text::pg_catalog.jsonb;
  if pg_catalog.jsonb_typeof(v_claims_json) <> 'object' then
    return null;
  end if;

  v_sub_text := nullif(
    pg_catalog.btrim(pg_catalog.jsonb_extract_path_text(v_claims_json, 'sub')),
    ''
  );
  if v_sub_text is null then
    return null;
  end if;

  return v_sub_text::pg_catalog.uuid;
exception
  when others then
    return null;
end;
$$;

alter function public.diarine_request_uid()
  owner to diarine_key_manager;

revoke all on function public.diarine_request_uid() from public, anon;
grant execute on function public.diarine_request_uid() to authenticated, diarine_key_manager;

-- ----------------------------------------------------------------------------
-- 3. CONVERT ATOMIC KEY RPCs TO SECURITY DEFINER WITH DEDICATED OWNER
-- ----------------------------------------------------------------------------
create or replace function public.init_user_encryption_keys(
  p_pk_sign text,
  p_kdf_alg text,
  p_kdf_params jsonb,
  p_pw_salt text,
  p_wrapped_dmk_pw jsonb,
  p_recovery_kdf_alg text,
  p_rk_salt text,
  p_wrapped_dmk_rk jsonb,
  p_signed_body jsonb,
  p_signature text
)
returns public.user_encryption_keys
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := public.diarine_request_uid();
  v_row public.user_encryption_keys%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if p_pk_sign is null or length(trim(p_pk_sign)) = 0
     or p_kdf_alg is distinct from 'argon2id'
     or p_kdf_params is null or jsonb_typeof(p_kdf_params) <> 'object'
     or p_pw_salt is null or length(trim(p_pw_salt)) = 0
     or p_wrapped_dmk_pw is null or jsonb_typeof(p_wrapped_dmk_pw) <> 'object'
     or p_recovery_kdf_alg is distinct from 'hkdf-sha256-v1'
     or p_rk_salt is null or length(trim(p_rk_salt)) = 0
     or p_wrapped_dmk_rk is null or jsonb_typeof(p_wrapped_dmk_rk) <> 'object'
     or p_signed_body is null or jsonb_typeof(p_signed_body) <> 'object'
     or p_signature is null or length(trim(p_signature)) = 0 then
    raise exception 'Missing or invalid encryption key initialization inputs.' using errcode = '22023';
  end if;

  -- Serialize concurrent key initialization attempts for this user even before any row exists
  perform pg_advisory_xact_lock(hashtext('diarine:key-ops'), hashtext(v_uid::text));

  if exists (select 1 from public.user_encryption_keys k where k.user_id = v_uid)
     or exists (select 1 from public.user_encryption_key_history h where h.user_id = v_uid) then
    raise exception 'Encryption keys have already been initialized for this user.'
      using errcode = '23505';
  end if;

  -- Verify signed_body slot contents match explicit scalar/jsonb arguments
  if (p_signed_body->'password_slot'->>'kdf_alg') is distinct from p_kdf_alg
     or (p_signed_body->'password_slot'->>'pw_salt') is distinct from p_pw_salt
     or (p_signed_body->'password_slot'->'kdf_params') is distinct from p_kdf_params
     or (p_signed_body->'password_slot'->'wrapped_dmk_pw') is distinct from p_wrapped_dmk_pw
     or (p_signed_body->'recovery_slot'->>'recovery_kdf_alg') is distinct from p_recovery_kdf_alg
     or (p_signed_body->'recovery_slot'->>'rk_salt') is distinct from p_rk_salt
     or (p_signed_body->'recovery_slot'->'wrapped_dmk_rk') is distinct from p_wrapped_dmk_rk then
    raise exception 'signed_body slot fields do not match supplied wrapper fields.'
      using errcode = '22023';
  end if;

  insert into public.user_encryption_key_history (
    user_id,
    history_seq,
    dmk_epoch,
    password_slot_version,
    recovery_slot_version,
    pk_sign,
    prev_pk_sign,
    prev_record_hash,
    signed_body,
    signature,
    transition_sig_old
  ) values (
    v_uid,
    1,
    1,
    1,
    1,
    p_pk_sign,
    null,
    null,
    p_signed_body,
    p_signature,
    null
  );

  insert into public.user_encryption_keys (
    user_id,
    history_seq,
    dmk_epoch,
    pk_sign,
    password_slot_version,
    kdf_alg,
    kdf_params,
    pw_salt,
    wrapped_dmk_pw,
    recovery_slot_version,
    recovery_kdf_alg,
    rk_salt,
    wrapped_dmk_rk
  ) values (
    v_uid,
    1,
    1,
    p_pk_sign,
    1,
    p_kdf_alg,
    p_kdf_params,
    p_pw_salt,
    p_wrapped_dmk_pw,
    1,
    p_recovery_kdf_alg,
    p_rk_salt,
    p_wrapped_dmk_rk
  )
  returning * into v_row;

  return v_row;
end;
$$;

alter function public.init_user_encryption_keys(
  text, text, jsonb, text, jsonb, text, text, jsonb, jsonb, text
)
  owner to diarine_key_manager;

create or replace function public.rotate_password_slot(
  p_expected_prev_seq bigint,
  p_next_password_slot_version integer,
  p_kdf_alg text,
  p_kdf_params jsonb,
  p_pw_salt text,
  p_wrapped_dmk_pw jsonb,
  p_prev_record_hash text,
  p_signed_body jsonb,
  p_signature text
)
returns public.user_encryption_keys
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := public.diarine_request_uid();
  v_cur      public.user_encryption_keys%rowtype;
  v_next_seq bigint;
  v_updated  public.user_encryption_keys%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if p_expected_prev_seq is null or p_expected_prev_seq < 1
     or p_next_password_slot_version is null or p_next_password_slot_version < 2
     or p_kdf_alg is distinct from 'argon2id'
     or p_kdf_params is null or jsonb_typeof(p_kdf_params) <> 'object'
     or p_pw_salt is null or length(trim(p_pw_salt)) = 0
     or p_wrapped_dmk_pw is null or jsonb_typeof(p_wrapped_dmk_pw) <> 'object'
     or p_prev_record_hash is null or length(trim(p_prev_record_hash)) = 0
     or p_signed_body is null or jsonb_typeof(p_signed_body) <> 'object'
     or p_signature is null or length(trim(p_signature)) = 0 then
    raise exception 'Missing or invalid password rotation inputs.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('diarine:key-ops'), hashtext(v_uid::text));

  select * into v_cur
  from public.user_encryption_keys k
  where k.user_id = v_uid
  for update;

  if not found then
    raise exception 'Encryption keys are not initialized for this user.'
      using errcode = 'P0002';
  end if;

  if v_cur.history_seq <> p_expected_prev_seq then
    raise exception 'Key rotation conflict: stale history_seq (expected %, active %).',
      p_expected_prev_seq, v_cur.history_seq
      using errcode = '40001';
  end if;

  if p_next_password_slot_version <> v_cur.password_slot_version + 1 then
    raise exception 'Invalid next password_slot_version (expected %, got %).',
      v_cur.password_slot_version + 1, p_next_password_slot_version
      using errcode = '22023';
  end if;

  -- Strictly preserve existing recovery-wrapper fields and verify signed_body parity
  if (p_signed_body->>'prev_pk_sign') is not null
     or (p_signed_body->>'prev_record_hash') is distinct from p_prev_record_hash
     or (p_signed_body->'password_slot'->>'kdf_alg') is distinct from p_kdf_alg
     or (p_signed_body->'password_slot'->>'pw_salt') is distinct from p_pw_salt
     or (p_signed_body->'password_slot'->'kdf_params') is distinct from p_kdf_params
     or (p_signed_body->'password_slot'->'wrapped_dmk_pw') is distinct from p_wrapped_dmk_pw
     or (p_signed_body->'recovery_slot'->>'recovery_slot_version') is distinct from v_cur.recovery_slot_version::text
     or (p_signed_body->'recovery_slot'->>'recovery_kdf_alg') is distinct from v_cur.recovery_kdf_alg
     or (p_signed_body->'recovery_slot'->>'rk_salt') is distinct from v_cur.rk_salt
     or (p_signed_body->'recovery_slot'->'wrapped_dmk_rk') is distinct from v_cur.wrapped_dmk_rk then
    raise exception 'Password rotation signed_body violates wrapper parity or alters recovery slot.'
      using errcode = '22023';
  end if;

  v_next_seq := v_cur.history_seq + 1;

  insert into public.user_encryption_key_history (
    user_id,
    history_seq,
    dmk_epoch,
    password_slot_version,
    recovery_slot_version,
    pk_sign,
    prev_pk_sign,
    prev_record_hash,
    signed_body,
    signature,
    transition_sig_old
  ) values (
    v_uid,
    v_next_seq,
    v_cur.dmk_epoch,
    p_next_password_slot_version,
    v_cur.recovery_slot_version,
    v_cur.pk_sign,
    null,
    p_prev_record_hash,
    p_signed_body,
    p_signature,
    null
  );

  update public.user_encryption_keys
  set history_seq           = v_next_seq,
      password_slot_version = p_next_password_slot_version,
      kdf_alg               = p_kdf_alg,
      kdf_params            = p_kdf_params,
      pw_salt               = p_pw_salt,
      wrapped_dmk_pw        = p_wrapped_dmk_pw
  where user_id = v_uid
    and history_seq = p_expected_prev_seq
  returning * into v_updated;

  if not found then
    raise exception 'Key rotation failed due to concurrent update.' using errcode = '40001';
  end if;

  return v_updated;
end;
$$;

alter function public.rotate_password_slot(
  bigint, integer, text, jsonb, text, jsonb, text, jsonb, text
)
  owner to diarine_key_manager;

-- Immediately revoke temporary CREATE privilege, retaining only USAGE on public
revoke create on schema public from diarine_key_manager;

-- Reassert strict RPC execution grants
revoke all on function public.init_user_encryption_keys(
  text, text, jsonb, text, jsonb, text, text, jsonb, jsonb, text
) from public, anon;
grant execute on function public.init_user_encryption_keys(
  text, text, jsonb, text, jsonb, text, text, jsonb, jsonb, text
) to authenticated;

revoke all on function public.rotate_password_slot(
  bigint, integer, text, jsonb, text, jsonb, text, jsonb, text
) from public, anon;
grant execute on function public.rotate_password_slot(
  bigint, integer, text, jsonb, text, jsonb, text, jsonb, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- 4. UPDATE KEY-TABLE RLS POLICIES TO USE public.diarine_request_uid()
-- ----------------------------------------------------------------------------
drop policy if exists "Owners can view own key history" on public.user_encryption_key_history;
create policy "Owners can view own key history"
  on public.user_encryption_key_history for select
  using (public.diarine_request_uid() = user_id);

drop policy if exists "Owners can append own key history" on public.user_encryption_key_history;
create policy "Owners can append own key history"
  on public.user_encryption_key_history for insert
  with check (public.diarine_request_uid() = user_id);

drop policy if exists "Owners can view own encryption keys" on public.user_encryption_keys;
create policy "Owners can view own encryption keys"
  on public.user_encryption_keys for select
  using (public.diarine_request_uid() = user_id);

drop policy if exists "Owners can insert own encryption keys" on public.user_encryption_keys;
create policy "Owners can insert own encryption keys"
  on public.user_encryption_keys for insert
  with check (public.diarine_request_uid() = user_id);

drop policy if exists "Owners can update own encryption keys" on public.user_encryption_keys;
create policy "Owners can update own encryption keys"
  on public.user_encryption_keys for update
  using (public.diarine_request_uid() = user_id)
  with check (public.diarine_request_uid() = user_id);

-- ----------------------------------------------------------------------------
-- 5. REVOKE DIRECT KEY-TABLE WRITES FROM PUBLIC, ANON, AND AUTHENTICATED
-- ----------------------------------------------------------------------------
revoke insert, update, delete, truncate on public.user_encryption_key_history
  from public, anon, authenticated;

revoke insert, update, delete, truncate on public.user_encryption_keys
  from public, anon, authenticated;

-- Preserve legitimate RLS-protected SELECT access for authenticated clients
revoke select on public.user_encryption_key_history from public, anon;
revoke select on public.user_encryption_keys from public, anon;
grant select on public.user_encryption_key_history to authenticated;
grant select on public.user_encryption_keys to authenticated;

commit;
