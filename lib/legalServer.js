import { NextResponse } from "next/server";
import { rateLimited } from "./rateLimitResponse";
import { needsAgreement, AGREEMENT_FIELDS, AGREEMENT_REQUIRED_ERROR } from "./legal.js";

// For API routes: returns a 403 response when the signed-in user hasn't
// agreed to the current Terms and Privacy Policy, otherwise null. If the
// profile can't be read (for example before the migration is applied) it
// also refuses, so the check never silently lets a request through.
// Every route that can call the AI checks the agreement, so it also limits
// each user's AI request rate here (by user ID).
export async function agreementRequired(supabase, user) {
  const limited = rateLimited(user, "ai");
  if (limited) return limited;
  const { data, error } = await supabase
    .from("profiles")
    .select(AGREEMENT_FIELDS)
    .eq("id", user.id)
    .maybeSingle();
  if (error || needsAgreement(data)) {
    return NextResponse.json({ error: AGREEMENT_REQUIRED_ERROR, code: "agreement_required" }, { status: 403 });
  }
  return null;
}
