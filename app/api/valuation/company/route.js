import { NextResponse } from "next/server";
import { valuationBlocked } from "../../../../lib/valuationGate";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { loadCompany } from "../../../../lib/valuation/data";
import { narwhalPriceService } from "../../../../lib/market/narwhalStore";

// Everything the valuation methods need for one company. Free (no AI).
// Opening a company is what fetches its Narwhal price (and its peers').
// A first open can wait on Narwhal's rate limit while peer prices load.
export const maxDuration = 60;

export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to load company data." }, { status: 401 });
  const notAllowed = await valuationBlocked(supabase, user);
  if (notAllowed) return notAllowed;
  const ticker = new URL(req.url).searchParams.get("ticker") || "";
  try {
    const company = await loadCompany(supabase, ticker, { prices: narwhalPriceService() });
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    return NextResponse.json({ company });
  } catch {
    return NextResponse.json({ error: "Couldn't load company data. Please try again." }, { status: 500 });
  }
}
