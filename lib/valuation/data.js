// Loads companies and peer groups from Supabase for the valuation feature.
// Works with any Supabase client; RLS lets signed-in users read market data.

import { COMPARISON } from "./compute.js";
import { validStatValue } from "../market/sectors.js";
import { companyTraits } from "./traits.js";
import { methodFit } from "./fit.js";
import { discountRates } from "./discountRates.js";
import { metricsNeedingPeers, manualGroupFor, resolvePeerGroups, applyPeerFit } from "./peers.js";

// Strips characters that have meaning in PostgREST filters.
export function cleanQuery(q) {
  return String(q || "").replace(/[^A-Za-z0-9 .&'-]/g, "").trim().slice(0, 40);
}

export async function searchCompanies(supabase, q, limit = 8) {
  const query = cleanQuery(q);
  if (!query) return [];
  const upper = query.toUpperCase().replace(/\./g, "-");
  const cols = "ticker, name, sector, industry, company_metrics(market_cap)";
  const [exact, byText] = await Promise.all([
    supabase.from("companies").select(cols).eq("ticker", upper).limit(1),
    supabase.from("companies").select(cols)
      .or(`ticker.ilike.${upper}%,name.ilike.%${query}%`).order("ticker").limit(limit * 3),
  ]);
  if (exact.error) throw exact.error;
  if (byText.error) throw byText.error;
  // Exact ticker first, then tickers starting with the text, then names.
  const seen = new Set();
  const rank = (r) => (r.ticker === upper ? 0 : r.ticker.startsWith(upper) ? 1 : 2);
  return [...(exact.data || []), ...(byText.data || [])]
    .filter((r) => !seen.has(r.ticker) && seen.add(r.ticker))
    .sort((a, b) => rank(a) - rank(b) || a.ticker.length - b.ticker.length || a.ticker.localeCompare(b.ticker))
    .slice(0, limit)
    .map(({ company_metrics: cm, ...r }) => ({ ...r, market_cap: (Array.isArray(cm) ? cm[0] : cm)?.market_cap ?? null }));
}

// Everything the valuation methods need for one company. Selects every
// column so the app keeps working before and after new columns are added.
export async function loadCompany(supabase, ticker) {
  const t = String(ticker || "").toUpperCase().replace(/\./g, "-");
  const { data: co, error } = await supabase.from("companies").select("*").eq("ticker", t).maybeSingle();
  if (error) throw error;
  if (!co) return null;
  const [metrics, priceRow, fy, ttm, stats] = await Promise.all([
    supabase.from("company_metrics").select("*").eq("cik", co.cik).maybeSingle(),
    supabase.from("prices").select("price, price_time, is_stale").eq("cik", co.cik).maybeSingle(),
    supabase.from("financials").select("*").eq("cik", co.cik).eq("period_type", "FY").order("period_end", { ascending: false }).limit(11),
    supabase.from("financials").select("*").eq("cik", co.cik).eq("period_type", "TTM").order("period_end", { ascending: false }).limit(1),
    supabase.from("sector_stats").select("level, group_name, metric, p25, median, p75, n, computed_at")
      .or(`and(level.eq.industry,group_name.eq."${co.industry}"),and(level.eq.sector,group_name.eq."${co.sector}")`),
  ]);
  for (const r of [metrics, priceRow, fy, ttm, stats]) if (r.error) throw r.error;
  const m = metrics.data || {};
  const fyRows = (fy.data || []).slice().reverse().map(stripSources);
  const ttmRow = stripSources(ttm.data?.[0] || {});
  // Traits stored by the pipeline, with any trait it didn't store yet
  // (added since the last refresh) computed here from the same rows. Labels
  // are always recomputed with the current rules, so a rule change applies
  // without waiting for the next refresh.
  const traits = { ...companyTraits({ fy: fyRows, ttm: ttmRow, isFinancial: co.is_financial }), ...(m.traits || {}) };
  const peerGroups = await loadPeerGroups(supabase, co, stats.data || []);
  return {
    cik: co.cik, ticker: co.ticker, name: co.name, exchange: co.exchange, sector: co.sector, industry: co.industry, sic: co.sic ?? null,
    is_financial: co.is_financial, fiscal_year_end: co.fiscal_year_end, ads_ratio: co.ads_ratio ?? null, share_classes: co.share_classes ?? null,
    m,
    // The price market cap was calculated with, so price × shares stays consistent.
    price: m.price ?? priceRow.data?.price ?? null,
    priceTime: m.price_time ?? priceRow.data?.price_time ?? null,
    priceStale: !!priceRow.data?.is_stale,
    fy: fyRows,
    ttm: ttmRow,
    stats: stats.data || [],
    traits,
    peerGroups,
    fit: applyPeerFit(methodFit(traits), peerGroups),
    // Default discount rates: Damodaran's industry data adjusted for the
    // company's debt (SEC balance sheet). No market prices are used.
    discount: discountRates({ ...co, m }),
  };
}

// Custom peer groups (lib/valuation/peers.js) for a company whose industry
// is too small and very different from its sector; {} otherwise.
async function loadPeerGroups(supabase, co, stats) {
  if (!metricsNeedingPeers(co, stats).length) return {};
  const cols = "ticker, name, sic, company_metrics(pe, ev_ebitda, ev_sales)";
  const flat = (res) => {
    if (res.error) throw res.error;
    return (res.data || []).map((r) => {
      const mm = Array.isArray(r.company_metrics) ? r.company_metrics[0] : r.company_metrics;
      return { ticker: r.ticker, name: r.name, sic: r.sic, pe: mm?.pe ?? null, ev_ebitda: mm?.ev_ebitda ?? null, ev_sales: mm?.ev_sales ?? null };
    });
  };
  const manual = manualGroupFor(co);
  const lo = Math.floor(co.sic / 10) * 10;
  const [manualRes, sic4Res, sic3Res] = await Promise.all([
    manual ? supabase.from("companies").select(cols).in("ticker", manual.tickers) : Promise.resolve({ data: [] }),
    supabase.from("companies").select(cols).eq("sic", co.sic).limit(2000),
    supabase.from("companies").select(cols).gte("sic", lo).lte("sic", lo + 9).limit(2000),
  ]);
  return resolvePeerGroups(co, stats, { manualRows: flat(manualRes), sic4Rows: flat(sic4Res), sic3Rows: flat(sic3Res) });
}

// Drops the _src / _tag columns (filing and tag ids) the methods don't use.
function stripSources(row) {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !k.endsWith("_src") && !k.endsWith("_tag")));
}

// The companies behind a peer statistic, with each one's value.
export async function loadPeers(supabase, c, methodId, level) {
  const spec = COMPARISON[methodId === "forward-pe" ? "pe" : methodId];
  if (!spec) return [];
  const column = level === "sector" ? "sector" : "industry";
  const group = level === "sector" ? c.sector : c.industry;
  const { data, error } = await supabase.from("companies")
    .select("ticker, name, company_metrics(pe, ev_ebitda, ev_sales, market_cap, total_equity)")
    .eq(column, group).limit(2000);
  if (error) throw error;
  const value = (mm) => (methodId === "pb" ? (mm?.total_equity > 0 && mm?.market_cap > 0 ? mm.market_cap / mm.total_equity : null) : mm?.[spec.stat]);
  return (data || [])
    .map((r) => {
      const mm = Array.isArray(r.company_metrics) ? r.company_metrics[0] : r.company_metrics;
      return { ticker: r.ticker, name: r.name, value: value(mm) };
    })
    .filter((p) => validStatValue("pe", p.value)) // positive and finite
    .sort((a, b) => a.value - b.value);
}
