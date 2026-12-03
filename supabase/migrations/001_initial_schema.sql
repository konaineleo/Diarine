-- ============================================================================
-- diarine. — Initial PostgreSQL Schema, Views, Indexes, Storage & RLS
-- ============================================================================
-- Run this migration in your Supabase SQL Editor or via `supabase db push`.
-- ============================================================================

-- Extensions
create extension if not exists "pgcrypto";

-- ============================================================================
-- 1. PROFILES
-- ============================================================================
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  display_name text,
  bio text default '',
  avatar_url text,
  preferred_language text not null default 'en-US',
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint username_format check (char_length(username) >= 2 and char_length(username) <= 32)
);

create index if not exists idx_profiles_username on public.profiles (lower(username));

-- ============================================================================
-- 2. MOODS (Seeded Reference Table)
-- ============================================================================
create table if not exists public.moods (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  label text not null,
  color_hex text not null,
  accent_hex text not null,
  description text not null,
  sort_order integer not null default 0
);

insert into public.moods (slug, label, color_hex, accent_hex, description, sort_order)
values
  ('happy', 'Happy', '#F3DFC1', '#B5844C', 'Light, warm, and smiling gently.', 1),
  ('peaceful', 'Peaceful', '#DCE8E1', '#5D8570', 'Quiet breath and steady calm.', 2),
  ('grateful', 'Grateful', '#E9DDD0', '#8E6D53', 'Holding onto something tender and good.', 3),
  ('hopeful', 'Hopeful', '#DFD7EB', '#7D6A9C', 'Looking softly toward what comes next.', 4),
  ('excited', 'Excited', '#F1D4CF', '#B66A61', 'Restless sparks of anticipation.', 5),
  ('confused', 'Confused', '#E4DFDA', '#7D726B', 'Thoughts still finding their shape.', 6),
  ('anxious', 'Anxious', '#DED6E3', '#7A6482', 'Carrying a flutter of worry.', 7),
  ('sad', 'Sad', '#D8DEE6', '#5F7188', 'Heavy rain and quiet ache.', 8),
  ('lonely', 'Lonely', '#DFD8DC', '#7D6973', 'Missing closeness or a familiar voice.', 9),
  ('angry', 'Angry', '#E6C8C4', '#9A544E', 'Heat that needed a safe place to land.', 10)
on conflict (slug) do update set
  label = excluded.label,
  color_hex = excluded.color_hex,
  accent_hex = excluded.accent_hex,
  description = excluded.description,
  sort_order = excluded.sort_order;

-- ============================================================================
-- 3. DIARY ENTRIES (Strictly Private by Default)
-- ============================================================================
create table if not exists public.diary_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text,
  content text not null,
  spoken_language text not null default 'en-US',
  input_mode text not null default 'voice' check (input_mode in ('voice', 'text')),
  mood_id uuid references public.moods(id) on delete set null,
  entry_date timestamptz not null default now(),
  is_favorite boolean not null default false,
  photo_paths text[] not null default '{}',
  audio_path text,
  audio_duration_seconds integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_diary_entries_user_date on public.diary_entries (user_id, entry_date desc);
create index if not exists idx_diary_entries_user_mood on public.diary_entries (user_id, mood_id);
create index if not exists idx_diary_entries_user_fav on public.diary_entries (user_id, is_favorite) where is_favorite = true;

-- ============================================================================
-- 4. TAGS & ENTRY_TAGS
-- ============================================================================
create table if not exists public.tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create index if not exists idx_tags_user on public.tags (user_id, name);

create table if not exists public.entry_tags (
  entry_id uuid not null references public.diary_entries(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  primary key (entry_id, tag_id)
);

create index if not exists idx_entry_tags_tag on public.entry_tags (tag_id);

-- ============================================================================
-- 5. PUBLIC THOUGHTS ("Little Thoughts" Community)
-- ============================================================================
create table if not exists public.public_thoughts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_entry_id uuid references public.diary_entries(id) on delete set null,
  content text not null,
  category text not null check (
    category in (
      'Life',
      'Friendship',
      'Love',
      'Growth',
      'Memories',
      'Dreams',
      'Random Thoughts',
      'Poetry',
      'Gratitude'
    )
  ),
  visibility text not null check (visibility in ('anonymous', 'public')),
  language text not null default 'en-US',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint thought_content_length check (char_length(trim(content)) >= 1 and char_length(content) <= 2000)
);

create index if not exists idx_public_thoughts_created on public.public_thoughts (created_at desc);
create index if not exists idx_public_thoughts_category on public.public_thoughts (category, created_at desc);
create index if not exists idx_public_thoughts_user on public.public_thoughts (user_id, created_at desc);

-- ============================================================================
-- 6. COMMENTS
-- ============================================================================
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  thought_id uuid not null references public.public_thoughts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  content text not null,
  is_anonymous boolean not null default false,
  created_at timestamptz not null default now(),
  constraint comment_length check (char_length(trim(content)) >= 1 and char_length(content) <= 800)
);

create index if not exists idx_comments_thought on public.comments (thought_id, created_at asc);

-- ============================================================================
-- 7. REACTIONS
-- ============================================================================
create table if not exists public.reactions (
  id uuid primary key default gen_random_uuid(),
  thought_id uuid not null references public.public_thoughts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  reaction_type text not null default 'heart' check (reaction_type in ('heart', 'warmth', 'resonance')),
  created_at timestamptz not null default now(),
  unique (thought_id, user_id, reaction_type)
);

create index if not exists idx_reactions_thought on public.reactions (thought_id);

-- ============================================================================
-- 8. REPORTS
-- ============================================================================
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  thought_id uuid not null references public.public_thoughts(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason text not null,
  details text,
  created_at timestamptz not null default now(),
  unique (thought_id, reporter_id)
);

-- ============================================================================
-- 9. TRIGGERS (updated_at + auto profile creation on auth.users)
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_diary_entries_updated_at on public.diary_entries;
create trigger trg_diary_entries_updated_at
  before update on public.diary_entries
  for each row execute function public.set_updated_at();

drop trigger if exists trg_public_thoughts_updated_at on public.public_thoughts;
create trigger trg_public_thoughts_updated_at
  before update on public.public_thoughts
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  raw_username text;
  final_username text;
  suffix text;
begin
  raw_username := coalesce(
    nullif(trim(new.raw_user_meta_data->>'username'), ''),
    split_part(coalesce(new.email, 'soul'), '@', 1)
  );
  raw_username := regexp_replace(lower(raw_username), '[^a-z0-9_]', '', 'g');
  if char_length(raw_username) < 2 then
    raw_username := 'soul';
  end if;
  raw_username := left(raw_username, 24);

  final_username := raw_username;
  if exists (select 1 from public.profiles where lower(username) = lower(final_username)) then
    suffix := substr(replace(new.id::text, '-', ''), 1, 5);
    final_username := left(raw_username, 20) || '_' || suffix;
  end if;

  insert into public.profiles (id, username, display_name, preferred_language)
  values (
    new.id,
    final_username,
    coalesce(nullif(trim(new.raw_user_meta_data->>'display_name'), ''), final_username),
    coalesce(nullif(trim(new.raw_user_meta_data->>'preferred_language'), ''), 'en-US')
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- 10. SAFE ANONYMIZED COMMUNITY VIEWS
-- ============================================================================
-- These views project ONLY safe fields. Anonymous posts and anonymous comments
-- NEVER expose user_id, source_entry_id, or author identity to other users.

create or replace view public.public_thoughts_feed as
select
  pt.id,
  pt.content,
  pt.category,
  pt.visibility,
  pt.language,
  pt.created_at,
  case when pt.visibility = 'public' then p.username else null end as author_username,
  case when pt.visibility = 'public' then p.display_name else null end as author_display_name,
  case when pt.visibility = 'public' then p.avatar_url else null end as author_avatar_url,
  case when pt.visibility = 'public' and coalesce(p.is_public, false) = true then true else false end as author_profile_public,
  (pt.user_id = auth.uid()) as is_owner,
  (select count(*)::int from public.reactions r where r.thought_id = pt.id) as reaction_count,
  (select count(*)::int from public.comments c where c.thought_id = pt.id) as comment_count,
  exists (
    select 1 from public.reactions r
    where r.thought_id = pt.id and r.user_id = auth.uid()
  ) as has_reacted
from public.public_thoughts pt
left join public.profiles p on p.id = pt.user_id
where pt.visibility in ('public', 'anonymous');

create or replace view public.thought_comments_feed as
select
  c.id,
  c.thought_id,
  c.content,
  c.is_anonymous,
  c.created_at,
  case when c.is_anonymous = false then p.username else null end as author_username,
  case when c.is_anonymous = false then p.avatar_url else null end as author_avatar_url,
  (c.user_id = auth.uid()) as is_owner
from public.comments c
left join public.profiles p on p.id = c.user_id;

create or replace view public.public_profiles_view as
select
  id,
  username,
  display_name,
  bio,
  avatar_url,
  preferred_language,
  created_at
from public.profiles
where is_public = true;

grant select on public.public_thoughts_feed to anon, authenticated;
grant select on public.thought_comments_feed to anon, authenticated;
grant select on public.public_profiles_view to anon, authenticated;

-- ============================================================================
-- 11. ROW LEVEL SECURITY (RLS)
-- ============================================================================
alter table public.profiles enable row level security;
alter table public.moods enable row level security;
alter table public.diary_entries enable row level security;
alter table public.tags enable row level security;
alter table public.entry_tags enable row level security;
alter table public.public_thoughts enable row level security;
alter table public.comments enable row level security;
alter table public.reactions enable row level security;
alter table public.reports enable row level security;

-- PROFILES
create policy "Users can view own profile or public profiles"
  on public.profiles for select
  using (auth.uid() = id or is_public = true);

create policy "Users can insert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

create policy "Users can update own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- MOODS
create policy "Moods are readable by everyone"
  on public.moods for select
  using (true);

-- DIARY ENTRIES (Strictly private to owner)
create policy "Owners can view own diary entries"
  on public.diary_entries for select
  using (auth.uid() = user_id);

create policy "Owners can insert own diary entries"
  on public.diary_entries for insert
  with check (auth.uid() = user_id);

create policy "Owners can update own diary entries"
  on public.diary_entries for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Owners can delete own diary entries"
  on public.diary_entries for delete
  using (auth.uid() = user_id);

-- TAGS
create policy "Owners can manage own tags"
  on public.tags for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ENTRY TAGS
create policy "Owners can manage entry tags for own entries"
  on public.entry_tags for all
  using (
    exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.diary_entries d
      where d.id = entry_id and d.user_id = auth.uid()
    )
  );

-- PUBLIC THOUGHTS (Direct table access restricted to owner; community reads via public_thoughts_feed view)
create policy "Owners can select own public thoughts"
  on public.public_thoughts for select
  using (auth.uid() = user_id);

create policy "Authenticated users can publish own thoughts"
  on public.public_thoughts for insert
  with check (
    auth.uid() = user_id
    and (
      source_entry_id is null
      or exists (
        select 1 from public.diary_entries d
        where d.id = source_entry_id and d.user_id = auth.uid()
      )
    )
  );

create policy "Owners can update own public thoughts"
  on public.public_thoughts for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Owners can delete own public thoughts"
  on public.public_thoughts for delete
  using (auth.uid() = user_id);

-- COMMENTS (Direct table SELECT restricted to owner; community reads via thought_comments_feed view)
create policy "Owners can view own comments directly"
  on public.comments for select
  using (auth.uid() = user_id);

create policy "Authenticated users can create comments"
  on public.comments for insert
  with check (auth.uid() = user_id);

create policy "Owners can delete own comments"
  on public.comments for delete
  using (auth.uid() = user_id);

-- REACTIONS
create policy "Users can view own reactions"
  on public.reactions for select
  using (auth.uid() = user_id);

create policy "Authenticated users can add reactions"
  on public.reactions for insert
  with check (auth.uid() = user_id);

create policy "Users can remove own reactions"
  on public.reactions for delete
  using (auth.uid() = user_id);

-- REPORTS
create policy "Users can view own reports"
  on public.reports for select
  using (auth.uid() = reporter_id);

create policy "Authenticated users can file reports"
  on public.reports for insert
  with check (auth.uid() = reporter_id);

-- ============================================================================
-- 12. STORAGE BUCKETS & ACCESS POLICIES
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'diary-media',
    'diary-media',
    false,
    15728640, -- 15MB
    array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav']
  ),
  (
    'avatars',
    'avatars',
    true,
    5242880, -- 5MB
    array['image/jpeg', 'image/png', 'image/webp']
  )
on conflict (id) do nothing;

-- Private diary media: strictly scoped to folder `{user_id}/...`
create policy "Users can read own diary media"
  on storage.objects for select
  using (
    bucket_id = 'diary-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Users can upload own diary media"
  on storage.objects for insert
  with check (
    bucket_id = 'diary-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Users can update own diary media"
  on storage.objects for update
  using (
    bucket_id = 'diary-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Users can delete own diary media"
  on storage.objects for delete
  using (
    bucket_id = 'diary-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Avatars: public read, owner write
create policy "Avatars are publicly readable"
  on storage.objects for select
  using (bucket_id = 'avatars');

create policy "Users can upload own avatar"
  on storage.objects for insert
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Users can update own avatar"
  on storage.objects for update
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Users can delete own avatar"
  on storage.objects for delete
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
