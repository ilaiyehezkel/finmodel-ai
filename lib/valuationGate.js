import { NextResponse } from "next/server";
import { valuationAccess, companyAllowed, BETA_ONLY_TEXT } from "./valuationAccess";
import { rateLimited } from "./rateLimitResponse";

// Server-side checks for every /api/valuation route, run after sign-in is
// confirmed. Also limits each user's request rate (by user ID).
//
//   const { access, blocked } = await valuationGate(supabase, user);
//   if (blocked) return blocked;
//   const notInBeta = companyBlocked(access, { ticker });
//   if (notInBeta) return notInBeta;
export async function valuationGate(supabase, user) {
  const limited = rateLimited(user, "api");
  if (limited) return { access: "none", blocked: limited };
  const access = await valuationAccess(supabase, user);
  if (access === "full" || access === "beta") return { access, blocked: null };
  return {
    access: "none",
    blocked: NextResponse.json({ error: "Valuation is coming soon.", code: "valuation_unavailable" }, { status: 403 }),
  };
}

// A 403 when this user can't open this company, else null. Beta users: S&P
// 500 companies only. Called with the ticker as asked for, before anything
// loads, and again with the stored company's CIK where the route has it.
export function companyBlocked(access, company) {
  if (companyAllowed(access, company)) return null;
  return NextResponse.json(
    { error: `${BETA_ONLY_TEXT}. For now the beta covers S&P 500 companies.`, code: "beta_company" },
    { status: 403 },
  );
}
