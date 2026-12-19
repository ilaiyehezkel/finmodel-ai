import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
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
  const limited = rateLimited(user);
  if (limited) return limited;
  return NextResponse.json({ tape: TAPE });
}
