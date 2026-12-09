-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — market data fixes
--   • company_metrics records which balance sheet (the most recent 10-Q or
--     10-K) and which shares outstanding figure valuation used.
--   • companies records predecessor companies whose history was combined
--     with theirs (e.g. ExxonMobil Holdings Corp ← Exxon Mobil Corp).
-- Apply AFTER 20261207000000_market_data.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table public.company_metrics
  add column if not exists balance_sheet_date date,       -- date of the cash, debt and equity used
  add column if not exists shares_outstanding double precision,
  add column if not exists shares_as_of date;

alter table public.companies
  add column if not exists predecessor_ciks integer[],    -- combined into this company's history
  add column if not exists predecessor_source text
    check (predecessor_source in ('manual', 'detected'));
