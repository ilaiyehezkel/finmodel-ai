// Who can open /admin/status: emails in public.admin_allowlist (see
// supabase/migrations/20261216000000_ai_costs_and_health.sql), answered by
// public.is_admin() for the signed-in user. Fails closed: no user, an error
// or anything but `true` means no access.
export async function isAdmin(supabase, user) {
  if (!user) return false;
  try {
    const { data, error } = await supabase.rpc("is_admin");
    return !error && data === true;
  } catch {
    return false;
  }
}
