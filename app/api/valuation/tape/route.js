import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { canUseValuation } from "../../../../lib/valuationAccess";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";

// The largest companies by market cap with their latest price, for the
// ticker tape. Only users on the valuation allowlist get prices; everyone
// else gets tickers only. Free (no AI).
const FALLBACK_TAPE = [
  "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "BRK-B", "AVGO", "TSLA", "JPM", "V", "LLY", "WMT", "MA", "XOM",
  "ORCL", "COST", "PG", "JNJ", "HD", "KO", "NFLX", "BAC", "CVX", "MRK", "PEP", "CAT", "NEE", "PGR", "MU",
].map((ticker) => ({ ticker, price: null }));

export async function GET() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const limited = rateLimited(user);
  if (limited) return limited;
  if (!(await canUseValuation(supabase, user))) return NextResponse.json({ tape: FALLBACK_TAPE });
  const { data, error } = await supabase.from("company_metrics")
    .select("price, market_cap, companies(ticker)")
    .not("market_cap", "is", null).order("market_cap", { ascending: false }).limit(36);
  if (error || !data?.length) return NextResponse.json({ tape: FALLBACK_TAPE });
  const tape = data
    .map((r) => ({ ticker: (Array.isArray(r.companies) ? r.companies[0] : r.companies)?.ticker, price: r.price ?? null }))
    .filter((r) => r.ticker);
  return NextResponse.json({ tape });
}
