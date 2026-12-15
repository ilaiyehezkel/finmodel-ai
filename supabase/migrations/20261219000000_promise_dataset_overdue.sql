-- As-of scores: the number of launches and other events counted as missed
-- because a filing public by then said they were delayed, pushed to a later
-- date, cancelled or not done yet (see docs/dataset.md).
-- Apply AFTER 20261218000000_promise_dataset.sql. Server-only, like the table.
alter table public.tracker_asof_scores add column if not exists missed_overdue integer not null default 0;
