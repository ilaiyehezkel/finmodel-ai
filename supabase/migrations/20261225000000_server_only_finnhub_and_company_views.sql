-- ═══════════════════════════════════════════════════════════════
-- 1. The stored Finnhub data is server-only.
--    prices (Finnhub quotes), company_metrics (its price columns: price,
--    market_cap, pe, ev_ebitda, ev_sales, dividend_yield, …) and
--    sector_stats (P/E and EV statistics from Finnhub prices) were readable
--    by allowlisted users through the database API. Their read policies are
--    dropped and every grant to users is revoked: only the service role
--    (the server, and the pipeline) reads them. Public pages show Narwhal
--    API prices, computed on the server (lib/valuation/data.js), and the
--    routes read these tables with the secret key after their checks.
--    companies, financials, filings and xbrl_tags (SEC data) stay readable
--    by allowlisted users.
--
-- 2. company_views: companies each user opened with a price in the last
--    hour, for the limit of 30 different companies an hour
--    (lib/companyViews.js). Server-only, like the Narwhal tables.
-- Apply AFTER 20261224000000_narwhal_prices.sql.
-- ═══════════════════════════════════════════════════════════════

do $$
declare t text;
begin
  foreach t in array array['prices', 'company_metrics', 'sector_stats']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

create table if not exists public.company_views (
  user_id   uuid not null references auth.users (id) on delete cascade,
  ticker    text not null check (char_length(ticker) between 1 and 20),
  viewed_at timestamptz not null default now(),
  primary key (user_id, ticker)
);

alter table public.company_views enable row level security;
revoke all on public.company_views from public, anon, authenticated;
grant select, insert, update, delete on public.company_views to service_role;

-- True when the user may open this company: already opened in the last
-- hour, or fewer than p_max different companies opened in it.
create or replace function public.note_company_view(p_user uuid, p_ticker text, p_max integer)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext(p_user::text));
  delete from public.company_views where user_id = p_user and viewed_at < now() - interval '1 hour';
  if exists (select 1 from public.company_views where user_id = p_user and ticker = p_ticker) then
    return true;
  end if;
  if (select count(*) from public.company_views where user_id = p_user) >= p_max then
    return false;
  end if;
  insert into public.company_views (user_id, ticker) values (p_user, p_ticker) on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.note_company_view(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.note_company_view(uuid, text, integer) to service_role;
