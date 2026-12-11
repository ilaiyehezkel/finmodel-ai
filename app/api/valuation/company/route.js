import { NextResponse } from "next/server";
import { valuationBlocked } from "../../../../lib/valuationGate";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { loadCompany } from "../../../../lib/valuation/data";

// Everything the valuation methods need for one company. Free (no AI).
export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to load company data." }, { status: 401 });
  const notAllowed = await valuationBlocked(supabase, user);
  if (notAllowed) return notAllowed;
  const ticker = new URL(req.url).searchParams.get("ticker") || "";
  try {
    const company = await loadCompany(supabase, ticker);
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    return NextResponse.json({ company });
  } catch {
    return NextResponse.json({ error: "Couldn't load company data. Please try again." }, { status: 500 });
  }
}
