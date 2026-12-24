// Who can use the valuation feature (pages under /valuation and the
// /api/valuation routes). Two ways in, both decided by the database for the
// signed-in user on every request, never cached:
//
//   "full"  their email is on public.valuation_allowlist
//           (public.can_use_valuation(), migration 20261214000000). Every
//           company, whether the beta is on or off.
//   "beta"  the beta switch is on and they're signed in
//           (public.valuation_beta_access(), migration 20261228000000).
//           S&P 500 companies only (lib/sp500.js).
//   "none"  everyone else. Pages show "coming soon", routes return 403.
//
// can_use_valuation() also guards the market tables' read policies, so its
// meaning never changes: beta users can't read those tables themselves.
// Modeling is not affected.

import { isSp500 } from "./sp500.js";

export const BETA_ONLY_TEXT = "Coming soon to the beta";

async function yes(supabase, fn) {
  try {
    const { data, error } = await supabase.rpc(fn);
    return !error && data === true;
  } catch {
    return false;
  }
}

// On the allowlist. `supabase` is a client acting as the signed-in user.
// Fails closed: no user, an error, or anything but `true` means no.
export async function canUseValuation(supabase, user) {
  return !!user && yes(supabase, "can_use_valuation");
}

// "full" | "beta" | "none". Before the beta migration is applied, or on any
// error, the beta question answers no and only the allowlist counts.
export async function valuationAccess(supabase, user) {
  if (!user) return "none";
  if (await canUseValuation(supabase, user)) return "full";
  return (await yes(supabase, "valuation_beta_access")) ? "beta" : "none";
}

// Is the switch on? For what pages say to visitors; it grants nothing.
export const betaOpen = (supabase) => yes(supabase, "valuation_beta_open");

// May this access level open this company? `company`: { cik, ticker }, either
// or both. A missing company is a no for beta users, so a route that forgets
// to say which company it means is refused, not opened.
export function companyAllowed(access, company) {
  if (access === "full") return true;
  return access === "beta" && isSp500(company || {});
}
