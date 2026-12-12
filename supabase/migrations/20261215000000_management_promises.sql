-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — management promise tracker
--
-- 1. management_promises: the tracker's result for one company (promises
--    quoted word for word from SEC filings, their status and evidence), one
--    row per company, replaced when a newer filing arrives and the tracker
--    runs again. Only the server, with the secret key (service_role), can
--    read or write it; users get it through /api/valuation/promises, which
--    checks the valuation allowlist. Per-filing passages and extracted
--    promises are cached in guidance_excerpts (already service-role only).
-- 2. management_views: each user's own notes and view of a company's
--    management (strong, mixed or weak). Users can read and write only their
--    own rows, and only while they are on the valuation allowlist.
-- Apply AFTER 20261214000000_valuation_allowlist.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.management_promises (
  cik              integer primary key,
  ticker           text not null check (char_length(ticker) <= 12),
  latest_accession text check (char_length(latest_accession) <= 25),  -- newest filing read
  result           jsonb not null,
  cost_usd         numeric(10, 4),
  updated_at       timestamptz not null default now()
);

alter table public.management_promises enable row level security;
revoke all on public.management_promises from public, anon, authenticated;
grant select, insert, update, delete on public.management_promises to service_role;

create table if not exists public.management_views (
  user_id       uuid not null references auth.users (id) on delete cascade,
  cik           integer not null,
  ticker        text not null check (char_length(ticker) <= 12),
  view          text check (view in ('strong', 'mixed', 'weak')),
  notes         text not null default '' check (char_length(notes) <= 4000),
  promise_notes jsonb not null default '{}'::jsonb
                check (jsonb_typeof(promise_notes) = 'object' and pg_column_size(promise_notes) <= 32768),
  updated_at    timestamptz not null default now(),
  primary key (user_id, cik)
);

alter table public.management_views enable row level security;
revoke all on public.management_views from public, anon;
grant select, insert, update, delete on public.management_views to authenticated;
grant select, insert, update, delete on public.management_views to service_role;

drop policy if exists management_views_select_own on public.management_views;
create policy management_views_select_own on public.management_views
  for select to authenticated
  using (user_id = (select auth.uid()) and (select public.can_use_valuation()));

drop policy if exists management_views_insert_own on public.management_views;
create policy management_views_insert_own on public.management_views
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.can_use_valuation()));

drop policy if exists management_views_update_own on public.management_views;
create policy management_views_update_own on public.management_views
  for update to authenticated
  using (user_id = (select auth.uid()) and (select public.can_use_valuation()))
  with check (user_id = (select auth.uid()) and (select public.can_use_valuation()));

drop policy if exists management_views_delete_own on public.management_views;
create policy management_views_delete_own on public.management_views
  for delete to authenticated
  using (user_id = (select auth.uid()));
