-- AI hard ceiling ($30/day, lib/ai/config.js HARD_CEILING_USD): its alert is
-- stored as level 300 so the GitHub issue opens once a day. Server-only, like
-- the table. Apply AFTER 20261221000000_user_files_types.sql.
alter table public.ai_budget_alerts drop constraint if exists ai_budget_alerts_level_check;
alter table public.ai_budget_alerts add constraint ai_budget_alerts_level_check check (level in (80, 100, 300));
