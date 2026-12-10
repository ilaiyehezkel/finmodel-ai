import { NextResponse } from "next/server";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { callClaude } from "../../../../lib/claude";
import { consumeDailyMessage, DAILY_MESSAGE_LIMIT } from "../../../../lib/usage";
import { loadCompany } from "../../../../lib/valuation/data";
import { proposeAssumptions, proposeDdmAssumptions } from "../../../../lib/valuation/assumptions";

// Claude proposes forward rates (growth, margin, WACC, terminal growth) for
// DCF, reverse DCF and Model Forward P/E, or (kind: "ddm") dividend growth
// and cost of equity for the dividend discount model. Counts as one AI message toward
// the daily limit. The company data is loaded here on the server, so Claude
// only ever sees real figures and never supplies any.
export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to run this method." }, { status: 401 });
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const company = await loadCompany(supabase, body?.ticker || "");
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    const hasKey = !!process.env.ANTHROPIC_API_KEY;
    const propose = body?.kind === "ddm" ? proposeDdmAssumptions : proposeAssumptions;
    const out = await propose(company, {
      consume: hasKey ? () => consumeDailyMessage(supabase, DAILY_MESSAGE_LIMIT) : async () => ({ allowed: false, used: 0, limit: DAILY_MESSAGE_LIMIT }),
      ask: (system, text) => callClaude(system, [{ role: "user", content: text }], 600),
    });
    return NextResponse.json(out);
  } catch {
    return NextResponse.json({ error: "Couldn't prepare assumptions. Please try again." }, { status: 500 });
  }
}
