-- ============================================================================
-- diarine. — 006: Opt-In Client-Side E2EE Schema, Key History & RPCs
-- ============================================================================
-- Additive, rerun-safe (idempotent) migration for opt-in client-side E2EE.
-- Wrapped in a single transaction so any precondition, partial-schema check,
-- or constraint failure rolls back completely.
--
-- Preserves existing plaintext v=0 diary entries/translations for non-E2EE
-- users, keeps moods/profiles/community views operational, and leaves all
-- legacy rows untouched until the user explicitly opts into E2EE.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 0. PRECONDITIONS (Inspect ONLY 001–005 objects before adding 006 columns)
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.diary_entries') is null
     or to_regclass('public.entry_translations') is null
     or to_regclass('public.voice_recordings') is null
     or to_regclass('public.entry_tags') is null
     or to_regclass('public.tags') is null
     or to_regprocedure('public.set_updated_at()') is null then
    raise exception 'Precondition failed: migrations 001 through 005 must be applied before 006.';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'diary_entries'
      and column_name = 'is_pinned'
  ) then
    raise exception 'Precondition failed: diary_entries.is_pinned missing (apply 003_pinned_and_voice_recordings.sql first).';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'uq_entry_translations_entry_target'
      and conrelid = 'public.entry_translations'::regclass
  ) or not exists (
    select 1
    from pg_constraint
    where conname = 'fk_entry_translations_entry_owner'
      and conrelid = 'public.entry_translations'::regclass
  ) then
    raise exception 'Precondition failed: 005_entry_translations constraints missing.';
  end if;

  if not exists (select 1 from storage.buckets where id = 'diary-media') then
    raise exception 'Precondition failed: storage bucket diary-media does not exist.';
  end if;

  -- On initial install (before 006 columns exist), verify pre-existing rows
  -- meet expected v=0 plaintext invariants.
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'diary_entries'
      and column_name = 'encryption_version'
  ) then
    if exists (
      select 1
      from public.diary_entries
      where content is null
         or spoken_language is null
         or input_mode is null
    ) then
      raise exception 'Precondition failed: existing diary_entries contain NULL required plaintext fields.';
    end if;
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'entry_translations'
      and column_name = 'encryption_version'
  ) then
    if exists (
      select 1
      from public.entry_translations
      where target_language is null
         or source_language is null
         or source_content_hash is null
         or translated_text is null
         or char_length(trim(translated_text)) < 1
         or provider is null
    ) then
      raise exception 'Precondition failed: existing entry_translations contain invalid plaintext fields.';
    end if;
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 1. SIGNED, HASH-CHAINED KEY HISTORY & AUTHORITATIVE KEY-WRAPPER TABLES
-- ----------------------------------------------------------------------------
create table if not exists public.user_encryption_key_history (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references auth.users(id) on delete cascade,
  history_seq           bigint not null check (history_seq >= 1),
  dmk_epoch             integer not null check (dmk_epoch >= 1),
  password_slot_version integer not null check (password_slot_version >= 1),
  recovery_slot_version integer not null check (recovery_slot_version >= 1),
  pk_sign               text not null check (length(trim(pk_sign)) > 0),
  prev_pk_sign          text null,
  prev_record_hash      text null,
  signed_body           jsonb not null check (jsonb_typeof(signed_body) = 'object'),
  signature             text not null check (length(trim(signature)) > 0),
  transition_sig_old    text null,
  created_at            timestamptz not null default now(),
  constraint uq_key_history_user_seq unique (user_id, history_seq),
  constraint uq_key_history_composite unique (
    user_id, history_seq, dmk_epoch, pk_sign, password_slot_version, recovery_slot_version
  ),
  constraint chk_key_history_chain_root check (
    (history_seq = 1 and prev_record_hash is null)
    or (
      history_seq > 1
      and prev_record_hash is not null
      and length(trim(prev_record_hash)) > 0
    )
  ),
  constraint chk_key_history_transition_sig check (
    (prev_pk_sign is null and transition_sig_old is null)
    or (
      prev_pk_sign is not null
      and length(trim(prev_pk_sign)) > 0
      and transition_sig_old is not null
      and length(trim(transition_sig_old)) > 0
    )
  ),
  constraint chk_key_history_body_binding check (
    (signed_body->>'user_id') is not null
    and (signed_body->>'user_id') = user_id::text
    and (signed_body->>'history_seq') is not null
    and (signed_body->>'history_seq') = history_seq::text
    and (signed_body->>'dmk_epoch') is not null
    and (signed_body->>'dmk_epoch') = dmk_epoch::text
    and (signed_body->>'pk_sign') is not null
    and (signed_body->>'pk_sign') = pk_sign
    and jsonb_typeof(signed_body->'password_slot') = 'object'
    and (signed_body->'password_slot'->>'password_slot_version') is not null
    and (signed_body->'password_slot'->>'password_slot_version') = password_slot_version::text
    and jsonb_typeof(signed_body->'recovery_slot') = 'object'
    and (signed_body->'recovery_slot'->>'recovery_slot_version') is not null
    and (signed_body->'recovery_slot'->>'recovery_slot_version') = recovery_slot_version::text
  )
);

create table if not exists public.user_encryption_keys (
  user_id               uuid primary key references auth.users(id) on delete cascade,
  history_seq           bigint not null default 1 check (history_seq >= 1),
  dmk_epoch             integer not null default 1 check (dmk_epoch >= 1),
  pk_sign               text not null check (length(trim(pk_sign)) > 0),
  password_slot_version integer not null default 1 check (password_slot_version >= 1),
  kdf_alg               text not null default 'argon2id' check (kdf_alg in ('argon2id')),
  kdf_params            jsonb not null check (
    jsonb_typeof(kdf_params) = 'object'
    and (kdf_params->>'m') is not null
    and (kdf_params->>'t') is not null
    and (kdf_params->>'p') is not null
    and (kdf_params->>'m') ~ '^[0-9]+$'
    and (kdf_params->>'t') ~ '^[0-9]+$'
    and (kdf_params->>'p') ~ '^[0-9]+$'
    and (kdf_params->>'m')::integer between 19456 and 131072
    and (kdf_params->>'t')::integer between 2 and 6
    and (kdf_params->>'p')::integer between 1 and 4
  ),
  pw_salt               text not null check (length(trim(pw_salt)) > 0),
  wrapped_dmk_pw        jsonb not null check (
    jsonb_typeof(wrapped_dmk_pw) = 'object'
    and (wrapped_dmk_pw->>'v') is not null
    and (wrapped_dmk_pw->>'v') = '1'
    and (wrapped_dmk_pw->>'iv') is not null
    and length(trim(wrapped_dmk_pw->>'iv')) > 0
    and (wrapped_dmk_pw->>'ciphertext') is not null
    and length(trim(wrapped_dmk_pw->>'ciphertext')) > 0
  ),
  recovery_slot_version integer not null default 1 check (recovery_slot_version >= 1),
  recovery_kdf_alg      text not null default 'hkdf-sha256-v1' check (recovery_kdf_alg in ('hkdf-sha256-v1')),
  rk_salt               text not null check (length(trim(rk_salt)) > 0),
  wrapped_dmk_rk        jsonb not null check (
    jsonb_typeof(wrapped_dmk_rk) = 'object'
    and (wrapped_dmk_rk->>'v') is not null
    and (wrapped_dmk_rk->>'v') = '1'
    and (wrapped_dmk_rk->>'iv') is not null
    and length(trim(wrapped_dmk_rk->>'iv')) > 0
    and (wrapped_dmk_rk->>'ciphertext') is not null
    and length(trim(wrapped_dmk_rk->>'ciphertext')) > 0
  ),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint fk_user_encryption_keys_history
    foreign key (
      user_id, history_seq, dmk_epoch, pk_sign, password_slot_version, recovery_slot_version
    )
    references public.user_encryption_key_history (
      user_id, history_seq, dmk_epoch, pk_sign, password_slot_version, recovery_slot_version
    )
    deferrable initially deferred
);

-- Verify completeness of key tables in case partial pre-existing tables existed
do $$
declare
  v_missing integer;
begin
  select count(*) into v_missing
  from unnest(array[
    'id', 'user_id', 'history_seq', 'dmk_epoch', 'password_slot_version',
    'recovery_slot_version', 'pk_sign', 'prev_pk_sign', 'prev_record_hash',
    'signed_body', 'signature', 'transition_sig_old', 'created_at'
  ]) as req(col)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'user_encryption_key_history'
      and c.column_name = req.col
  );
  if v_missing > 0 then
    raise exception 'Incomplete existing public.user_encryption_key_history table (% missing column(s)).', v_missing;
  end if;

  select count(*) into v_missing
  from unnest(array[
    'user_id', 'history_seq', 'dmk_epoch', 'pk_sign', 'password_slot_version',
    'kdf_alg', 'kdf_params', 'pw_salt', 'wrapped_dmk_pw', 'recovery_slot_version',
    'recovery_kdf_alg', 'rk_salt', 'wrapped_dmk_rk', 'created_at', 'updated_at'
  ]) as req(col)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'user_encryption_keys'
      and c.column_name = req.col
  );
  if v_missing > 0 then
    raise exception 'Incomplete existing public.user_encryption_keys table (% missing column(s)).', v_missing;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'fk_user_encryption_keys_history'
      and conrelid = 'public.user_encryption_keys'::regclass
  ) then
    raise exception 'Missing composite history foreign key fk_user_encryption_keys_history.';
  end if;
end
$$;

create or replace function public.guard_user_encryption_keys_update()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if new.user_id <> old.user_id then
    raise exception 'user_id is immutable.';
  end if;
  if new.history_seq <> old.history_seq + 1 then
    raise exception 'history_seq must increment strictly by +1 (got % -> %).', old.history_seq, new.history_seq;
  end if;
  if new.dmk_epoch < old.dmk_epoch
     or new.password_slot_version < old.password_slot_version
     or new.recovery_slot_version < old.recovery_slot_version then
    raise exception 'Key epoch and slot versions cannot decrease.';
  end if;
  return new;
end;
$$;

create or replace function public.verify_user_encryption_keys_history_match()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_hist public.user_encryption_key_history%rowtype;
begin
  select * into v_hist
  from public.user_encryption_key_history h
  where h.user_id = new.user_id
    and h.history_seq = new.history_seq;

  if not found then
    raise exception 'Matching signed key history record for seq % does not exist.', new.history_seq;
  end if;

  if (v_hist.signed_body->'password_slot'->>'kdf_alg') is distinct from new.kdf_alg
     or (v_hist.signed_body->'password_slot'->>'pw_salt') is distinct from new.pw_salt
     or (v_hist.signed_body->'password_slot'->'kdf_params') is distinct from new.kdf_params
     or (v_hist.signed_body->'password_slot'->'wrapped_dmk_pw') is distinct from new.wrapped_dmk_pw
     or (v_hist.signed_body->'recovery_slot'->>'recovery_kdf_alg') is distinct from new.recovery_kdf_alg
     or (v_hist.signed_body->'recovery_slot'->>'rk_salt') is distinct from new.rk_salt
     or (v_hist.signed_body->'recovery_slot'->'wrapped_dmk_rk') is distinct from new.wrapped_dmk_rk then
    raise exception 'user_encryption_keys slot payload must match signed history body.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_user_encryption_keys_updated_at on public.user_encryption_keys;
create trigger trg_user_encryption_keys_updated_at
  before update on public.user_encryption_keys
  for each row execute function public.set_updated_at();

drop trigger if exists trg_guard_user_encryption_keys_update on public.user_encryption_keys;
create trigger trg_guard_user_encryption_keys_update
  before update on public.user_encryption_keys
  for each row execute function public.guard_user_encryption_keys_update();

drop trigger if exists trg_verify_user_encryption_keys_history_match on public.user_encryption_keys;
create constraint trigger trg_verify_user_encryption_keys_history_match
  after insert or update on public.user_encryption_keys
  deferrable initially deferred
  for each row execute function public.verify_user_encryption_keys_history_match();

alter table public.user_encryption_key_history enable row level security;
alter table public.user_encryption_keys enable row level security;

drop policy if exists "Owners can view own key history" on public.user_encryption_key_history;
create policy "Owners can view own key history"
  on public.user_encryption_key_history for select
  using (auth.uid() = user_id);

drop policy if exists "Owners can append own key history" on public.user_encryption_key_history;
create policy "Owners can append own key history"
  on public.user_encryption_key_history for insert
  with check (auth.uid() = user_id);

drop policy if exists "Owners can view own encryption keys" on public.user_encryption_keys;
create policy "Owners can view own encryption keys"
  on public.user_encryption_keys for select
  using (auth.uid() = user_id);

drop policy if exists "Owners can insert own encryption keys" on public.user_encryption_keys;
create policy "Owners can insert own encryption keys"
  on public.user_encryption_keys for insert
  with check (auth.uid() = user_id);

drop policy if exists "Owners can update own encryption keys" on public.user_encryption_keys;
create policy "Owners can update own encryption keys"
  on public.user_encryption_keys for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.user_encryption_key_history from public, anon, authenticated;
revoke all on public.user_encryption_keys from public, anon, authenticated;
grant select, insert on public.user_encryption_key_history to authenticated;
grant select, insert, update on public.user_encryption_keys to authenticated;

-- ----------------------------------------------------------------------------
-- 2. STORAGE BUCKET UPDATE FOR ENCRYPTED BINARY MEDIA BLOBS
-- ----------------------------------------------------------------------------
update storage.buckets
set allowed_mime_types = array(
  select distinct unnest(coalesce(allowed_mime_types, '{}') || array['application/octet-stream'])
)
where id = 'diary-media'
  and not ('application/octet-stream' = any(coalesce(allowed_mime_types, '{}')));

-- ----------------------------------------------------------------------------
-- 3. PUBLIC.DIARY_ENTRIES E2EE COLUMNS, CONSTRAINTS & COLUMN PRIVILEGES
-- ----------------------------------------------------------------------------
alter table public.diary_entries
  add column if not exists encryption_version integer not null default 0,
  add column if not exists dmk_epoch integer null,
  add column if not exists migration_state text not null default 'plaintext',
  add column if not exists migration_tx_id uuid null,
  add column if not exists ciphertext text null,
  add column if not exists iv text null,
  add column if not exists pending_legacy_media text[] not null default '{}';

do $$
declare
  col text;
begin
  foreach col in array array['title', 'content', 'spoken_language', 'input_mode', 'audio_duration_seconds'] loop
    if exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'diary_entries'
        and column_name = col
        and is_nullable = 'NO'
    ) then
      execute format('alter table public.diary_entries alter column %I drop not null', col);
    end if;
  end loop;

  if exists (
    select 1
    from public.diary_entries
    where encryption_version is null
       or (encryption_version = 0 and (content is null or spoken_language is null or input_mode is null))
  ) then
    raise exception 'Validation failed after alter: invalid v=0 diary_entries rows detected.';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_diary_entries_encryption_version'
      and conrelid = 'public.diary_entries'::regclass
  ) then
    alter table public.diary_entries
      add constraint chk_diary_entries_encryption_version check (encryption_version in (0, 1));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_diary_entries_dmk_epoch'
      and conrelid = 'public.diary_entries'::regclass
  ) then
    alter table public.diary_entries
      add constraint chk_diary_entries_dmk_epoch check (dmk_epoch is null or dmk_epoch >= 1);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_diary_entries_migration_state'
      and conrelid = 'public.diary_entries'::regclass
  ) then
    alter table public.diary_entries
      add constraint chk_diary_entries_migration_state check (
        migration_state in ('plaintext', 'db_committed_cleanup_pending', 'encrypted')
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_diary_entries_e2ee_consistency'
      and conrelid = 'public.diary_entries'::regclass
  ) then
    alter table public.diary_entries
      add constraint chk_diary_entries_e2ee_consistency check (
        (
          encryption_version = 0
          and migration_state = 'plaintext'
          and dmk_epoch is null
          and migration_tx_id is null
          and content is not null
          and spoken_language is not null
          and input_mode is not null
          and ciphertext is null
          and iv is null
          and cardinality(pending_legacy_media) = 0
        )
        or
        (
          encryption_version >= 1
          and dmk_epoch is not null
          and dmk_epoch >= 1
          and title is null
          and content is null
          and mood_id is null
          and spoken_language is null
          and input_mode is null
          and audio_duration_seconds is null
          and is_favorite = false
          and is_pinned = false
          and ciphertext is not null
          and length(trim(ciphertext)) > 0
          and iv is not null
          and length(trim(iv)) > 0
          and (
            (
              migration_state = 'db_committed_cleanup_pending'
              and migration_tx_id is not null
              and cardinality(pending_legacy_media) > 0
            )
            or
            (
              migration_state = 'encrypted'
              and cardinality(pending_legacy_media) = 0
            )
          )
        )
      );
  end if;
end
$$;

create index if not exists idx_diary_entries_user_pending_cleanup
  on public.diary_entries (user_id, migration_state)
  where migration_state = 'db_committed_cleanup_pending';

-- Restrict UPDATE to user-editable columns only; block direct client updates
-- to encryption_version, dmk_epoch, migration_state, migration_tx_id,
-- pending_legacy_media, and created_at via PostgreSQL RBAC.
revoke update on public.diary_entries from public, anon, authenticated;
grant update (
  id, user_id, title, content, spoken_language, input_mode, mood_id,
  entry_date, is_favorite, is_pinned, photo_paths, audio_path,
  audio_duration_seconds, ciphertext, iv, updated_at
) on public.diary_entries to authenticated;

-- ----------------------------------------------------------------------------
-- 4. PUBLIC.ENTRY_TRANSLATIONS E2EE COLUMNS & TARGET-LANGUAGE PRIVACY
-- ----------------------------------------------------------------------------
alter table public.entry_translations
  add column if not exists encryption_version integer not null default 0,
  add column if not exists dmk_epoch integer null,
  add column if not exists target_language_hmac text null,
  add column if not exists ciphertext text null,
  add column if not exists iv text null;

do $$
declare
  col text;
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'translation_text_non_empty'
      and conrelid = 'public.entry_translations'::regclass
  ) then
    alter table public.entry_translations drop constraint translation_text_non_empty;
  end if;

  foreach col in array array['target_language', 'source_language', 'source_content_hash', 'translated_text', 'provider'] loop
    if exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'entry_translations'
        and column_name = col
        and is_nullable = 'NO'
    ) then
      execute format('alter table public.entry_translations alter column %I drop not null', col);
    end if;
  end loop;

  if exists (
    select 1
    from public.entry_translations
    where encryption_version is null
       or (
         encryption_version = 0
         and (
           target_language is null
           or source_language is null
           or source_content_hash is null
           or translated_text is null
           or char_length(trim(translated_text)) < 1
           or provider is null
         )
       )
  ) then
    raise exception 'Validation failed after alter: invalid v=0 entry_translations rows detected.';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'uq_entry_translations_entry_target_hmac'
      and conrelid = 'public.entry_translations'::regclass
  ) then
    alter table public.entry_translations
      add constraint uq_entry_translations_entry_target_hmac unique (entry_id, target_language_hmac);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_entry_translations_encryption_version'
      and conrelid = 'public.entry_translations'::regclass
  ) then
    alter table public.entry_translations
      add constraint chk_entry_translations_encryption_version check (encryption_version in (0, 1));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_entry_translations_dmk_epoch'
      and conrelid = 'public.entry_translations'::regclass
  ) then
    alter table public.entry_translations
      add constraint chk_entry_translations_dmk_epoch check (dmk_epoch is null or dmk_epoch >= 1);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'chk_entry_translations_e2ee_state'
      and conrelid = 'public.entry_translations'::regclass
  ) then
    alter table public.entry_translations
      add constraint chk_entry_translations_e2ee_state check (
        (
          encryption_version = 0
          and dmk_epoch is null
          and target_language is not null
          and target_language_hmac is null
          and source_language is not null
          and source_content_hash is not null
          and translated_text is not null
          and char_length(trim(translated_text)) >= 1
          and provider is not null
          and ciphertext is null
          and iv is null
        )
        or
        (
          encryption_version >= 1
          and dmk_epoch is not null
          and dmk_epoch >= 1
          and target_language is null
          and target_language_hmac is not null
          and length(trim(target_language_hmac)) > 0
          and source_language is null
          and source_content_hash is null
          and translated_text is null
          and provider is null
          and ciphertext is not null
          and length(trim(ciphertext)) > 0
          and iv is not null
          and length(trim(iv)) > 0
        )
      );
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 5. STATELESS PATH VALIDATOR & SECURITY INVOKER TRIGGERS
-- ----------------------------------------------------------------------------
create or replace function public.assert_user_diary_media_path(
  p_user_id uuid,
  p_path text,
  p_required_prefix text default null
)
returns void
language plpgsql
immutable
security invoker
set search_path = public, storage, pg_temp
as $$
begin
  if p_user_id is null or p_path is null or length(trim(p_path)) = 0 then
    raise exception 'Invalid storage path: empty user or path.';
  end if;
  if left(p_path, 1) = '/' or p_path like '%..%' or p_path ~ '//' then
    raise exception 'Invalid storage path format: %', p_path;
  end if;
  if p_path not like (p_user_id::text || '/%')
     or (storage.foldername(p_path))[1] is distinct from p_user_id::text then
    raise exception 'Cross-user storage path rejected: %', p_path;
  end if;
  if p_required_prefix is not null and p_path not like (p_required_prefix || '%') then
    raise exception 'Storage path outside required namespace: %', p_path;
  end if;
end;
$$;

create or replace function public.guard_diary_entry_insert_state()
returns trigger
language plpgsql
security invoker
set search_path = public, storage, pg_temp
as $$
declare
  v_p text;
begin
  if new.encryption_version = 0 then
    if new.migration_state <> 'plaintext'
       or new.migration_tx_id is not null
       or cardinality(coalesce(new.pending_legacy_media, '{}')) > 0 then
      raise exception 'Plaintext inserts cannot populate migration state fields.';
    end if;
    return new;
  end if;

  if new.migration_state <> 'encrypted'
     or new.migration_tx_id is not null
     or cardinality(coalesce(new.pending_legacy_media, '{}')) > 0 then
    raise exception 'Direct encrypted inserts must start in migration_state = encrypted with NULL migration_tx_id and empty cleanup queue.';
  end if;

  if not exists (
    select 1
    from public.user_encryption_keys k
    where k.user_id = new.user_id
      and k.dmk_epoch = new.dmk_epoch
  ) then
    raise exception 'Encrypted insert requires initialized user_encryption_keys matching dmk_epoch.';
  end if;

  foreach v_p in array coalesce(new.photo_paths, '{}') loop
    perform public.assert_user_diary_media_path(new.user_id, v_p, new.user_id::text || '/enc/' || new.id::text || '/');
  end loop;
  if new.audio_path is not null then
    perform public.assert_user_diary_media_path(new.user_id, new.audio_path, new.user_id::text || '/enc/' || new.id::text || '/');
  end if;

  return new;
end;
$$;

create or replace function public.guard_diary_entry_direct_update()
returns trigger
language plpgsql
security invoker
set search_path = public, storage, pg_temp
as $$
declare
  v_p text;
begin
  if new.id <> old.id or new.user_id <> old.user_id then
    raise exception 'Diary entry id and user_id are immutable.';
  end if;

  if new.encryption_version >= 1
     and current_user not in ('postgres', 'supabase_admin', 'service_role') then
    foreach v_p in array coalesce(new.photo_paths, '{}') loop
      perform public.assert_user_diary_media_path(old.user_id, v_p, old.user_id::text || '/enc/' || old.id::text || '/');
    end loop;
    if new.audio_path is not null then
      perform public.assert_user_diary_media_path(old.user_id, new.audio_path, old.user_id::text || '/enc/' || old.id::text || '/');
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.guard_entry_translation_e2ee_match()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and (new.entry_id <> old.entry_id or new.user_id <> old.user_id) then
    raise exception 'Translation ownership and entry_id are immutable.';
  end if;

  if not exists (
    select 1
    from public.diary_entries d
    where d.id = new.entry_id
      and d.user_id = new.user_id
      and d.encryption_version = new.encryption_version
      and d.dmk_epoch is not distinct from new.dmk_epoch
  ) then
    raise exception 'Translation encryption_version and dmk_epoch must match parent diary entry.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_diary_entry_insert_state on public.diary_entries;
create trigger trg_guard_diary_entry_insert_state
  before insert on public.diary_entries
  for each row execute function public.guard_diary_entry_insert_state();

drop trigger if exists trg_guard_diary_entry_direct_update on public.diary_entries;
create trigger trg_guard_diary_entry_direct_update
  before update on public.diary_entries
  for each row execute function public.guard_diary_entry_direct_update();

drop trigger if exists trg_guard_entry_translation_e2ee_match on public.entry_translations;
create trigger trg_guard_entry_translation_e2ee_match
  before insert or update on public.entry_translations
  for each row execute function public.guard_entry_translation_e2ee_match();

-- ----------------------------------------------------------------------------
-- 6. SECURITY DEFINER MIGRATION & MEDIA-CLEANUP RPCS
-- ----------------------------------------------------------------------------
create or replace function public.migrate_entry_to_e2ee(
  p_entry_id uuid,
  p_tx_id uuid,
  p_dmk_epoch integer,
  p_ciphertext text,
  p_iv text,
  p_new_photo_paths text[],
  p_new_audio_path text,
  p_encrypted_translations jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $$
declare
  v_uid              uuid := auth.uid();
  v_entry            public.diary_entries%rowtype;
  v_active_epoch     integer;
  v_tx_prefix        text;
  v_expected_new     text[];
  v_found_new_count  integer;
  v_ns_obj_count     integer;
  v_legacy_media     text[];
  v_next_state       text;
  v_p                text;
  v_db_trans_count   integer;
  v_arg_trans_count  integer;
  v_distinct_ids     integer;
  v_distinct_langs   integer;
  v_unmatched_count  integer;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;
  if p_entry_id is null or p_tx_id is null then
    raise exception 'p_entry_id and p_tx_id are required.';
  end if;

  select k.dmk_epoch into v_active_epoch
  from public.user_encryption_keys k
  where k.user_id = v_uid
  for share;

  if v_active_epoch is null or v_active_epoch <> p_dmk_epoch then
    raise exception 'DMK epoch mismatch or encryption keys not initialized.';
  end if;

  select * into v_entry
  from public.diary_entries d
  where d.id = p_entry_id
    and d.user_id = v_uid
  for update;

  if not found then
    raise exception 'Diary entry not found or permission denied.';
  end if;

  if v_entry.encryption_version >= 1 or v_entry.migration_state <> 'plaintext' then
    return jsonb_build_object(
      'status', 'already_committed',
      'won_by_self', (v_entry.migration_tx_id = p_tx_id),
      'committed_tx_id', v_entry.migration_tx_id,
      'migration_state', v_entry.migration_state,
      'pending_legacy_media', to_jsonb(v_entry.pending_legacy_media)
    );
  end if;

  -- Validate every supplied new media path under exact transaction namespace
  v_tx_prefix := v_uid::text || '/enc/' || p_entry_id::text || '/' || p_tx_id::text || '/';

  if p_new_photo_paths is not null then
    foreach v_p in array p_new_photo_paths loop
      perform public.assert_user_diary_media_path(v_uid, v_p, v_tx_prefix);
    end loop;
  end if;
  if p_new_audio_path is not null then
    perform public.assert_user_diary_media_path(v_uid, p_new_audio_path, v_tx_prefix);
  end if;

  with raw_new as (
    select u.path from unnest(coalesce(p_new_photo_paths, '{}')) as u(path)
    union all
    select p_new_audio_path where p_new_audio_path is not null
  )
  select coalesce(array_agg(path order by path), '{}') into v_expected_new
  from raw_new;

  if (select count(*) from unnest(v_expected_new)) <> (select count(distinct x) from unnest(v_expected_new) as x) then
    raise exception 'Duplicate path supplied in new encrypted media list.';
  end if;

  -- Verify uploaded objects physically exist in storage.objects (diary-media)
  if cardinality(v_expected_new) > 0 then
    select count(*) into v_found_new_count
    from storage.objects o
    where o.bucket_id = 'diary-media'
      and (storage.foldername(o.name))[1] = v_uid::text
      and o.name = any(v_expected_new);

    if v_found_new_count <> cardinality(v_expected_new) then
      raise exception 'Missing encrypted media upload(s) in diary-media (expected %, found %).',
        cardinality(v_expected_new), v_found_new_count;
    end if;
  end if;

  -- Reject unreferenced objects inside this transaction's upload namespace
  select count(*) into v_ns_obj_count
  from storage.objects o
  where o.bucket_id = 'diary-media'
    and (storage.foldername(o.name))[1] = v_uid::text
    and o.name like (v_tx_prefix || '%');

  if v_ns_obj_count <> cardinality(v_expected_new) then
    raise exception 'Unexpected object count inside transaction namespace % (expected %, found %).',
      v_tx_prefix, cardinality(v_expected_new), v_ns_obj_count;
  end if;

  -- Gather authoritative legacy plaintext paths from DB before overwriting row
  select coalesce(array_agg(distinct s.path order by s.path), '{}') into v_legacy_media
  from (
    select unnest(coalesce(v_entry.photo_paths, '{}')) as path
    union all
    select v_entry.audio_path where v_entry.audio_path is not null
    union all
    select vr.storage_path
    from public.voice_recordings vr
    where vr.entry_id = p_entry_id and vr.user_id = v_uid
  ) s
  where s.path is not null and length(trim(s.path)) > 0;

  foreach v_p in array v_legacy_media loop
    perform public.assert_user_diary_media_path(v_uid, v_p, null);
  end loop;

  if v_legacy_media && v_expected_new then
    raise exception 'New encrypted paths must be disjoint from legacy media paths.';
  end if;

  -- Lock & strictly validate 1-to-1 encrypted translation match (with target_language_hmac)
  perform 1
  from public.entry_translations et
  where et.entry_id = p_entry_id and et.user_id = v_uid
  for update;

  if p_encrypted_translations is null or jsonb_typeof(p_encrypted_translations) <> 'array' then
    raise exception 'p_encrypted_translations must be a JSON array.';
  end if;

  select count(*) into v_db_trans_count
  from public.entry_translations et
  where et.entry_id = p_entry_id
    and et.user_id = v_uid
    and et.encryption_version = 0;

  with parsed as (
    select
      nullif(elem->>'id', '')::uuid as id,
      elem->>'target_language_hmac' as target_language_hmac,
      elem->>'ciphertext' as ciphertext,
      elem->>'iv' as iv
    from jsonb_array_elements(p_encrypted_translations) as elem
  )
  select count(*), count(distinct id), count(distinct target_language_hmac)
    into v_arg_trans_count, v_distinct_ids, v_distinct_langs
  from parsed
  where id is not null
    and target_language_hmac is not null and length(trim(target_language_hmac)) > 0
    and ciphertext is not null and length(trim(ciphertext)) > 0
    and iv is not null and length(trim(iv)) > 0;

  if v_arg_trans_count <> jsonb_array_length(p_encrypted_translations)
     or v_distinct_ids <> v_arg_trans_count
     or v_distinct_langs <> v_arg_trans_count
     or v_arg_trans_count <> v_db_trans_count then
    raise exception 'Encrypted translations payload count, uniqueness, or required fields mismatch.';
  end if;

  with parsed as (
    select (elem->>'id')::uuid as id
    from jsonb_array_elements(p_encrypted_translations) as elem
  )
  select count(*) into v_unmatched_count
  from (
    (select id from public.entry_translations
     where entry_id = p_entry_id and user_id = v_uid and encryption_version = 0
     except
     select id from parsed)
    union all
    (select id from parsed
     except
     select id from public.entry_translations
     where entry_id = p_entry_id and user_id = v_uid and encryption_version = 0)
  ) diff;

  if v_unmatched_count > 0 then
    raise exception 'Encrypted translations do not match existing entry translation rows 1-to-1.';
  end if;

  v_next_state := case
    when cardinality(v_legacy_media) = 0 then 'encrypted'
    else 'db_committed_cleanup_pending'
  end;

  update public.diary_entries
  set encryption_version     = 1,
      dmk_epoch              = p_dmk_epoch,
      migration_state        = v_next_state,
      migration_tx_id        = p_tx_id,
      ciphertext             = p_ciphertext,
      iv                     = p_iv,
      photo_paths            = coalesce(p_new_photo_paths, '{}'),
      audio_path             = p_new_audio_path,
      pending_legacy_media   = v_legacy_media,
      title                  = null,
      content                = null,
      mood_id                = null,
      spoken_language        = null,
      input_mode             = null,
      audio_duration_seconds = null,
      is_favorite            = false,
      is_pinned              = false
  where id = p_entry_id and user_id = v_uid;

  update public.entry_translations et
  set encryption_version   = 1,
      dmk_epoch            = p_dmk_epoch,
      target_language_hmac = p.target_language_hmac,
      ciphertext           = p.ciphertext,
      iv                   = p.iv,
      target_language      = null,
      source_language      = null,
      source_content_hash  = null,
      translated_text      = null,
      provider             = null
  from (
    select
      (elem->>'id')::uuid as id,
      elem->>'target_language_hmac' as target_language_hmac,
      elem->>'ciphertext' as ciphertext,
      elem->>'iv' as iv
    from jsonb_array_elements(p_encrypted_translations) as elem
  ) p
  where et.id = p.id
    and et.entry_id = p_entry_id
    and et.user_id = v_uid
    and et.encryption_version = 0;

  delete from public.entry_tags where entry_id = p_entry_id;
  delete from public.voice_recordings where entry_id = p_entry_id and user_id = v_uid;

  return jsonb_build_object(
    'status', 'committed',
    'won_by_self', true,
    'committed_tx_id', p_tx_id,
    'migration_state', v_next_state,
    'pending_legacy_media', to_jsonb(v_legacy_media)
  );
end;
$$;

create or replace function public.complete_entry_media_cleanup(
  p_entry_id uuid,
  p_tx_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $$
declare
  v_uid        uuid := auth.uid();
  v_entry      public.diary_entries%rowtype;
  v_remaining  text[];
  v_p          text;
  v_next_state text;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;
  if p_entry_id is null or p_tx_id is null then
    raise exception 'p_entry_id and p_tx_id are required.';
  end if;

  select * into v_entry
  from public.diary_entries d
  where d.id = p_entry_id
    and d.user_id = v_uid
  for update;

  if not found then
    raise exception 'Diary entry not found or permission denied.';
  end if;

  if v_entry.migration_tx_id is distinct from p_tx_id then
    raise exception 'Transaction ID mismatch (active tx: %).', v_entry.migration_tx_id;
  end if;

  if v_entry.migration_state = 'encrypted' and cardinality(v_entry.pending_legacy_media) = 0 then
    return jsonb_build_object(
      'completed', true,
      'migration_state', 'encrypted',
      'remaining_paths', '[]'::jsonb
    );
  end if;

  if v_entry.migration_state <> 'db_committed_cleanup_pending' then
    raise exception 'Entry is not awaiting media cleanup (state: %).', v_entry.migration_state;
  end if;

  foreach v_p in array v_entry.pending_legacy_media loop
    perform public.assert_user_diary_media_path(v_uid, v_p, null);
  end loop;

  select coalesce(array_agg(o.name order by o.name), '{}')
    into v_remaining
  from storage.objects o
  where o.bucket_id = 'diary-media'
    and (storage.foldername(o.name))[1] = v_uid::text
    and o.name like (v_uid::text || '/%')
    and o.name = any(v_entry.pending_legacy_media);

  v_next_state := case
    when cardinality(v_remaining) = 0 then 'encrypted'
    else 'db_committed_cleanup_pending'
  end;

  update public.diary_entries
  set pending_legacy_media = v_remaining,
      migration_state      = v_next_state
  where id = p_entry_id and user_id = v_uid;

  return jsonb_build_object(
    'completed', (cardinality(v_remaining) = 0),
    'migration_state', v_next_state,
    'remaining_paths', to_jsonb(v_remaining)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. FUNCTION & TRIGGER GRANTS
-- ----------------------------------------------------------------------------
revoke all on function public.assert_user_diary_media_path(uuid, text, text) from public, anon;
grant execute on function public.assert_user_diary_media_path(uuid, text, text) to authenticated;

revoke all on function public.guard_user_encryption_keys_update() from public, anon, authenticated;
revoke all on function public.verify_user_encryption_keys_history_match() from public, anon, authenticated;
revoke all on function public.guard_diary_entry_insert_state() from public, anon, authenticated;
revoke all on function public.guard_diary_entry_direct_update() from public, anon, authenticated;
revoke all on function public.guard_entry_translation_e2ee_match() from public, anon, authenticated;

revoke all on function public.migrate_entry_to_e2ee(uuid, uuid, integer, text, text, text[], text, jsonb) from public, anon;
grant execute on function public.migrate_entry_to_e2ee(uuid, uuid, integer, text, text, text[], text, jsonb) to authenticated;

revoke all on function public.complete_entry_media_cleanup(uuid, uuid) from public, anon;
grant execute on function public.complete_entry_media_cleanup(uuid, uuid) to authenticated;

commit;
