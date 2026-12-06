-- ============================================================================
-- diarine. — 005: Optional Diary Entry Translations
-- ============================================================================
-- Preserves original diary_entries permanently. Translations are stored
-- separately and only created/updated via explicit user action.
-- Safe to re-run (idempotent) when matching this schema; fails fast if an
-- outdated/incompatible entry_translations table already exists.
-- ============================================================================

-- 0. Preconditions: require 001_initial_schema.sql and reject outdated existing tables
do $$
declare
  v_missing_cols integer := 0;
begin
  if to_regclass('public.diary_entries') is null then
    raise exception
      'Precondition failed: public.diary_entries does not exist. Run 001_initial_schema.sql first.';
  end if;

  if to_regprocedure('public.set_updated_at()') is null then
    raise exception
      'Precondition failed: function public.set_updated_at() does not exist. Run 001_initial_schema.sql first.';
  end if;

  if to_regclass('public.entry_translations') is not null then
    select count(*)
      into v_missing_cols
      from unnest(array[
        'id',
        'entry_id',
        'user_id',
        'source_language',
        'target_language',
        'source_content_hash',
        'translated_text',
        'provider',
        'created_at',
        'updated_at'
      ]) as req(col)
     where not exists (
       select 1
         from information_schema.columns c
        where c.table_schema = 'public'
          and c.table_name = 'entry_translations'
          and c.column_name = req.col
     );

    if v_missing_cols > 0 then
      raise exception
        'Precondition failed: existing public.entry_translations is missing % expected column(s). Migrate or drop the outdated table first.',
        v_missing_cols;
    end if;

    if not exists (
      select 1
        from pg_constraint
       where conname = 'uq_entry_translations_entry_target'
         and conrelid = 'public.entry_translations'::regclass
    ) then
      raise exception
        'Precondition failed: existing public.entry_translations is missing constraint uq_entry_translations_entry_target.';
    end if;

    if not exists (
      select 1
        from pg_constraint
       where conname = 'fk_entry_translations_entry_owner'
         and conrelid = 'public.entry_translations'::regclass
    ) then
      raise exception
        'Precondition failed: existing public.entry_translations is missing composite foreign key fk_entry_translations_entry_owner.';
    end if;
  end if;
end
$$;

-- 1. Ensure parent composite uniqueness (id, user_id) on diary_entries
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'uq_diary_entries_id_user'
      and conrelid = 'public.diary_entries'::regclass
  ) then
    alter table public.diary_entries
      add constraint uq_diary_entries_id_user unique (id, user_id);
  end if;
end
$$;

-- 2. Create entry_translations table
create table if not exists public.entry_translations (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  source_language text not null,
  target_language text not null check (target_language in ('en', 'hi', 'te', 'ur')),
  source_content_hash text not null,
  translated_text text not null,
  provider text not null default 'groq-translate',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_entry_translations_entry_target unique (entry_id, target_language),
  constraint translation_text_non_empty check (char_length(trim(translated_text)) >= 1),
  constraint fk_entry_translations_entry_owner
    foreign key (entry_id, user_id)
    references public.diary_entries(id, user_id)
    on delete cascade
);

create index if not exists idx_entry_translations_entry_user
  on public.entry_translations (entry_id, user_id);

drop trigger if exists trg_entry_translations_updated_at on public.entry_translations;
create trigger trg_entry_translations_updated_at
  before update on public.entry_translations
  for each row execute function public.set_updated_at();

alter table public.entry_translations enable row level security;

-- 3. Idempotent strict ownership RLS policies
drop policy if exists "Owners can view own entry translations" on public.entry_translations;
create policy "Owners can view own entry translations"
  on public.entry_translations for select
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  );

drop policy if exists "Owners can insert own entry translations" on public.entry_translations;
create policy "Owners can insert own entry translations"
  on public.entry_translations for insert
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  );

drop policy if exists "Owners can update own entry translations" on public.entry_translations;
create policy "Owners can update own entry translations"
  on public.entry_translations for update
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  )
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  );

drop policy if exists "Owners can delete own entry translations" on public.entry_translations;
create policy "Owners can delete own entry translations"
  on public.entry_translations for delete
  using (
    auth.uid() = user_id
    and exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  );

-- 4. Authenticated-only privileges (no anon access; includes UPDATE for UPSERT)
grant select, insert, update, delete on public.entry_translations to authenticated;
