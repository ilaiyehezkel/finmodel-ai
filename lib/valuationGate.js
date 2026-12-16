import { NextResponse } from "next/server";
import { canUseValuation } from "./valuationAccess";
import { rateLimited } from "./rateLimitResponse";

// Server-side check for every /api/valuation route, run after sign-in is
// confirmed. Returns a 403 response for users not on the allowlist, else null.
// Also limits each user's request rate (by user ID).
export async function valuationBlocked(supabase, user) {
  const limited = rateLimited(user, "api");
  if (limited) return limited;
  if (await canUseValuation(supabase, user)) return null;
  return NextResponse.json(
    { error: "Valuation is coming soon.", code: "valuation_unavailable" },
    { status: 403 },
  );
}
