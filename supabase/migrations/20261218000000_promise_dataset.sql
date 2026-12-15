-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — promise tracker dataset (history, as-of scores, accuracy)
--
-- Every tracker run is kept. Nothing here is ever updated or deleted by the
-- app: the history tables grant only SELECT and INSERT, even to the server.
--
-- 1. tracker_runs: one row per tracker run (company, tracker version, when
--    it was computed, score).
-- 2. tracker_judgments: one row per promise per run: the promise, when it
--    was public, its status, confidence label and when the result was public.
-- 3. tracker_chain_steps: one row per guidance chain step per run.
-- 4. tracker_asof_scores: per run, the score each quarter end would have
--    had using only filings public on that date.
-- 5. accuracy_samples / accuracy_reviews: the hand check of a random sample
--    of judgments. Reviews can be changed (a reviewer may correct a verdict).
--
-- All tables are server-only: RLS on, no policies, no access for anon or
-- authenticated users. The admin page reads them through /api/admin/accuracy
-- after checking public.is_admin() (admin_allowlist, from
-- 20261216000000_ai_costs_and_health.sql).
-- Apply AFTER 20261217000000_moat.sql.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.tracker_runs (
  id               bigint generated always as identity primary key,
  cik              integer not null,
  ticker           text not null check (char_length(ticker) <= 12),
  tracker_version  integer not null,
  computed_at      timestamptz not null,
  latest_accession text check (char_length(latest_accession) <= 25),
  coverage_start   date,
  coverage_end     date,
  years            integer,
  filings_read     integer,
  score            integer,
  band             text,
  resolved         integer,
  kept             integer,
  partly           integer,
  missed           integer,
  promises         integer,
  cost_usd         numeric(10, 4),
  result           jsonb not null,            -- the full result, for reproducing any row
  inserted_at      timestamptz not null default now(),
  unique (cik, tracker_version, computed_at)
);
create index if not exists tracker_runs_cik_idx on public.tracker_runs (cik, computed_at desc);

create table if not exists public.tracker_judgments (
  id                    bigint generated always as identity primary key,
  run_id                bigint not null references public.tracker_runs (id),
  promise_id            text not null check (char_length(promise_id) <= 120),
  chain_id              text check (char_length(chain_id) <= 160),
  cik                   integer not null,
  ticker                text not null,
  tracker_version       integer not null,
  computed_at           timestamptz not null,
  category              text not null,
  metric                text not null,
  metric_label          text,
  item                  text,
  source_form           text,
  source_label          text,
  accession             text,
  filing_url            text,
  date_made             date not null,
  quote                 text not null,
  target_text           text,
  target_low            double precision,
  target_high           double precision,
  unit                  text,
  comparison            text,
  adjusted              boolean not null default false,
  deadline_kind         text,
  deadline_period_end   text,
  deadline_date         date,
  status                text not null check (status in ('kept', 'partly', 'missed', 'too-early', 'cant-verify')),
  confidence            text not null check (confidence in ('checked in code', 'AI judged')),
  confidence_basis      text not null,
  actual_value          double precision,
  actual_text           text,
  actual_source         text,
  result_public_date    date,
  result_date_estimated boolean,
  evidence_quote        text,
  evidence_url          text,
  evidence_filed        date,
  evidence_count        integer not null default 0,
  one_time_item         boolean not null default false,
  note                  text,
  older_than_5y         boolean not null default false,
  previous_ceo          boolean not null default false,
  times_said            integer not null default 1,
  evidence              jsonb not null default '[]'::jsonb,
  unique (run_id, promise_id)
);
create index if not exists tracker_judgments_cik_idx on public.tracker_judgments (cik, computed_at desc);
create index if not exists tracker_judgments_promise_idx on public.tracker_judgments (promise_id);

create table if not exists public.tracker_chain_steps (
  id                  bigint generated always as identity primary key,
  run_id              bigint not null references public.tracker_runs (id),
  chain_id            text not null,
  promise_id          text not null,
  cik                 integer not null,
  ticker              text not null,
  tracker_version     integer not null,
  computed_at         timestamptz not null,
  metric              text not null,
  deadline_period_end text,
  step                integer not null,
  date_given          date not null,
  accession           text,
  filing_url          text,
  change              text,
  times_reaffirmed    integer not null default 0,
  target_text         text,
  target_low          double precision,
  target_high         double precision,
  unit                text,
  adjusted            boolean not null default false,
  quote               text,
  unique (run_id, chain_id, promise_id, step)
);

create table if not exists public.tracker_asof_scores (
  id              bigint generated always as identity primary key,
  run_id          bigint not null references public.tracker_runs (id),
  cik             integer not null,
  ticker          text not null,
  tracker_version integer not null,
  computed_at     timestamptz not null,
  coverage_start  date,
  as_of           date not null,
  score           integer,
  band            text,
  resolved        integer not null,
  kept            integer not null,
  partly          integer not null,
  missed          integer not null,
  promises_known  integer not null,
  awaiting_result integer not null,
  unique (run_id, as_of)
);
create index if not exists tracker_asof_cik_idx on public.tracker_asof_scores (cik, as_of);

-- History is append-only: the server may read and add, never change or remove.
do $$
declare t text;
begin
  foreach t in array array['tracker_runs', 'tracker_judgments', 'tracker_chain_steps', 'tracker_asof_scores']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select, insert on public.%I to service_role', t);
  end loop;
end $$;

create table if not exists public.accuracy_samples (
  id            bigint generated always as identity primary key,
  sample_name   text not null check (char_length(sample_name) <= 60),
  created_at    timestamptz not null default now(),
  judgment_id   bigint not null references public.tracker_judgments (id),
  position      integer not null,
  cik           integer not null,
  ticker        text not null,
  category      text not null,
  metric        text not null,
  status        text not null,
  confidence    text not null,
  unique (sample_name, judgment_id)
);

create table if not exists public.accuracy_reviews (
  sample_id   bigint primary key references public.accuracy_samples (id),
  verdict     text not null check (verdict in ('correct', 'wrong_status', 'wrong_number', 'not_a_promise')),
  note        text not null default '' check (char_length(note) <= 2000),
  reviewer    uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz not null default now()
);

alter table public.accuracy_samples enable row level security;
alter table public.accuracy_reviews enable row level security;
revoke all on public.accuracy_samples from public, anon, authenticated;
revoke all on public.accuracy_reviews from public, anon, authenticated;
grant select, insert on public.accuracy_samples to service_role;
grant select, insert, update on public.accuracy_reviews to service_role;
