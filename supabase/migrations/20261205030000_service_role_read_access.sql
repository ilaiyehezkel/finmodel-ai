-- ═══════════════════════════════════════════════════════════════
-- FinModel AI — read-only access for the server-side admin role
--
-- `service_role` is the secret-key role. It is never used by the app or the
-- browser; only trusted server-side tools such as scripts/verify-supabase.mjs
-- use it, to confirm that deletions really removed every row.
--
-- `service_role` has some privileges on these tables but not SELECT. Evidence
-- (scripts/verify-supabase.mjs, 2026-12-05): every admin read of these tables
-- failed with
--   HTTP 403 · 42501 · permission denied for table <table>
--   hint: GRANT SELECT ON public.<table> TO service_role;
-- So the admin role could not confirm that deletions removed every row.
--
-- This grants SELECT only (no insert, update, or delete). It does not change
-- any Row Level Security policy, and it gives `anon` and `authenticated`
-- nothing new: what signed-out visitors and signed-in users can do is exactly
-- the same as before.
-- Apply AFTER 20261205020000_safety_screen_cap.sql.
-- ═══════════════════════════════════════════════════════════════

grant select on
  public.profiles,
  public.conversations,
  public.messages,
  public.saved_valuations,
  public.usage_daily
to service_role;
