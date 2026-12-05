-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — Phase 1: accounts, saved work, private storage
--
-- Every table has Row Level Security enabled. Users can only read and
-- write their own rows. API access is granted explicitly, and only to the
-- `authenticated` role, only on the tables the app uses. `anon` gets nothing.
-- ═══════════════════════════════════════════════════════════════

-- ── Helpers ─────────────────────────────────────────────────────

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ── profiles ────────────────────────────────────────────────────

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text,
  avatar_url  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Create a profile row automatically when a user signs up (e.g. Google).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ── conversations ───────────────────────────────────────────────

create table public.conversations (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null default 'New conversation' check (char_length(title) <= 200),
  mode        text not null default 'pro' check (mode in ('pro', 'simple')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index conversations_user_updated_idx on public.conversations (user_id, updated_at desc);

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

-- ── messages ────────────────────────────────────────────────────
-- `id` is an identity column so messages sort in insertion order.
-- `model_data` holds { kind, assumptions } for the interactive models
-- (DCF, LBO, unit economics, cap table) so the panel can be restored.

create table public.messages (
  id               bigint generated always as identity primary key,
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role             text not null check (role in ('user', 'assistant')),
  content          text not null,
  model_data       jsonb,
  created_at       timestamptz not null default now()
);

create index messages_conversation_idx on public.messages (conversation_id, id);
create index messages_user_idx on public.messages (user_id);

-- Bump the parent conversation's updated_at whenever a message is added,
-- so the history sidebar sorts by most recent activity.
create or replace function public.touch_conversation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.conversations set updated_at = now() where id = new.conversation_id;
  return new;
end;
$$;

create trigger messages_touch_conversation
  after insert on public.messages
  for each row execute function public.touch_conversation();

-- ── saved_valuations (for the upcoming valuation feature) ──────

create table public.saved_valuations (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  ticker      text not null check (char_length(ticker) <= 20),
  method      text not null check (char_length(method) <= 50),
  inputs      jsonb not null default '{}'::jsonb,
  results     jsonb not null default '{}'::jsonb,
  notes       text,
  created_at  timestamptz not null default now()
);

create index saved_valuations_user_idx on public.saved_valuations (user_id, created_at desc);

-- ── Row Level Security ──────────────────────────────────────────

alter table public.profiles          enable row level security;
alter table public.conversations     enable row level security;
alter table public.messages          enable row level security;
alter table public.saved_valuations  enable row level security;

-- profiles: read and update your own row (rows are created by the trigger).
create policy "profiles_select_own" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- conversations
create policy "conversations_select_own" on public.conversations
  for select to authenticated using (user_id = (select auth.uid()));
create policy "conversations_insert_own" on public.conversations
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "conversations_update_own" on public.conversations
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "conversations_delete_own" on public.conversations
  for delete to authenticated using (user_id = (select auth.uid()));

-- messages: must belong to you AND sit inside one of your conversations.
create policy "messages_select_own" on public.messages
  for select to authenticated using (user_id = (select auth.uid()));
create policy "messages_insert_own" on public.messages
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid())
    )
  );
create policy "messages_delete_own" on public.messages
  for delete to authenticated using (user_id = (select auth.uid()));

-- saved_valuations
create policy "saved_valuations_select_own" on public.saved_valuations
  for select to authenticated using (user_id = (select auth.uid()));
create policy "saved_valuations_insert_own" on public.saved_valuations
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "saved_valuations_update_own" on public.saved_valuations
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "saved_valuations_delete_own" on public.saved_valuations
  for delete to authenticated using (user_id = (select auth.uid()));

-- ── Explicit API grants ─────────────────────────────────────────
-- Start from nothing, then grant only what the app needs.

revoke all on public.profiles, public.conversations, public.messages, public.saved_valuations
  from anon, authenticated;

grant select, update                 on public.profiles         to authenticated;
grant select, insert, update, delete on public.conversations    to authenticated;
grant select, insert, delete         on public.messages         to authenticated;
grant select, insert, update, delete on public.saved_valuations to authenticated;

-- Internal trigger functions are not callable through the API.
revoke execute on function public.set_updated_at()     from public, anon, authenticated;
revoke execute on function public.handle_new_user()    from public, anon, authenticated;
revoke execute on function public.touch_conversation() from public, anon, authenticated;

-- ── Private storage bucket ──────────────────────────────────────
-- Files live under `<user id>/...`. The bucket is not public; users can
-- only reach objects inside their own folder.

insert into storage.buckets (id, name, public, file_size_limit)
values ('user-files', 'user-files', false, 26214400) -- 25 MB per file
on conflict (id) do update set public = false;

create policy "user_files_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "user_files_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "user_files_update_own" on storage.objects
  for update to authenticated
  using (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "user_files_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'user-files' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ── Delete my account ───────────────────────────────────────────
-- Called by the signed-in user (via /api/account/delete, after their stored
-- files have been removed through the Storage API). Deletes every row the
-- user owns and then the auth user itself. Only ever acts on auth.uid().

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

  delete from public.saved_valuations where user_id = uid;
  delete from public.messages         where user_id = uid;
  delete from public.conversations    where user_id = uid;
  delete from public.profiles         where id = uid;
  delete from auth.users              where id = uid;
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant  execute on function public.delete_my_account() to authenticated;
