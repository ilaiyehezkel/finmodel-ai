-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — Build / Learn modes
--   • conversations.lesson_state: Learn mode lesson progress, so reopening a
--     conversation continues from the same step
--   • profiles.modes_intro_seen_at: when the user dismissed the popup that
--     explains the two modes (null = not seen yet)
--
-- Conversations keep their existing mode values: 'pro' is shown as Build and
-- 'simple' as Learn.
--
-- No new grants are needed: `authenticated` already has table-level SELECT
-- and UPDATE on both tables (limited to their own rows by Row Level
-- Security), and `service_role` already has SELECT.
-- Apply AFTER 20261205030000_service_role_read_access.sql.
-- ═══════════════════════════════════════════════════════════════

alter table public.conversations
  add column lesson_state jsonb;

alter table public.profiles
  add column modes_intro_seen_at timestamptz;

-- Make sure every existing user has a profile row to store the dismissal in.
-- (New users get one automatically from the on_auth_user_created trigger.)
insert into public.profiles (id, full_name, avatar_url)
select
  u.id,
  coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
  coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture')
from auth.users u
on conflict (id) do nothing;
