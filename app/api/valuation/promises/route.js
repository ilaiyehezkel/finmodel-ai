import { NextResponse } from "next/server";
import { valuationGate, companyBlocked } from "../../../../lib/valuationGate";
import { agreementRequired } from "../../../../lib/legalServer";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { consumeDailyMessage, DAILY_MESSAGE_LIMIT } from "../../../../lib/usage";
import { cleanQuery } from "../../../../lib/valuation/data";
import { marketReader } from "../../../../lib/valuation/marketReader";
import { heldAnswer, heldNow } from "../../../../lib/market/held";
import { readCachedResult, latestTrackerAccession, runTracker, adminClient } from "../../../../lib/valuation/promiseStore";
import { progressResponse } from "../../../../lib/progressStream";
import { aiGate, refundMessage, isAIUnavailable, isAIPaused } from "../../../../lib/ai";
import { recheckReply } from "../../../../lib/valuation/promisesRecheck";

// Management promise tracker for one company.
//   GET  ?ticker=X            the cached result, if any, and whether a newer
//                             filing has arrived since (no AI, no limit used).
//   POST { ticker }           runs the tracker when there is no result or a
//                             newer filing; counts as one AI message.
// Same gates as every valuation route: signed in, and on the allowlist or
// in the beta (S&P 500 companies only); the
// run also needs the terms accepted. Results are stored with the secret key only, so users can
// never write promises or evidence themselves.
export const maxDuration = 300;

const INCOMPLETE_TEXT = "The AI service didn't answer for part of the run, so nothing was saved. Please try again later.";
const LIMIT_TEXT = `You've used all ${DAILY_MESSAGE_LIMIT} of today's AI messages. Running the tracker uses one. Your allowance resets at midnight UTC.`;

// Read with the secret key after the checks above: beta users can't read
// the market tables themselves (lib/valuation/marketReader.js).
async function findCompany(supabase, ticker) {
  const t = cleanQuery(ticker).toUpperCase().replace(/\./g, "-");
  if (!t) return null;
  const { data, error } = await marketReader(supabase).from("companies").select("cik, ticker, name, fiscal_year_end, last_period_end").eq("ticker", t).maybeSingle();
  if (error) throw error;
  if (data && (await heldNow(marketReader(supabase))).has(data.cik)) return { held: heldAnswer(data) };
  return data;
}

// What the browser gets: everything except run costs and timings.
function forClient(result, latest) {
  if (!result) return { result: null, stale: false };
  const { cost, seconds, ...rest } = result;
  return { result: rest, stale: !!(latest && result.latestAccession && latest !== result.latestAccession) };
}

// Reading a stored result is browsing, like loading company data; running
// the tracker uses AI, so POST also needs the terms accepted.
export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to see the management tracker." }, { status: 401 });
  const { access, blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  try {
    const params = new URL(req.url).searchParams;
    const ticker = params.get("ticker");
    const notInBeta = companyBlocked(access, { ticker });
    if (notInBeta) return notInBeta;
    const company = await findCompany(supabase, ticker);
    if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
    if (company.held) return NextResponse.json(company.held, { status: 404 });
    const notThisOne = companyBlocked(access, company);
    if (notThisOne) return notThisOne;
    const hidden = recheckReply("GET");
    if (hidden) return NextResponse.json(hidden.body, { status: hidden.status });
    const result = await readCachedResult(company.cik);
    const latest = result && params.get("fresh") !== "0" ? await latestTrackerAccession(company.cik) : null;
    return NextResponse.json(forClient(result, latest));
  } catch {
    return NextResponse.json({ error: "Couldn't load the tracker. Please try again." }, { status: 500 });
  }
}

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to run the management tracker." }, { status: 401 });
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
    // Before anything that reads the saved result, uses a message or spends.
    const hidden = recheckReply("POST");
    if (hidden) return NextResponse.json(hidden.body, { status: hidden.status });
    if (!process.env.ANTHROPIC_API_KEY || !process.env.SEC_USER_AGENT || !adminClient()) {
      return NextResponse.json({ error: "The tracker isn't available right now." }, { status: 503 });
    }
    // Cached and nothing new filed since: return it without using a message.
    const cached = await readCachedResult(company.cik);
    const latest = await latestTrackerAccession(company.cik);
    if (cached && (!latest || latest === cached.latestAccession)) return NextResponse.json(forClient(cached, latest));

    // AI unavailable, or today's AI budget spent: a friendly message, and
    // the cached result (if any) without using a message.
    const paused = await aiGate("promise-extract", { what: "The management tracker" });
    if (paused) return NextResponse.json({ ...(cached ? forClient(cached, latest) : {}), error: paused.message, aiUnavailable: true }, { status: cached ? 200 : 503 });

    const usage = await consumeDailyMessage(supabase, DAILY_MESSAGE_LIMIT);
    if (!usage.allowed) return NextResponse.json({ error: LIMIT_TEXT, limitReached: true }, { status: 429 });
    // With { stream: true } the browser gets progress lines while it runs.
    const run = async (progress) => {
      try {
        const result = await runTracker(company, { reader: marketReader(supabase), progress });
        return { status: 200, body: forClient(result, result.latestAccession) };
      } catch (err) {
        if (isAIUnavailable(err) || isAIPaused(err)) {
          await refundMessage(user.id);
          return { status: 503, body: { error: err.message, aiUnavailable: true } };
        }
        if (err?.name === "TrackerIncomplete") return { status: 502, body: { error: INCOMPLETE_TEXT } };
        return { status: 500, body: { error: "Couldn't run the tracker. Please try again." } };
      }
    };
    if (body?.stream === true) return progressResponse(run);
    const out = await run(() => {});
    return NextResponse.json(out.body, { status: out.status });
  } catch (err) {
    if (err?.name === "TrackerIncomplete") return NextResponse.json({ error: INCOMPLETE_TEXT }, { status: 502 });
    return NextResponse.json({ error: "Couldn't run the tracker. Please try again." }, { status: 500 });
  }
}
