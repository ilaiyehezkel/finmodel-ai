-- ═══════════════════════════════════════════════════════════════
-- AI cost controls, health checks and the admin status page.
--
-- • admin_allowlist: who can open /admin/status. Same pattern as the
--   valuation allowlist: only the service role can read or change it, and
--   public.is_admin() answers for the signed-in user.
-- • ai_calls: one row per AI call (feature, task, model, tokens, cost,
--   escalation, errors). Written by the server with the secret key only.
-- • ai_cache: AI results the app already has (keyed by a hash of the task
--   and its exact input), so the same work is never paid for twice.
-- • ai_budget_alerts: one row per day and level (80%, 100%) once the alert
--   was sent, so it is sent once.
-- • ai_status: one row, set when Anthropic answers with a spending limit or
--   credit error, so every server instance shows the same friendly message.
-- • health_checks: results of the weekly data health check.
-- • refund_ai_message(user): gives back a daily message the user spent on a
--   request the AI couldn't answer (spending limit). Service role only, so
--   users can't refund themselves.
--
-- None of these tables is readable with the public key: the admin page
-- reads them on the server after checking is_admin().
-- Apply AFTER 20261215000000_management_promises.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.admin_allowlist (
  email    text primary key check (email = lower(btrim(email)) and position('@' in email) > 1),
  added_at timestamptz not null default now()
);
alter table public.admin_allowlist enable row level security;
revoke all on public.admin_allowlist from public, anon, authenticated;
grant select, insert, update, delete on public.admin_allowlist to service_role;

insert into public.admin_allowlist (email) values ('ilaiyehezkel@gmail.com') on conflict (email) do nothing;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    join public.admin_allowlist a on a.email = lower(btrim(u.email))
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
  );
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

create table if not exists public.ai_calls (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  feature       text not null check (char_length(feature) <= 40),
  task          text not null check (char_length(task) <= 40),
  model         text not null check (char_length(model) <= 60),
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  cache_read    integer not null default 0,
  cache_write   integer not null default 0,
  cost_usd      double precision not null default 0,
  escalated     boolean not null default false,   -- this call is the Sonnet retry after a failed Haiku answer
  escalatable   boolean not null default false,   -- the task tries Haiku first
  cached        boolean not null default false,   -- answered from ai_cache, no API call
  ok            boolean not null default true,
  error         text check (char_length(error) <= 200)
);
create index if not exists ai_calls_created_idx on public.ai_calls (created_at desc);

create table if not exists public.ai_cache (
  key        text primary key check (char_length(key) <= 100),
  task       text not null,
  result     text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_budget_alerts (
  day     date not null,
  level   integer not null check (level in (80, 100)),
  sent_at timestamptz not null default now(),
  primary key (day, level)
);

create table if not exists public.ai_status (
  id                integer primary key default 1 check (id = 1),
  unavailable_since timestamptz,
  reason            text check (char_length(reason) <= 300),
  checked_at        timestamptz not null default now()
);

create table if not exists public.health_checks (
  id       bigint generated always as identity primary key,
  run_at   timestamptz not null,
  check_id text not null check (char_length(check_id) <= 40),
  status   text not null check (status in ('ok', 'warn', 'fail')),
  summary  text not null check (char_length(summary) <= 500),
  details  jsonb
);
create index if not exists health_checks_run_idx on public.health_checks (run_at desc);

do $$
declare t text;
begin
  foreach t in array array['ai_calls', 'ai_cache', 'ai_budget_alerts', 'ai_status', 'health_checks']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- Gives back one of today's messages for a user (never below zero).
create or replace function public.refund_ai_message(p_user uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.usage_daily
     set ai_messages = greatest(ai_messages - 1, 0), updated_at = now()
   where user_id = p_user
     and day = (now() at time zone 'utc')::date;
$$;
revoke all on function public.refund_ai_message(uuid) from public, anon, authenticated;
grant execute on function public.refund_ai_message(uuid) to service_role;
