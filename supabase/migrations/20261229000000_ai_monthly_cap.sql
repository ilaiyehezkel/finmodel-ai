-- ═══════════════════════════════════════════════════════════════
-- Monthly AI spending cap for everyone together (UTC calendar month).
-- The owner changes it on /admin/status, or here:
--   update public.ai_settings set monthly_cap_usd = 50, updated_at = now() where id = 1;
-- 0 means no new AI calls. The next AI call sees the change.
--
-- • ai_settings: one row with the cap ($50 to start, at most $1,000).
--   Service role only.
-- • ai_month_spend(p_since): what ai_calls adds up to since p_since, and the
--   cap. Summed in the database, so the API's 1,000-row limit can't cut it
--   short. Service role only.
--
-- Safe to run twice: a cap that was already changed is kept. Until this is
-- applied the app uses $50 and adds up the rows itself (lib/ai/index.js).
-- Apply AFTER 20261228000000_valuation_beta.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.ai_settings (
  id              integer primary key default 1 check (id = 1),
  monthly_cap_usd numeric(8, 2) not null default 50 check (monthly_cap_usd between 0 and 1000),
  updated_at      timestamptz not null default now()
);
alter table public.ai_settings enable row level security;
revoke all on public.ai_settings from public, anon, authenticated;
grant select, insert, update, delete on public.ai_settings to service_role;

insert into public.ai_settings (id, monthly_cap_usd) values (1, 50) on conflict (id) do nothing;

create or replace function public.ai_month_spend(p_since timestamptz)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'spent_usd', (select coalesce(sum(c.cost_usd), 0) from public.ai_calls c where c.created_at >= p_since),
    'cap_usd', coalesce((select s.monthly_cap_usd from public.ai_settings s where s.id = 1), 50),
    'updated_at', (select s.updated_at from public.ai_settings s where s.id = 1)
  );
$$;
revoke all on function public.ai_month_spend(timestamptz) from public, anon, authenticated;
grant execute on function public.ai_month_spend(timestamptz) to service_role;

-- The API sees the new table and function at once.
notify pgrst, 'reload schema';
