-- ═══════════════════════════════════════════════════════════════
-- Valuation public beta: one switch, and problem reports. Ships OFF.
--
-- Turn the beta on:
--   update public.valuation_settings set beta_open = true, updated_at = now() where id = 1;
-- Turn it off (takes effect on the next request; nothing caches it):
--   update public.valuation_settings set beta_open = false, updated_at = now() where id = 1;
-- The same switch is on /admin/status.
--
-- • valuation_settings: one row with the switch. Service role only.
-- • valuation_beta_open(): is the switch on? Anyone may ask, so the home
--   page can tell visitors the truth. It says nothing else.
-- • valuation_beta_access(): is the switch on AND is this a signed-in user
--   with a confirmed email? The server asks this after can_use_valuation()
--   says no, and then limits the user to S&P 500 companies
--   (lib/valuationAccess.js, lib/sp500.js).
-- • can_use_valuation() is NOT changed. It guards the read policies on the
--   market tables, so beta users still can't read those with the public
--   key: the server reads for them, one company at a time.
-- • management_views and moat_views (a user's own notes): beta users may
--   save and read their own rows while the beta is on. Still own rows only.
-- • problem_reports: "Report a problem" messages. Service role only, and
--   deleted with the account.
-- Apply AFTER 20261227000000_texas_stock_exchange.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.valuation_settings (
  id         integer primary key default 1 check (id = 1),
  beta_open  boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.valuation_settings enable row level security;
revoke all on public.valuation_settings from public, anon, authenticated;
grant select, insert, update, delete on public.valuation_settings to service_role;

insert into public.valuation_settings (id, beta_open) values (1, false) on conflict (id) do nothing;

create or replace function public.valuation_beta_open()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.beta_open from public.valuation_settings s where s.id = 1), false);
$$;
revoke all on function public.valuation_beta_open() from public;
grant execute on function public.valuation_beta_open() to anon, authenticated, service_role;

create or replace function public.valuation_beta_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.valuation_beta_open() and exists (
    select 1
    from auth.users u
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
  );
$$;
revoke all on function public.valuation_beta_access() from public, anon;
grant execute on function public.valuation_beta_access() to authenticated, service_role;

-- A user's own notes: the allowlist, or the beta while it is on.
do $$
declare t text;
begin
  foreach t in array array['management_views', 'moat_views']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (user_id = (select auth.uid()) and ((select public.can_use_valuation()) or (select public.valuation_beta_access())))',
      t || '_select_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (user_id = (select auth.uid()) and ((select public.can_use_valuation()) or (select public.valuation_beta_access())))',
      t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (user_id = (select auth.uid()) and ((select public.can_use_valuation()) or (select public.valuation_beta_access()))) with check (user_id = (select auth.uid()) and ((select public.can_use_valuation()) or (select public.valuation_beta_access())))',
      t || '_update_own', t);
  end loop;
end $$;

create table if not exists public.problem_reports (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  page       text not null check (char_length(page) between 1 and 200),
  ticker     text check (char_length(ticker) between 1 and 20),
  method     text check (char_length(method) between 1 and 40),
  message    text not null check (char_length(message) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists problem_reports_created_idx on public.problem_reports (created_at desc);
create index if not exists problem_reports_user_idx on public.problem_reports (user_id, created_at desc);
alter table public.problem_reports enable row level security;
-- No policies: users write through /api/valuation/report only.
revoke all on public.problem_reports from public, anon, authenticated;
grant select, insert, update, delete on public.problem_reports to service_role;
