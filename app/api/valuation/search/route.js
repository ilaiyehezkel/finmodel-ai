import { NextResponse } from "next/server";
import { valuationGate } from "../../../../lib/valuationGate";
import { companyAllowed } from "../../../../lib/valuationAccess";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { searchCompanies } from "../../../../lib/valuation/data";
import { marketReader } from "../../../../lib/valuation/marketReader";

const RESULTS = 8;

// Company autocomplete over the companies table (ticker or name). Free.
// Beta users see S&P 500 companies first. Any other match is returned as a
// ticker and name marked `soon`, which the search box shows as "Coming soon
// to the beta" and doesn't open. The read uses the secret key after the
// check: beta users can't read the companies table themselves.
export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to search companies." }, { status: 401 });
  const { access, blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  const q = new URL(req.url).searchParams.get("q") || "";
  try {
    const db = marketReader(supabase);
    if (access === "full") return NextResponse.json({ results: await searchCompanies(db, q, RESULTS) });
    const found = await searchCompanies(db, q, RESULTS * 8);
    const open = found.filter((c) => companyAllowed(access, { ticker: c.ticker }));
    const soon = found.filter((c) => !companyAllowed(access, { ticker: c.ticker })).map(({ ticker, name }) => ({ ticker, name, soon: true }));
    return NextResponse.json({ results: [...open, ...soon].slice(0, RESULTS) });
  } catch {
    return NextResponse.json({ error: "Search failed. Please try again." }, { status: 500 });
  }
}
