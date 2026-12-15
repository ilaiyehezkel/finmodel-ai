-- As-of scores: launches and other events past their deadline plus one
-- quarter with no filing saying what happened ("overdue, unconfirmed"). They
-- stay out of the score; silence is never a miss (see docs/dataset.md).
-- Apply AFTER 20261219000000_promise_dataset_overdue.sql. Server-only, like the table.
alter table public.tracker_asof_scores add column if not exists overdue_unconfirmed integer not null default 0;
