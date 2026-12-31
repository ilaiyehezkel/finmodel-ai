import { NextResponse } from "next/server";
import { valuationGate, companyBlocked } from "../../../../lib/valuationGate";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { cleanQuery } from "../../../../lib/valuation/data";
import { marketReader } from "../../../../lib/valuation/marketReader";
import { heldAnswer, heldNow } from "../../../../lib/market/held";
import { loadCapital } from "../../../../lib/valuation/capitalStore";

// Capital allocation and insider trades for one company (Management page).
//   GET ?ticker=X   share count, buyback prices and Form 4 insider trades,
//                   all from SEC data. No AI, so no daily message is used.
// Same gates as every valuation route: signed in, and on the allowlist or
// in the beta (S&P 500 companies only).
// Cached SEC data is written with the secret key only.
export const maxDuration = 300;

// Read with the secret key after the checks above: beta users can't read
// the market tables themselves (lib/valuation/marketReader.js).
async function findCompany(supabase, ticker) {
  const t = cleanQuery(ticker).toUpperCase().replace(/\./g, "-");
  if (!t) return null;
  const { data, error } = await marketReader(supabase).from("companies").select("cik, ticker, name, last_period_end").eq("ticker", t).maybeSingle();
  if (error) throw error;
  if (data && (await heldNow(marketReader(supabase))).has(data.cik)) return { held: heldAnswer(data) };
  return data;
}

export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to see how the company spends its cash and insider trades." }, { status: 401 });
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
    if (!process.env.SEC_USER_AGENT) return NextResponse.json({ error: "Company reports aren't available right now." }, { status: 503 });
    const result = await loadCapital(company, { reader: supabase });
    return NextResponse.json({ result });
  } catch {
    return NextResponse.json({ error: "Couldn't load the company's reports. Please try again." }, { status: 500 });
  }
}
