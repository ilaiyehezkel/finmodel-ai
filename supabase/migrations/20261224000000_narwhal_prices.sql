-- ═══════════════════════════════════════════════════════════════
-- Public share prices from Narwhal API (lib/market/narwhal.js).
--
-- • narwhal_prices: one saved previous-trading-day close per ticker, with
--   the Narwhal listing id it came from and when it was fetched. A
--   company's own price is reused for 1 day, a peer's for 7 days.
-- • narwhal_usage: credit used per calendar month (UTC, when Narwhal's free
--   credit renews), in millionths of a dollar, plus the last balance
--   Narwhal reported and when the hard stop was reached.
-- • narwhal_reserve(): atomically reserves the cost of a request before it
--   is sent; refuses when the month would pass the cap ($9.50) or the
--   reported balance would fall below the floor ($0.50).
-- • narwhal_settle(): after the request, returns what wasn't billed and
--   records the balance Narwhal reported.
-- • Row level security is on with no policies, and only the service role
--   has grants: the browser can't read or write these tables. Narwhal's
--   terms don't allow letting others fetch the data from our backend.
-- Apply AFTER 20261223000000_email_signups.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.narwhal_prices (
  symbol      text primary key check (char_length(symbol) <= 20),  -- our ticker, e.g. BRK-B
  listing_id  text not null check (char_length(listing_id) <= 40), -- Narwhal's, e.g. XNYS:BRK.B
  close       double precision not null check (close > 0),
  close_date  date not null,
  fetched_at  timestamptz not null default now()
);

create table if not exists public.narwhal_usage (
  month         text primary key check (month ~ '^\d{4}-\d{2}$'),
  spent_micro   bigint not null default 0,
  prices        integer not null default 0,
  requests      integer not null default 0,
  balance_micro bigint,
  stopped_at    timestamptz,
  updated_at    timestamptz not null default now()
);

alter table public.narwhal_prices enable row level security;
alter table public.narwhal_usage enable row level security;
revoke all on public.narwhal_prices from public, anon, authenticated;
revoke all on public.narwhal_usage from public, anon, authenticated;
grant select, insert, update, delete on public.narwhal_prices to service_role;
grant select, insert, update, delete on public.narwhal_usage to service_role;

create or replace function public.narwhal_reserve(p_month text, p_cost bigint, p_cap bigint, p_floor bigint)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  ok boolean;
begin
  insert into public.narwhal_usage (month) values (p_month) on conflict (month) do nothing;
  update public.narwhal_usage
     set spent_micro = spent_micro + p_cost,
         requests = requests + 1,
         balance_micro = case when balance_micro is null then null else balance_micro - p_cost end,
         updated_at = now()
   where month = p_month
     and stopped_at is null
     and spent_micro + p_cost <= p_cap
     and (balance_micro is null or balance_micro - p_cost >= p_floor)
  returning true into ok;
  return coalesce(ok, false);
end;
$$;

create or replace function public.narwhal_settle(p_month text, p_refund bigint, p_prices integer, p_balance bigint, p_stop boolean)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.narwhal_usage
     set spent_micro = greatest(0, spent_micro - greatest(0, p_refund)),
         prices = prices + greatest(0, p_prices),
         balance_micro = coalesce(p_balance, balance_micro),
         stopped_at = case when p_stop and stopped_at is null then now() else stopped_at end,
         updated_at = now()
   where month = p_month;
$$;

revoke all on function public.narwhal_reserve(text, bigint, bigint, bigint) from public, anon, authenticated;
revoke all on function public.narwhal_settle(text, bigint, integer, bigint, boolean) from public, anon, authenticated;
grant execute on function public.narwhal_reserve(text, bigint, bigint, bigint) to service_role;
grant execute on function public.narwhal_settle(text, bigint, integer, bigint, boolean) to service_role;
