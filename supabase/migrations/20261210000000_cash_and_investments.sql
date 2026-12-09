-- Short-term investments and long-term marketable securities, counted with
-- cash in enterprise value and the DCF equity bridge. Stored like every other
-- financial value: the number, its source filing and the XBRL tag used.

alter table public.financials
  add column if not exists short_term_investments          double precision,
  add column if not exists short_term_investments_src      integer,
  add column if not exists short_term_investments_tag      smallint,
  add column if not exists long_term_marketable_securities     double precision,
  add column if not exists long_term_marketable_securities_src integer,
  add column if not exists long_term_marketable_securities_tag smallint;

alter table public.company_metrics
  add column if not exists short_term_investments          double precision,
  add column if not exists long_term_marketable_securities double precision,
  add column if not exists cash_and_investments            double precision;  -- cash + both of the above
