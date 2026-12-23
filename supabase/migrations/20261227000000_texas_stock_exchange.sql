-- Companies listed on the Texas Stock Exchange (Energy Transfer, Sunoco,
-- Dillard's and others moved there): allow it as an exchange, as the
-- pipeline already does (lib/market/universe.js LISTED_EXCHANGES).
alter table public.companies drop constraint if exists companies_exchange_check;
alter table public.companies add constraint companies_exchange_check check (exchange in ('NYSE', 'Nasdaq', 'TXSE'));
