-- ============================================================================
-- diarine. — 003: Pinned Diary Entries & Voice Recordings Table
-- ============================================================================
-- Preserves all existing tables and data. Run after 001 & 002.
-- ============================================================================

-- 1. Add pinning support to diary_entries
alter table public.diary_entries
  add column if not exists is_pinned boolean not null default false;

create index if not exists idx_diary_entries_user_pinned
  on public.diary_entries (user_id, is_pinned desc, entry_date desc);

-- 2. Dedicated voice_recordings metadata table linked to private Storage
create table if not exists public.voice_recordings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_id uuid not null references public.diary_entries(id) on delete cascade,
  storage_path text not null,
  mime_type text not null default 'audio/webm',
  duration_seconds integer,
  language_code text not null default 'en-US',
  created_at timestamptz not null default now(),
  unique (entry_id, storage_path)
);

create index if not exists idx_voice_recordings_user_entry
  on public.voice_recordings (user_id, entry_id);

alter table public.voice_recordings enable row level security;

create policy "Owners can view own voice recordings"
  on public.voice_recordings for select
  using (auth.uid() = user_id);

create policy "Owners can insert own voice recordings"
  on public.voice_recordings for insert
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  );

create policy "Owners can update own voice recordings"
  on public.voice_recordings for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Owners can delete own voice recordings"
  on public.voice_recordings for delete
  using (auth.uid() = user_id);
