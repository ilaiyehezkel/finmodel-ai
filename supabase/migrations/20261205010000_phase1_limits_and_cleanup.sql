-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — Phase 1 (part 2)
--   • Daily AI message limits (usage_daily + consume_ai_message)
--   • Saving model panel edits (update on messages.model_data only)
--   • Stored files must be deleted before their conversation / account
--   • Hardened delete_my_account()
-- Apply AFTER 20261205000000_phase1_accounts.sql.
-- ═══════════════════════════════════════════════════════════════

-- ── Usage limits ────────────────────────────────────────────────
-- One row per user per day (UTC). Users can read their own counts but can
-- never write them directly: the only way to change a count is
-- consume_ai_message(), which can only ever add to the caller's own row.

create table public.usage_daily (
  user_id     uuid not null references auth.users (id) on delete cascade,
  day         date not null default (now() at time zone 'utc')::date,
  ai_messages integer not null default 0 check (ai_messages >= 0),
  updated_at  timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.usage_daily enable row level security;

create policy "usage_daily_select_own" on public.usage_daily
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.usage_daily from anon, authenticated;
grant select on public.usage_daily to authenticated;

-- Atomically uses one AI message from today's allowance for the signed-in
-- user. Returns allowed = false (and does not count) once the limit is hit.
-- The limit itself lives in the app (lib/usage.js → DAILY_MESSAGE_LIMIT).
-- Calling this directly with a bigger limit only spends the caller's own
-- allowance faster; the server always checks against its own constant.
create or replace function public.consume_ai_message(p_limit integer)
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

  insert into public.usage_daily as u (user_id, day, ai_messages)
  values (uid, today, 1)
  on conflict (user_id, day) do update
    set ai_messages = u.ai_messages + 1, updated_at = now()
    where u.ai_messages < p_limit
  returning u.ai_messages into new_count;

  if new_count is null then
    -- Limit already reached: nothing was updated.
    select u.ai_messages into new_count
    from public.usage_daily u
    where u.user_id = uid and u.day = today;
    return query select false, new_count;
  else
    return query select true, new_count;
  end if;
end;
$$;

revoke execute on function public.consume_ai_message(integer) from public, anon;
grant  execute on function public.consume_ai_message(integer) to authenticated;

-- ── Saving model panel edits ────────────────────────────────────
-- Users may update ONLY the model_data column of their own messages
-- (never the text, role, or which conversation it belongs to).

grant update (model_data) on public.messages to authenticated;

create policy "messages_update_own" on public.messages
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ── Files are deleted together with their conversation ─────────
-- Files that belong to a conversation live at
--   <user id>/conversations/<conversation id>/...
-- The app deletes them (via the Storage API) before deleting the
-- conversation. This trigger refuses to delete a conversation that still
-- has files, so files can never be left behind by a direct API call.

create or replace function public.prevent_conversation_delete_with_files()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from storage.objects o
    where o.bucket_id = 'user-files'
      and o.name like old.user_id::text || '/conversations/' || old.id::text || '/%'
  ) then
    raise exception 'Delete this conversation''s files before deleting the conversation';
  end if;
  return old;
end;
$$;

revoke execute on function public.prevent_conversation_delete_with_files() from public, anon, authenticated;

create trigger conversations_require_files_deleted
  before delete on public.conversations
  for each row execute function public.prevent_conversation_delete_with_files();

-- ── Hardened account deletion ───────────────────────────────────
-- Same as before, plus: usage rows are deleted, and the function refuses to
-- run while the user still has stored files (the app deletes those first via
-- the Storage API, which is the only supported way to remove them).

create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1 from storage.objects o
    where o.bucket_id = 'user-files'
      and o.name like uid::text || '/%'
  ) then
    raise exception 'Delete stored files before deleting the account';
  end if;

  delete from public.usage_daily      where user_id = uid;
  delete from public.saved_valuations where user_id = uid;
  delete from public.messages         where user_id = uid;
  delete from public.conversations    where user_id = uid;
  delete from public.profiles         where id = uid;
  delete from auth.users              where id = uid;
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant  execute on function public.delete_my_account() to authenticated;
