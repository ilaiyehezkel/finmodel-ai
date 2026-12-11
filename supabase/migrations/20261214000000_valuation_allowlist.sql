-- Valuation allowlist, enforced in the database.
--
-- • public.valuation_allowlist is the one list of emails that may use
--   Valuation. The app asks the database (public.can_use_valuation()), so
--   this table is the only place the list lives.
-- • Market tables (built from SEC and Finnhub data: prices, company
--   metrics, sector statistics, companies, financials, filings, XBRL tags,
--   pipeline runs) become readable only by signed-in users on the list.
--   Before this, any signed-in user could read them with the public key.
-- • The pipeline writes with the service role, which bypasses RLS, so it is
--   not affected. guidance_excerpts was already service-role only.
--
-- To give someone access (SQL editor, as the service role / postgres):
--   insert into public.valuation_allowlist (email) values ('name@example.com');
-- To remove it:
--   delete from public.valuation_allowlist where email = 'name@example.com';

create table if not exists public.valuation_allowlist (
  email    text primary key check (email = lower(btrim(email)) and position('@' in email) > 1),
  added_at timestamptz not null default now(),
  note     text
);

alter table public.valuation_allowlist enable row level security;
-- No policies: nobody but the service role can read or change the list.
revoke all on public.valuation_allowlist from public, anon, authenticated;
grant select, insert, update, delete on public.valuation_allowlist to service_role;

insert into public.valuation_allowlist (email, note)
values ('ilaiyehezkel@gmail.com', 'owner')
on conflict (email) do nothing;

-- True when the signed-in user's confirmed email is on the list. Security
-- definer so it can read auth.users and the list without exposing either.
create or replace function public.can_use_valuation()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    join public.valuation_allowlist a on a.email = lower(btrim(u.email))
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
  );
$$;

revoke all on function public.can_use_valuation() from public, anon;
grant execute on function public.can_use_valuation() to authenticated, service_role;

-- Replace the "any signed-in user" read policies on every market table.
do $$
declare t text;
begin
  foreach t in array array['filings', 'xbrl_tags', 'companies', 'financials', 'prices',
                           'company_metrics', 'sector_stats', 'pipeline_runs']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select public.can_use_valuation()))',
      t || '_read', t);
  end loop;
end $$;
