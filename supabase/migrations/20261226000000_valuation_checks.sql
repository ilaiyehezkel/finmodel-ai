-- ═══════════════════════════════════════════════════════════════
-- Valuation checks (docs/valuation.md, "Checks and red flags").
--
-- • companies.shares_10k: the latest 10-K cover-page share count.
-- • financials / company_metrics.dividends_payable: dividends declared but
--   not yet paid at the balance sheet date (XBRL DividendsPayable…). The
--   cash to pay them is still in cash; valuation subtracts it. Until this
--   migration is applied the pipeline leaves the column out of its writes.
-- • second_source_snapshots: one saved financials.dev answer per company and
--   filing (latest twelve months and balance sheet), or per few days for the
--   dividend list, so the free plan's 250 calls a day are spent once per new
--   filing. Also counts the calls made each day.
-- • valuation_flags: every red flag raised when a company is opened (input
--   missing or impossible, second source disagrees, share count off, value
--   far from the price), shown on /admin/status.
-- • Row level security on, no policies, service role only: users never read
--   these tables directly. financials.dev's terms don't allow passing their
--   data on through our own API or dataset.
-- Apply AFTER 20261225000000_server_only_finnhub_and_company_views.sql.
-- Then refresh the companies: npm run pipeline:sample -- --tickers COST,...
-- (or wait for the weekly run) to fill dividends_payable.
-- ═══════════════════════════════════════════════════════════════

alter table public.financials
  add column if not exists dividends_payable     double precision,
  add column if not exists dividends_payable_src integer,
  add column if not exists dividends_payable_tag smallint;

alter table public.company_metrics
  add column if not exists dividends_payable double precision;

-- The latest 10-K's cover-page share count (all classes, as reported), to
-- check the count in use against it.
alter table public.companies
  add column if not exists shares_10k       double precision,
  add column if not exists shares_10k_as_of date,
  add column if not exists shares_10k_accn  text check (char_length(shares_10k_accn) <= 25);

create table if not exists public.second_source_snapshots (
  cik         integer not null,
  kind        text not null check (kind in ('ttm', 'dividends')),
  filing_key  text not null check (char_length(filing_key) <= 60), -- our period end + balance sheet date
  ticker      text not null check (char_length(ticker) <= 20),
  status      integer not null,                                    -- HTTP status of the call
  payload     jsonb,                                               -- the fields we compare, not the whole answer
  fetched_at  timestamptz not null default now(),
  primary key (cik, kind, filing_key)
);
create index if not exists second_source_snapshots_fetched_idx on public.second_source_snapshots (fetched_at);

create table if not exists public.valuation_flags (
  cik         integer not null,
  ticker      text not null check (char_length(ticker) <= 20),
  method      text not null default '' check (char_length(method) <= 30), -- '' = the company's data
  code        text not null check (char_length(code) <= 40),
  severity    text not null check (severity in ('note', 'hide')),
  message     text not null check (char_length(message) <= 600),
  details     jsonb,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  cleared_at  timestamptz,                                         -- set when a later check no longer raises it
  primary key (cik, method, code)
);
create index if not exists valuation_flags_last_seen_idx on public.valuation_flags (last_seen desc);

alter table public.second_source_snapshots enable row level security;
alter table public.valuation_flags enable row level security;
revoke all on public.second_source_snapshots from public, anon, authenticated;
revoke all on public.valuation_flags from public, anon, authenticated;
grant select, insert, update, delete on public.second_source_snapshots to service_role;
grant select, insert, update, delete on public.valuation_flags to service_role;
