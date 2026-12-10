-- Dividends (per share declared and total paid, with source filing and XBRL
-- tag like every other value), dividend metrics, and the method fit traits
-- and labels computed by the pipeline from fixed rules.

alter table public.financials
  add column if not exists dividends_per_share     double precision,
  add column if not exists dividends_per_share_src integer,
  add column if not exists dividends_per_share_tag smallint,
  add column if not exists dividends_paid          double precision,
  add column if not exists dividends_paid_src      integer,
  add column if not exists dividends_paid_tag      smallint;

alter table public.company_metrics
  add column if not exists dividends_per_share_ttm double precision,
  add column if not exists dividends_paid_ttm      double precision,
  add column if not exists dividend_yield          double precision,  -- dividends paid ÷ market cap
  add column if not exists payout_ratio            double precision,  -- dividends paid ÷ net income
  add column if not exists dividend_growth_5y      double precision,  -- per share, split-adjusted
  add column if not exists dividend_growth_10y     double precision,
  add column if not exists dividend_history        jsonb,             -- 10 years, annual and quarterly, with sources
  add column if not exists traits                  jsonb,             -- measured traits (lib/valuation/traits.js)
  add column if not exists method_fit              jsonb;             -- labels and reasons (lib/valuation/fit.js)
