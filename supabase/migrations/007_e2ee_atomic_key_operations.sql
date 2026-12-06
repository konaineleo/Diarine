-- ============================================================================
-- diarine. — 007: Atomic Key Initialization & Password Rotation RPCs
-- ============================================================================
-- Replaces split two-request client writes to user_encryption_key_history and
-- user_encryption_keys with single-transaction SECURITY INVOKER RPCs.
-- Rerun-safe and strictly scoped to auth.uid() with transaction advisory locks.
-- ============================================================================

begin;

-- 0. Preconditions: verify 006_e2ee_schema tables & constraints exist
do $$
begin
  if to_regclass('public.user_encryption_key_history') is null
     or to_regclass('public.user_encryption_keys') is null then
    raise exception 'Precondition failed: run 006_e2ee_schema.sql before 007.';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'fk_user_encryption_keys_history'
      and conrelid = 'public.user_encryption_keys'::regclass
  ) then
    raise exception 'Precondition failed: fk_user_encryption_keys_history missing from user_encryption_keys.';
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 1. ATOMIC INITIAL KEY SETUP RPC (SECURITY INVOKER)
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
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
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

-- ----------------------------------------------------------------------------
-- 2. ATOMIC PASSWORD SLOT ROTATION RPC (SECURITY INVOKER)
-- ----------------------------------------------------------------------------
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
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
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

-- ----------------------------------------------------------------------------
-- 3. GRANTS (Authenticated execution only; zero anon/public access)
-- ----------------------------------------------------------------------------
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

commit;
