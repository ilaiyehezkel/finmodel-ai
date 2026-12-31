import { NextResponse } from "next/server";
import { valuationGate, companyBlocked } from "../../../../lib/valuationGate";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { loadCompany } from "../../../../lib/valuation/data";
import { narwhalPriceService } from "../../../../lib/market/narwhalStore";
import { marketReader } from "../../../../lib/valuation/marketReader";
import { companyLimited } from "../../../../lib/companyLimit";
import { secondSourceService } from "../../../../lib/market/financialsDev";
import { checkCompany } from "../../../../lib/valuation/runChecks";
import { logFlags } from "../../../../lib/valuation/flagStore";
import { adminClient } from "../../../../lib/valuation/promiseStore";

// Everything the valuation methods need for one company. Free (no AI).
// Opening a company is what fetches its Narwhal price (and its peers').
// Returns this one company with its peer statistics, never a list of peer
// prices. Signed in, on the allowlist or in the beta (S&P 500 only), and at most 30 different companies
// an hour per user (lib/companyViews.js).
// A first open can wait on Narwhal's rate limit while peer prices load.
export const maxDuration = 60;

export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to load company data." }, { status: 401 });
  const { access, blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  const ticker = new URL(req.url).searchParams.get("ticker") || "";
  const notInBeta = companyBlocked(access, { ticker });
  if (notInBeta) return notInBeta;
  const db = marketReader(supabase);
  const tooMany = await companyLimited(db === supabase ? null : db, user, ticker);
  if (tooMany) return tooMany;
  try {
    const company = await loadCompany(db, ticker, { prices: narwhalPriceService(), second: secondSourceService() });
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    const notThisOne = companyBlocked(access, company);
    if (notThisOne) return notThisOne;
    // Every method on default assumptions (no AI): its red flags go to
    // /admin/status. The page gets the data flags in company.checks.
    await logFlags(adminClient(), company, checkCompany(company).flags).catch(() => {});
    return NextResponse.json({ company });
  } catch (err) {
    // No longer listed or covered (lib/market/held.js).
    if (err?.name === "HeldCompany") return NextResponse.json(err.answer, { status: 404 });
    return NextResponse.json({ error: "Couldn't load company data. Please try again." }, { status: 500 });
  }
}
