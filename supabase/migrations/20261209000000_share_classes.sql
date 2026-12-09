-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — share classes, ADSs and valuation checks
--   • companies.share_classes: every share class from the latest 10-K/10-Q
--     cover page ([{ member, symbol, shares }]), so market cap counts all
--     classes (Alphabet A/B/C, Berkshire A/B, Meta A/B, Visa A/B/C)
--   • companies.ads_ratio: ordinary shares per traded ADS
--   • companies.public_float: from the 10-K cover page, to catch share
--     counts that don't match the traded security
--   • company_metrics.market_cap_detail: how market cap was built (shares
--     and price per class); valuation_flag: why market metrics are empty
-- Apply AFTER 20261208000000_balance_sheet_and_predecessors.sql.
-- Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table public.companies
  add column if not exists share_classes jsonb,
  add column if not exists ads_ratio double precision,
  add column if not exists public_float double precision,
  add column if not exists public_float_as_of date;

alter table public.company_metrics
  add column if not exists market_cap_detail jsonb,
  add column if not exists valuation_flag text;
