-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — Phase 2: market data pipeline
--
-- Tables for the company universe, SEC filings, XBRL financials, prices,
-- derived metrics, sector/industry statistics and pipeline run logs.
--
-- Access: Row Level Security is on for every table. Signed-in users can read;
-- only the server (the secret key, role service_role) can write. Signed-out
-- visitors get nothing.
--
-- Size: financial values are stored one row per company and period, with
-- three compact columns per item (value, source filing id, XBRL tag id)
-- instead of repeating accession numbers and tag names.
-- Apply AFTER 20261206000000_learn_mode.sql.
-- ═══════════════════════════════════════════════════════════════

-- ── Lookups ─────────────────────────────────────────────────────

-- Every filing a value came from (plus recent 8-Ks seen by the nightly run).
create table public.filings (
  id          integer generated always as identity primary key,
  accession   text not null unique,       -- e.g. 0000320193-24-000123
  cik         integer not null,
  form        text not null,              -- 10-K, 10-Q, 10-K/A, 8-K, ...
  filed       date not null,
  report_date date                        -- period of report, when known
);
create index filings_cik_filed_idx on public.filings (cik, filed desc);

-- XBRL tag names, e.g. RevenueFromContractWithCustomerExcludingAssessedTax,
-- or "+"-joined tags for total debt.
create table public.xbrl_tags (
  id   smallint generated always as identity primary key,
  name text not null unique
);

-- ── Companies ───────────────────────────────────────────────────

create table public.companies (
  cik               integer primary key,
  ticker            text not null unique,
  name              text not null,
  exchange          text not null check (exchange in ('NYSE', 'Nasdaq')),
  sic               smallint,
  industry          text not null,
  sector            text not null,
  fiscal_year_end   char(4),                -- MMDD, e.g. 0928
  is_financial      boolean not null default false,  -- banks, lenders, insurers
  last_10k_filed    date,
  last_10q_filed    date,
  last_period_end   date,                   -- period of the latest 10-K/10-Q
  next_filing_due   date,
  filing_overdue    boolean not null default false,
  shares_outstanding double precision,      -- latest cover-page count (all classes)
  shares_as_of      date,
  shares_src        integer,                -- filings.id
  shares_tag        smallint,               -- xbrl_tags.id
  updated_at        timestamptz not null default now()
);
create index companies_industry_idx on public.companies (industry);
create index companies_sector_idx on public.companies (sector);

-- ── Financials ──────────────────────────────────────────────────
-- One row per company and period: fiscal years (FY), quarters (Q) and
-- trailing twelve months (TTM). For each item: the value (USD, USD per share
-- for EPS, or shares), the filing it came from (<item>_src → filings.id) and
-- the XBRL tag used (<item>_tag → xbrl_tags.id). A null value means the item
-- wasn't reported; it is never estimated. `derived` lists items that were
-- calculated (e.g. Q4 = FY − Q1 − Q2 − Q3) and how.

create table public.financials (
  cik            integer not null references public.companies (cik) on delete cascade,
  period_type    text not null check (period_type in ('FY', 'Q', 'TTM')),
  period_end     date not null,
  fiscal_year    smallint,
  fiscal_quarter smallint check (fiscal_quarter between 1 and 4),
  revenue                double precision, revenue_src integer, revenue_tag smallint,
  gross_profit           double precision, gross_profit_src integer, gross_profit_tag smallint,
  operating_income       double precision, operating_income_src integer, operating_income_tag smallint,
  net_income             double precision, net_income_src integer, net_income_tag smallint,
  eps_diluted            double precision, eps_diluted_src integer, eps_diluted_tag smallint,
  d_and_a                double precision, d_and_a_src integer, d_and_a_tag smallint,
  capex                  double precision, capex_src integer, capex_tag smallint,
  operating_cash_flow    double precision, operating_cash_flow_src integer, operating_cash_flow_tag smallint,
  cash                   double precision, cash_src integer, cash_tag smallint,
  total_debt             double precision, total_debt_src integer, total_debt_tag smallint,
  total_equity           double precision, total_equity_src integer, total_equity_tag smallint,
  total_assets           double precision, total_assets_src integer, total_assets_tag smallint,
  shares_diluted         double precision, shares_diluted_src integer, shares_diluted_tag smallint,
  shares_basic           double precision, shares_basic_src integer, shares_basic_tag smallint,
  shares_outstanding     double precision, shares_outstanding_src integer, shares_outstanding_tag smallint,
  interest_expense       double precision, interest_expense_src integer, interest_expense_tag smallint,
  income_tax             double precision, income_tax_src integer, income_tax_tag smallint,
  derived        jsonb,
  primary key (cik, period_type, period_end)
);

-- ── Prices and metrics ──────────────────────────────────────────

create table public.prices (
  cik         integer primary key references public.companies (cik) on delete cascade,
  price       double precision not null,
  price_time  timestamptz not null,       -- time of the quote, from Finnhub
  fetched_at  timestamptz not null default now(),
  is_stale    boolean not null default false  -- older than 2 trading days
);

-- Latest derived metrics per company (formulas: docs/market-data.md).
create table public.company_metrics (
  cik                  integer primary key references public.companies (cik) on delete cascade,
  period_end           date,              -- TTM period end
  fy_end               date,              -- latest fiscal year end (revenue growth)
  revenue_ttm          double precision,
  gross_profit_ttm     double precision,
  operating_income_ttm double precision,
  net_income_ttm       double precision,
  eps_ttm              double precision,
  ebitda_ttm           double precision,
  fcf_ttm              double precision,
  cash                 double precision,
  total_debt           double precision,
  total_equity         double precision,
  gross_margin         double precision,
  operating_margin     double precision,
  net_margin           double precision,
  roic                 double precision,
  revenue_growth       double precision,
  price                double precision,
  price_time           timestamptz,
  market_cap           double precision,
  enterprise_value     double precision,
  pe                   double precision,
  ev_ebitda            double precision,
  ev_sales             double precision,
  updated_at           timestamptz not null default now()
);

-- 25th percentile, median and 75th percentile per industry and sector.
-- `n` = companies with valid data that went into the numbers.
create table public.sector_stats (
  level       text not null check (level in ('industry', 'sector')),
  group_name  text not null,
  metric      text not null,
  p25         double precision not null,
  median      double precision not null,
  p75         double precision not null,
  n           integer not null,
  computed_at timestamptz not null default now(),
  primary key (level, group_name, metric)
);

-- ── Pipeline runs ───────────────────────────────────────────────

create table public.pipeline_runs (
  id                bigint generated always as identity primary key,
  kind              text not null,         -- nightly, weekly, sample
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  status            text not null default 'running' check (status in ('running', 'succeeded', 'partial', 'failed')),
  companies_updated integer not null default 0,
  error_count       integer not null default 0,
  errors            jsonb,                 -- first 100 errors
  details           jsonb
);
create index pipeline_runs_kind_started_idx on public.pipeline_runs (kind, started_at desc);

-- ── Access ──────────────────────────────────────────────────────

do $$
declare t text;
begin
  foreach t in array array['filings', 'xbrl_tags', 'companies', 'financials', 'prices',
                           'company_metrics', 'sector_stats', 'pipeline_runs']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_read', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

grant usage, select on sequence public.filings_id_seq, public.xbrl_tags_id_seq, public.pipeline_runs_id_seq to service_role;
