-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — daily cap on AI safety screens
--
-- Counts how many AI safety screens (Claude Haiku) each user has used today.
-- The cap itself lives in the app (lib/usage.js → SAFETY_SCREEN_DAILY_LIMIT).
-- After the cap, only the keyword safety check runs (it has no limit).
-- Apply AFTER 20261205010000_phase1_limits_and_cleanup.sql.
-- ═══════════════════════════════════════════════════════════════

alter table public.usage_daily
  add column safety_screens integer not null default 0 check (safety_screens >= 0);

-- Same pattern as consume_ai_message(): atomically uses one screen from the
-- signed-in user's own daily allowance. Users still cannot write usage_daily
-- directly; calling this with a bigger limit only spends their own allowance.
create or replace function public.consume_safety_screen(p_limit integer)
returns table (allowed boolean, used integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid   uuid := auth.uid();
  today date := (now() at time zone 'utc')::date;
  new_count integer;
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_limit is null or p_limit < 1 then
    raise exception 'Invalid limit';
  end if;

  insert into public.usage_daily as u (user_id, day, safety_screens)
  values (uid, today, 1)
  on conflict (user_id, day) do update
    set safety_screens = u.safety_screens + 1, updated_at = now()
    where u.safety_screens < p_limit
  returning u.safety_screens into new_count;

  if new_count is null then
    select u.safety_screens into new_count
    from public.usage_daily u
    where u.user_id = uid and u.day = today;
    return query select false, new_count;
  else
    return query select true, new_count;
  end if;
end;
$$;

revoke execute on function public.consume_safety_screen(integer) from public, anon;
grant  execute on function public.consume_safety_screen(integer) to authenticated;
