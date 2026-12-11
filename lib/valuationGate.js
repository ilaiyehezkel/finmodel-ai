import { NextResponse } from "next/server";
import { canUseValuation } from "./valuationAccess";

// Server-side check for every /api/valuation route, run after sign-in is
// confirmed. Returns a 403 response for users not on the allowlist, else null.
export async function valuationBlocked(supabase, user) {
  if (await canUseValuation(supabase, user)) return null;
  return NextResponse.json(
    { error: "Valuation is coming soon.", code: "valuation_unavailable" },
    { status: 403 },
  );
}
