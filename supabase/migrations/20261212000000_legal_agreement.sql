-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — Terms of Service and Privacy Policy agreement
--   • profiles.terms_version_accepted / privacy_version_accepted: the
--     document versions the user agreed to (null = never agreed)
--   • profiles.legal_accepted_at: when they agreed, set by the database
--   • accept_legal_terms(terms, privacy): the only way to set those three
--     columns. It stamps the time with now(), so a user can't backdate it.
--
-- The current versions live in lib/legal.js. When a version there goes up,
-- users with a lower stored version see the agreement screen again, and the
-- API routes refuse their requests until they agree.
--
-- Users keep UPDATE on the profile columns the app already writes
-- (modes_intro_seen_at, and their name and avatar), but no longer on the
-- whole row, so the agreement columns can only change through the function.
-- Apply AFTER 20261211000000_dividends_and_method_fit.sql.
-- ═══════════════════════════════════════════════════════════════

alter table public.profiles
  add column terms_version_accepted   integer check (terms_version_accepted between 1 and 1000),
  add column privacy_version_accepted integer check (privacy_version_accepted between 1 and 1000),
  add column legal_accepted_at        timestamptz;

-- Column-level update instead of whole-row update.
revoke update on public.profiles from authenticated;
grant update (full_name, avatar_url, modes_intro_seen_at) on public.profiles to authenticated;

create or replace function public.accept_legal_terms(p_terms integer, p_privacy integer)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_at   timestamptz := now();
begin
  if v_user is null then
    raise exception 'not signed in';
  end if;
  if p_terms is null or p_privacy is null
     or p_terms not between 1 and 1000 or p_privacy not between 1 and 1000 then
    raise exception 'invalid document version';
  end if;

  insert into public.profiles (id, terms_version_accepted, privacy_version_accepted, legal_accepted_at)
  values (v_user, p_terms, p_privacy, v_at)
  on conflict (id) do update
    set terms_version_accepted   = excluded.terms_version_accepted,
        privacy_version_accepted = excluded.privacy_version_accepted,
        legal_accepted_at        = excluded.legal_accepted_at;

  return v_at;
end;
$$;

revoke execute on function public.accept_legal_terms(integer, integer) from public, anon;
grant  execute on function public.accept_legal_terms(integer, integer) to authenticated;
