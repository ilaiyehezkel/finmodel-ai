-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — Moat section
--
-- 1. moat_results: per company, the numbers (return on capital, margins,
--    pricing power, reinvestment; code only, from SEC data) and the evidence
--    read from the latest three 10-Ks (quotes checked word for word). One row
--    per company. The nightly pipeline refreshes the numbers when a new 10-K
--    arrives and sets evidence_stale, so the evidence is read again the next
--    time someone opens the page. Only the server, with the secret key
--    (service_role), can read or write it; users get it through
--    /api/valuation/moat, which checks the valuation allowlist.
-- 2. moat_views: each user's own view of a company's competitive advantage
--    (none, narrow or wide for each of the five types, an overall view and a
--    note). Users can read and write only their own rows, and only while
--    they are on the valuation allowlist.
-- Apply AFTER 20261216000000_ai_costs_and_health.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.moat_results (
  cik                integer primary key,
  ticker             text not null check (char_length(ticker) <= 12),
  numbers            jsonb,
  numbers_10k        text check (char_length(numbers_10k) <= 25),   -- 10-K the numbers are current to
  numbers_updated_at timestamptz,
  evidence           jsonb,
  evidence_10k       text check (char_length(evidence_10k) <= 25),  -- latest 10-K read for evidence
  evidence_stale     boolean not null default false,                -- a newer 10-K arrived
  cost_usd           numeric(10, 4),
  updated_at         timestamptz not null default now()
);

alter table public.moat_results enable row level security;
revoke all on public.moat_results from public, anon, authenticated;
grant select, insert, update, delete on public.moat_results to service_role;

create table if not exists public.moat_views (
  user_id     uuid not null references auth.users (id) on delete cascade,
  cik         integer not null,
  ticker      text not null check (char_length(ticker) <= 12),
  types       jsonb not null default '{}'::jsonb
              check (jsonb_typeof(types) = 'object' and pg_column_size(types) <= 2048),
  overall     text check (overall in ('none', 'narrow', 'wide')),
  note        text not null default '' check (char_length(note) <= 4000),
  ten_k_filed date,              -- filing date of the latest 10-K when the view was saved
  updated_at  timestamptz not null default now(),
  primary key (user_id, cik)
);

alter table public.moat_views enable row level security;
revoke all on public.moat_views from public, anon;
grant select, insert, update, delete on public.moat_views to authenticated;
grant select, insert, update, delete on public.moat_views to service_role;

drop policy if exists moat_views_select_own on public.moat_views;
create policy moat_views_select_own on public.moat_views
  for select to authenticated
  using (user_id = (select auth.uid()) and (select public.can_use_valuation()));

drop policy if exists moat_views_insert_own on public.moat_views;
create policy moat_views_insert_own on public.moat_views
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.can_use_valuation()));

drop policy if exists moat_views_update_own on public.moat_views;
create policy moat_views_update_own on public.moat_views
  for update to authenticated
  using (user_id = (select auth.uid()) and (select public.can_use_valuation()))
  with check (user_id = (select auth.uid()) and (select public.can_use_valuation()));

drop policy if exists moat_views_delete_own on public.moat_views;
create policy moat_views_delete_own on public.moat_views
  for delete to authenticated
  using (user_id = (select auth.uid()));
