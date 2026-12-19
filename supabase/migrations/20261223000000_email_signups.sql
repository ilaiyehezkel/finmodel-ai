-- ═══════════════════════════════════════════════════════════════
-- Email updates list (the signup form on the home page).
--
-- • email_signups: one row per email address (unique), when it was added,
--   and which page the form was on.
-- • Row level security is on and there are no policies, and the public
--   (anon) and signed-in (authenticated) roles have no grants: nobody can
--   read or write the list from the browser. Rows are added only by the
--   server route app/api/signup/route.js with the secret key, and read only
--   by the admin status page (a count) and scripts/email-signups.mjs.
-- Apply AFTER 20261222000000_ai_hard_ceiling.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.email_signups (
  email      text primary key
             check (email = lower(btrim(email)) and char_length(email) <= 254 and position('@' in email) > 1),
  created_at timestamptz not null default now(),
  source     text not null default '/' check (char_length(source) <= 100)
);

alter table public.email_signups enable row level security;
revoke all on public.email_signups from public, anon, authenticated;
grant select, insert, delete on public.email_signups to service_role;
