// Who can use the valuation feature (pages under /valuation and the
// /api/valuation routes). Everyone else, signed in or not, sees a
// "Valuation is coming soon" page and the API routes return 403.
// Modeling is not affected. Add an email here to give someone access.
export const VALUATION_ALLOWLIST = [
  "ilaiyehezkel@gmail.com",
];

const allowed = new Set(VALUATION_ALLOWLIST.map((e) => e.trim().toLowerCase()));

// `user` is a Supabase auth user (or null). Only a confirmed email counts.
export function canUseValuation(user) {
  const email = typeof user?.email === "string" ? user.email.trim().toLowerCase() : "";
  if (!email || !allowed.has(email)) return false;
  return user.email_confirmed_at != null || user.confirmed_at != null;
}
