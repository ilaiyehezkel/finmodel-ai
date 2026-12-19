import { NextResponse } from "next/server";
import { valuationBlocked } from "../../../../lib/valuationGate";
import { agreementRequired } from "../../../../lib/legalServer";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { loadCompany, loadPeers } from "../../../../lib/valuation/data";
import { narwhalPriceService } from "../../../../lib/market/narwhalStore";

// The companies in a peer group, with each one's multiple from Narwhal API
// closes. Free (no AI).
// A first open can wait on Narwhal's rate limit while peer prices load.
export const maxDuration = 60;

export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to see similar companies." }, { status: 401 });
  const notAllowed = await valuationBlocked(supabase, user);
  if (notAllowed) return notAllowed;
  const blocked = await agreementRequired(supabase, user);
  if (blocked) return blocked;
  const p = new URL(req.url).searchParams;
  const level = p.get("level") === "sector" ? "sector" : "industry";
  try {
    const prices = narwhalPriceService();
    const company = await loadCompany(supabase, p.get("ticker") || "", { prices });
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    const peers = await loadPeers(supabase, company, p.get("method") || "pe", level, { prices });
    return NextResponse.json({ peers, level, group: level === "sector" ? company.sector : company.industry });
  } catch {
    return NextResponse.json({ error: "Couldn't load the similar companies. Please try again." }, { status: 500 });
  }
}
