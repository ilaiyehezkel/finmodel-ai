import { NextResponse } from "next/server";
import { valuationGate, companyBlocked } from "../../../../lib/valuationGate";
import { agreementRequired } from "../../../../lib/legalServer";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { aiText, aiSaved, aiGate, refundMessage } from "../../../../lib/ai";
import { consumeDailyMessage, DAILY_MESSAGE_LIMIT } from "../../../../lib/usage";
import { loadCompany } from "../../../../lib/valuation/data";
import { proposeFor, PROPOSAL_KINDS } from "../../../../lib/valuation/assumptions";
import { loadGuidanceSources } from "../../../../lib/valuation/guidanceStore";
import { narwhalPriceService } from "../../../../lib/market/narwhalStore";
import { marketReader } from "../../../../lib/valuation/marketReader";
import { companyLimited } from "../../../../lib/companyLimit";

// The AI suggests forward rates for one kind of method: "dcf" (DCF, reverse
// DCF and Model Forward P/E), "ddm", "total-payout" or "justified-pb".
// Counts as one AI message toward the daily limit. The company data is
// loaded here on the server, so the AI only ever sees real figures and never
// supplies any. Short excerpts from the latest earnings release and 10-K/10-Q
// inform the rates; each rate cites its source. No Finnhub news: Finnhub is
// for admin use only. The price is Narwhal API's previous close.
export const maxDuration = 60;

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to run this method." }, { status: 401 });
  const { access, blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  const blocked = await agreementRequired(supabase, user);
  if (blocked) return blocked;
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Something was wrong with that request. Please try again." }, { status: 400 });
  }
  const notInBeta = companyBlocked(access, { ticker: body?.ticker });
  if (notInBeta) return notInBeta;
  const db = marketReader(supabase);
  const tooMany = await companyLimited(db === supabase ? null : db, user, body?.ticker || "");
  if (tooMany) return tooMany;
  try {
    const company = await loadCompany(db, body?.ticker || "", { prices: narwhalPriceService() });
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    const notThisOne = companyBlocked(access, company);
    if (notThisOne) return notThisOne;
    const kind = Object.hasOwn(PROPOSAL_KINDS, body?.kind) ? body.kind : "dcf";
    const hasKey = !!process.env.ANTHROPIC_API_KEY;
    const sources = hasKey ? await loadGuidanceSources(company).catch(() => []) : [];
    const out = await proposeFor(kind, company, {
      consume: hasKey ? () => consumeDailyMessage(supabase, DAILY_MESSAGE_LIMIT) : async () => ({ allowed: false, used: 0, limit: DAILY_MESSAGE_LIMIT }),
      // Haiku first, Sonnet if the reply fails our checks; the same company
      // data and excerpts give the cached answer instead of a new call.
      ask: (system, text, validate) => aiText("assumptions", { system, messages: [{ role: "user", content: text }], validate, cache: true }),
      saved: (system, text) => aiSaved("assumptions", { system, messages: [{ role: "user", content: text }] }),
      gate: () => aiGate("assumptions", { what: "AI-suggested assumptions" }),
      refund: () => refundMessage(user.id),
      sources,
    });
    return NextResponse.json(out);
  } catch (err) {
    // No longer listed or covered (lib/market/held.js).
    if (err?.name === "HeldCompany") return NextResponse.json(err.answer, { status: 404 });
    return NextResponse.json({ error: "Couldn't prepare assumptions. Please try again." }, { status: 500 });
  }
}
