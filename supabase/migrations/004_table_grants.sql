-- ============================================================================
-- diarine. — 004: Explicit Role Table Grants (Required with RLS)
-- ============================================================================
-- Ensures `authenticated` (and `anon` for reference moods) have PostgreSQL
-- table-level privileges so Row Level Security (RLS) policies can evaluate.
-- Private tables remain inaccessible to `anon`; anonymous community reading
-- continues to go through the anonymized views.
-- ============================================================================

grant usage on schema public to anon, authenticated;

-- Public reference table
grant select on public.moods to anon, authenticated;

-- Authenticated user data (strictly enforced by RLS policies)
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.diary_entries to authenticated;
grant select, insert, update, delete on public.tags to authenticated;
grant select, insert, update, delete on public.entry_tags to authenticated;
grant select, insert, update, delete on public.public_thoughts to authenticated;
grant select, insert, delete on public.comments to authenticated;
grant select, insert, delete on public.reactions to authenticated;
grant select, insert on public.reports to authenticated;
grant select, insert, update, delete on public.voice_recordings to authenticated;

-- Re-affirm view & RPC grants
grant select on public.public_thoughts_feed to anon, authenticated;
grant select on public.thought_comments_feed to anon, authenticated;
grant select on public.public_profiles_view to anon, authenticated;
grant execute on function public.is_username_available(text) to anon, authenticated;
