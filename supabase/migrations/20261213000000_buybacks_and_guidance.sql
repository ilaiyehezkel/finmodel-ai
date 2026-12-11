-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — share buybacks, and cached guidance excerpts
--
-- 1. financials: cash spent on share repurchases
--    (PaymentsForRepurchaseOfCommonStock, else PaymentsForRepurchaseOfEquity)
--    and cash received from issuing shares (ProceedsFromIssuanceOfCommonStock,
--    else ProceedsFromStockOptionsExercised), each with its source filing and
--    XBRL tag like every other value. The weekly refresh fills 10+ years.
-- 2. company_metrics: the last-12-months figures for both.
-- 3. guidance_excerpts: short excerpts from a company's latest earnings
--    release, 10-K/10-Q outlook and news headlines, one row per company per
--    filing (or per day for news). Only the server, with the secret key
--    (service_role), can read or write it: users never see the table
--    directly, so nobody can plant fake guidance.
-- Apply AFTER 20261212000000_legal_agreement.sql.
-- ═══════════════════════════════════════════════════════════════

alter table public.financials
  add column if not exists share_repurchases     double precision,
  add column if not exists share_repurchases_src integer,
  add column if not exists share_repurchases_tag smallint,
  add column if not exists stock_issued          double precision,
  add column if not exists stock_issued_src      integer,
  add column if not exists stock_issued_tag      smallint;

alter table public.company_metrics
  add column if not exists share_repurchases_ttm double precision,
  add column if not exists stock_issued_ttm      double precision;

create table if not exists public.guidance_excerpts (
  cik         integer not null,
  source_key  text    not null check (char_length(source_key) <= 80),  -- accession number, or news:YYYY-MM-DD
  kind        text    not null check (char_length(kind) <= 20),
  source      jsonb   not null,                                          -- { title, url, filed, passages[] } or { empty: true }
  fetched_at  timestamptz not null default now(),
  primary key (cik, source_key)
);

alter table public.guidance_excerpts enable row level security;
revoke all on public.guidance_excerpts from public, anon, authenticated;
grant select, insert, update, delete on public.guidance_excerpts to service_role;
