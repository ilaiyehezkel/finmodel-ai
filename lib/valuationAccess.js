// Who can use the valuation feature (pages under /valuation and the
// /api/valuation routes). The list itself lives in the database
// (public.valuation_allowlist, see supabase/migrations/
// 20261214000000_valuation_allowlist.sql): the same function that guards
// the market tables' read policies, public.can_use_valuation(), answers
// here. Everyone else, signed in or not, sees "Valuation is coming soon"
// and the API routes return 403. Modeling is not affected.
//
// To give someone access, add their email to public.valuation_allowlist.

// `supabase` is a client acting as the signed-in user. Fails closed: no
// user, an error, or anything but `true` means no access.
export async function canUseValuation(supabase, user) {
  if (!user) return false;
  try {
    const { data, error } = await supabase.rpc("can_use_valuation");
    return !error && data === true;
  } catch {
    return false;
  }
}
