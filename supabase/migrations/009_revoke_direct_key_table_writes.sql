-- ============================================================================
-- diarine. — 009: Revoke Direct Key-Table Writes & Harden Key-Management RPCs
-- ============================================================================
-- Closes MEDIUM-4 by revoking direct INSERT/UPDATE/DELETE/TRUNCATE privileges
-- from PUBLIC, anon, and authenticated on user_encryption_key_history and
-- user_encryption_keys, while converting init_user_encryption_keys and
-- rotate_password_slot to SECURITY DEFINER owned by a dedicated least-privilege
-- NOLOGIN NOBYPASSRLS role (`diarine_key_manager`).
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

  if to_regprocedure('auth.uid()') is null then
    raise exception 'Precondition failed: auth.uid() must exist.';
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

-- Least-privilege schema & helper access for the dedicated RPC owner.
-- Temporarily grant CREATE on schema public so a non-superuser executor can
-- transfer function ownership; CREATE is revoked immediately afterward.
revoke all on schema public from diarine_key_manager;
grant usage, create on schema public to diarine_key_manager;

revoke create on schema public from public, anon, authenticated;

grant usage on schema auth to diarine_key_manager;
grant execute on function auth.uid() to diarine_key_manager;

-- Grant ONLY the minimum key-table privileges required by the two RPCs
revoke all on public.user_encryption_key_history from diarine_key_manager;
revoke all on public.user_encryption_keys from diarine_key_manager;
grant select, insert on public.user_encryption_key_history to diarine_key_manager;
grant select, insert, update on public.user_encryption_keys to diarine_key_manager;

-- ----------------------------------------------------------------------------
-- 2. CONVERT ATOMIC KEY RPCs TO SECURITY DEFINER WITH DEDICATED OWNER
-- ----------------------------------------------------------------------------
alter function public.init_user_encryption_keys(
  text, text, jsonb, text, jsonb, text, text, jsonb, jsonb, text
)
  security definer
  set search_path = public, pg_temp;

alter function public.init_user_encryption_keys(
  text, text, jsonb, text, jsonb, text, text, jsonb, jsonb, text
)
  owner to diarine_key_manager;

alter function public.rotate_password_slot(
  bigint, integer, text, jsonb, text, jsonb, text, jsonb, text
)
  security definer
  set search_path = public, pg_temp;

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
-- 3. REVOKE DIRECT KEY-TABLE WRITES FROM PUBLIC, ANON, AND AUTHENTICATED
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
