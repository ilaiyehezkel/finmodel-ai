import { correctClass } from "../../../../lib/market/companyClass";
import { NextResponse } from "next/server";
import { valuationGate, companyBlocked } from "../../../../lib/valuationGate";
import { agreementRequired } from "../../../../lib/legalServer";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { consumeDailyMessage, DAILY_MESSAGE_LIMIT } from "../../../../lib/usage";
import { cleanQuery } from "../../../../lib/valuation/data";
import { marketReader } from "../../../../lib/valuation/marketReader";
import { heldAnswer, heldNow } from "../../../../lib/market/held";
import { adminClient, latestTenK, readMoatRow, loadNumbers, runEvidence, evidenceStale } from "../../../../lib/valuation/moatStore";
import { progressResponse } from "../../../../lib/progressStream";
import { aiGate, refundMessage, isAIUnavailable, isAIPaused } from "../../../../lib/ai";

// The Moat page for one company.
//   GET  ?ticker=X     the numbers (code only, computed when missing or
//                      older than the latest 10-K), the stored filing
//                      evidence, and whether it needs a refresh. No AI.
//   POST { ticker }    reads the filings. The first read uses one daily AI
//                      message; a refresh after a new 10-K doesn't.
// Same gates as every valuation route: signed in, and on the allowlist or
// in the beta (S&P 500 companies only); reading
// filings also needs the terms accepted. Results are stored with the secret
// key only, so users can never write evidence themselves.
export const maxDuration = 300;

const INCOMPLETE_TEXT = "The AI service didn't answer for part of the read, so nothing was saved. Please try again later.";
const LIMIT_TEXT = `You've used all ${DAILY_MESSAGE_LIMIT} of today's AI messages. Reading the filings uses one. Your allowance resets at midnight UTC.`;

// Read with the secret key after the checks above: beta users can't read
// the market tables themselves (lib/valuation/marketReader.js).
async function findCompany(supabase, ticker) {
  const t = cleanQuery(ticker).toUpperCase().replace(/\./g, "-");
  if (!t) return null;
  const { data, error } = await marketReader(supabase).from("companies").select("cik, ticker, name, industry, sector, is_financial, last_period_end").eq("ticker", t).maybeSingle();
  if (error) throw error;
  if (data && (await heldNow(marketReader(supabase))).has(data.cik)) return { held: heldAnswer(data) };
  return correctClass(data);
}

// Evidence for the browser: without run costs and timings.
function clientEvidence(e) {
  if (!e) return null;
  const { cost, seconds, ...rest } = e;
  return rest;
}

export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to see the moat page." }, { status: 401 });
  const { access, blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  try {
    const ticker = new URL(req.url).searchParams.get("ticker");
    const notInBeta = companyBlocked(access, { ticker });
    if (notInBeta) return notInBeta;
    const company = await findCompany(supabase, ticker);
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    if (company.held) return NextResponse.json(company.held, { status: 404 });
    const notThisOne = companyBlocked(access, company);
    if (notThisOne) return notThisOne;
    const db = adminClient();
    const [tenK, row] = await Promise.all([latestTenK(db, company.cik), readMoatRow(db, company.cik)]);
    // company_metrics is server-only: read with the secret key.
    const numbers = await loadNumbers(company, { reader: db || supabase, db, tenK, row });
    return NextResponse.json({ numbers, evidence: clientEvidence(row?.evidence), stale: evidenceStale(row, tenK), latestTenK: tenK });
  } catch {
    return NextResponse.json({ error: "Couldn't load the moat page. Please try again." }, { status: 500 });
  }
}

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to read the reports." }, { status: 401 });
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
  try {
    const ticker = body?.ticker;
    const notInBeta = companyBlocked(access, { ticker });
    if (notInBeta) return notInBeta;
    const company = await findCompany(supabase, ticker);
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    if (company.held) return NextResponse.json(company.held, { status: 404 });
    const notThisOne = companyBlocked(access, company);
    if (notThisOne) return notThisOne;
    const db = adminClient();
    if (!process.env.ANTHROPIC_API_KEY || !process.env.SEC_USER_AGENT || !db) {
      return NextResponse.json({ error: "Reading reports isn't available right now." }, { status: 503 });
    }
    const [tenK, row] = await Promise.all([latestTenK(db, company.cik), readMoatRow(db, company.cik)]);
    const stale = evidenceStale(row, tenK);
    if (row?.evidence && !stale) return NextResponse.json({ evidence: clientEvidence(row.evidence), stale: false });

    const paused = await aiGate("moat-extract", { what: "Reading filings for the moat page" });
    if (paused) return NextResponse.json({ evidence: clientEvidence(row?.evidence), stale, error: paused.message, aiUnavailable: true }, { status: row?.evidence ? 200 : 503 });

    // A refresh after a new 10-K is FinModel's upkeep, not the user's request.
    const charge = !row?.evidence;
    if (charge) {
      const usage = await consumeDailyMessage(supabase, DAILY_MESSAGE_LIMIT);
      if (!usage.allowed) return NextResponse.json({ error: LIMIT_TEXT, limitReached: true }, { status: 429 });
    }
    // With { stream: true } the browser gets progress lines while it reads.
    const run = async (progress) => {
      try {
        const evidence = await runEvidence(company, { db, progress });
        return { status: 200, body: { evidence: clientEvidence(evidence), stale: false } };
      } catch (err) {
        if (charge) await refundMessage(user.id);
        if (isAIUnavailable(err) || isAIPaused(err)) return { status: 503, body: { error: err.message, aiUnavailable: true } };
        if (err?.name === "EvidenceIncomplete") return { status: 502, body: { error: INCOMPLETE_TEXT } };
        return { status: 500, body: { error: "Couldn't read the reports. Please try again." } };
      }
    };
    if (body?.stream === true) return progressResponse(run);
    const out = await run(() => {});
    return NextResponse.json(out.body, { status: out.status });
  } catch (err) {
    if (err?.name === "EvidenceIncomplete") return NextResponse.json({ error: INCOMPLETE_TEXT }, { status: 502 });
    return NextResponse.json({ error: "Couldn't read the reports. Please try again." }, { status: 500 });
  }
}
