import { NextResponse } from "next/server";
import { companyViewAllowed, normalizeTicker, COMPANY_VIEWS_PER_HOUR } from "./companyViews";

// A 429 response when the user has opened too many companies this hour, else null.
export async function companyLimited(db, user, ticker) {
  if (await companyViewAllowed(db, user?.id, normalizeTicker(ticker))) return null;
  return NextResponse.json(
    { error: `You've opened ${COMPANY_VIEWS_PER_HOUR} different companies in the last hour. Please wait a little before opening another; companies you've already opened still work.`, code: "company_limit" },
    { status: 429, headers: { "Retry-After": "600" } },
  );
}
