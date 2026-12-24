import { NextResponse } from "next/server";
import { valuationGate } from "../../../../lib/valuationGate";
import { companyAllowed } from "../../../../lib/valuationAccess";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";

// Tickers for the ticker tape, without prices. Public pages show only
// Narwhal API prices, fetched when someone opens a company; the tape opens
// no company, so it shows none (the stored Finnhub prices are for admin use
// only). Free (no AI).
const TAPE = [
  "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "BRK-B", "AVGO", "TSLA", "JPM", "V", "LLY", "WMT", "MA", "XOM",
  "ORCL", "COST", "PG", "JNJ", "HD", "KO", "NFLX", "BAC", "CVX", "MRK", "PEP", "CAT", "NEE", "PGR", "MU",
].map((ticker) => ({ ticker, price: null }));

export async function GET() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to see companies." }, { status: 401 });
  const { access, blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  return NextResponse.json({ tape: TAPE.filter((t) => companyAllowed(access, t)) });
}
