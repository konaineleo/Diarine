-- ============================================================================
-- diarine. — 002: Safe Username Availability Check RPC
-- ============================================================================
-- Allows the registration form to check if a username is already taken
-- without exposing private profile rows or user emails.
-- ============================================================================

create or replace function public.is_username_available(candidate text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select not exists (
    select 1
    from public.profiles
    where lower(username) = lower(trim(candidate))
  );
$$;

grant execute on function public.is_username_available(text) to anon, authenticated;
