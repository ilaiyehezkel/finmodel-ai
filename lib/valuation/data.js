// Loads companies and peer groups from Supabase for the valuation feature.
// Works with any Supabase client; RLS lets signed-in users read market data.

import { COMPARISON } from "./compute.js";
import { validStatValue, MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { companyTraits } from "./traits.js";
import { methodFit } from "./fit.js";
import { discountRates } from "./discountRates.js";
import { metricsNeedingPeers, manualGroupFor, resolvePeerGroups, applyPeerFit, industryUnlikeSector } from "./peers.js";
import {
  PRICE_STATS, PEER_COMPANY_COLS, PEER_METRIC_COLS, stripPriceFields, peerRow, couldUsePrice,
  levelsNeeded, priceStats, pricePeers, priceCompany, peerValue, statsFor, MIN_PEER_COVERAGE,
} from "./marketPrices.js";

const PEER_SELECT = `${PEER_COMPANY_COLS}, company_metrics(${PEER_METRIC_COLS})`;

// Strips characters that have meaning in PostgREST filters.
export function cleanQuery(q) {
  return String(q || "").replace(/[^A-Za-z0-9 .&'-]/g, "").trim().slice(0, 40);
}

export async function searchCompanies(supabase, q, limit = 8) {
  const query = cleanQuery(q);
  if (!query) return [];
  const upper = query.toUpperCase().replace(/\./g, "-");
  const cols = "ticker, name, sector, industry";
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
    .slice(0, limit);
}

// Everything the valuation methods need for one company. Selects every
// column so the app keeps working before and after new columns are added.
//
// `prices`: the Narwhal price service (lib/market/narwhalStore.js). The
// stored Finnhub price and every multiple built on it are always removed;
// with a service, they're rebuilt from Narwhal closes (marketPrices.js).
// Without one, the company has no price and no price-based statistics.
export async function loadCompany(supabase, ticker, { prices = null } = {}) {
  const t = String(ticker || "").toUpperCase().replace(/\./g, "-");
  const { data: co, error } = await supabase.from("companies").select("*").eq("ticker", t).maybeSingle();
  if (error) throw error;
  if (!co) return null;
  const [metrics, fy, ttm, stats] = await Promise.all([
    supabase.from("company_metrics").select("*").eq("cik", co.cik).maybeSingle(),
    supabase.from("financials").select("*").eq("cik", co.cik).eq("period_type", "FY").order("period_end", { ascending: false }).limit(11),
    supabase.from("financials").select("*").eq("cik", co.cik).eq("period_type", "TTM").order("period_end", { ascending: false }).limit(1),
    supabase.from("sector_stats").select("level, group_name, metric, p25, median, p75, n, computed_at")
      .or(`and(level.eq.industry,group_name.eq."${co.industry}"),and(level.eq.sector,group_name.eq."${co.sector}")`),
  ]);
  for (const r of [metrics, fy, ttm, stats]) if (r.error) throw r.error;
  const fund = metrics.data || {};
  let m = stripPriceFields(fund);
  let allStats = (stats.data || []).filter((s) => !PRICE_STATS.includes(s.metric));
  let price = null;
  let priceDate = null;
  let priceNote = null;
  let peerPrices = null;
  let peerPricesMissing = false;
  if (prices) {
    const self = { ...co, fund };
    const own = await priceCompany(prices, self);
    // Without the company's own price, no method compares with peers, so no
    // peer prices are bought.
    if (own.pm) {
      price = own.price;
      priceDate = own.priceDate;
      priceNote = own.priceNote;
      m = { ...m, ...own.pm, price: own.price, price_time: null };
      peerPrices = prices;
      const peerStats = await narwhalPeerStats(supabase, co, { ...self, pm: own.pm }, prices);
      peerPricesMissing = peerStats === null;
      allStats = [...allStats, ...(peerStats || [])];
    }
  }
  const fyRows = (fy.data || []).slice().reverse().map(stripSources);
  const ttmRow = stripSources(ttm.data?.[0] || {});
  // Traits stored by the pipeline, with any trait it didn't store yet
  // (added since the last refresh) computed here from the same rows. Labels
  // are always recomputed with the current rules, so a rule change applies
  // without waiting for the next refresh.
  const traits = { ...companyTraits({ fy: fyRows, ttm: ttmRow, isFinancial: co.is_financial }), ...(m.traits || {}) };
  const peerGroups = peerPricesMissing ? {} : await loadPeerGroups(supabase, co, allStats, peerPrices);
  return {
    cik: co.cik, ticker: co.ticker, name: co.name, exchange: co.exchange, sector: co.sector, industry: co.industry, sic: co.sic ?? null,
    is_financial: co.is_financial, fiscal_year_end: co.fiscal_year_end, ads_ratio: co.ads_ratio ?? null, share_classes: co.share_classes ?? null,
    m,
    // The previous trading day's close from Narwhal API (never a live price),
    // the date of that close, and a note when the monthly credit limit kept
    // an older saved close.
    price,
    priceDate,
    priceNote,
    priceSource: price != null ? "Narwhal API" : null,
    priceTime: null,
    priceStale: false,
    // Too few peers had a Narwhal price to compare with fairly.
    peerPricesMissing,
    fy: fyRows,
    ttm: ttmRow,
    stats: allStats,
    traits,
    peerGroups,
    fit: applyPeerFit(methodFit(traits), peerGroups),
    // Default discount rates: Damodaran's industry data adjusted for the
    // company's debt (SEC balance sheet). No market prices are used.
    discount: discountRates({ ...co, m }),
  };
}

// P/E, EV/EBITDA and EV/Sales statistics for the company's industry (or
// sector, when the industry is too small) from each peer's Narwhal close.
async function narwhalPeerStats(supabase, co, selfPriced, prices) {
  const { data, error } = await supabase.from("companies").select(PEER_SELECT).eq("sector", co.sector).limit(2000);
  if (error) throw error;
  const rows = (data || []).map(peerRow).filter((r) => r.cik !== co.cik);
  const levels = levelsNeeded(co, rows);
  const metrics = statsFor(co);
  const pick = (all) => rows.filter((r) => (all || r.industry === co.industry) && metrics.some((m) => couldUsePrice(r, m)));
  const run = async (all) => {
    const priced = await pricePeers(prices, pick(all));
    // Too many peers without a price (a failed request, or the monthly
    // limit before they were ever saved): no statistic rather than a skewed one.
    if (priced.coverage < MIN_PEER_COVERAGE) return { stats: [], dates: null, incomplete: true };
    return { stats: priceStats(co, [...priced.rows, selfPriced], { sectorPriced: all }), dates: priced.dates };
  };
  // An industry unlike its sector falls back to a custom peer group
  // (loadPeerGroups), never the sector, so the sector isn't priced.
  const unlike = industryUnlikeSector(co);
  const sectorNeeded = !unlike && Object.values(levels).includes("sector");
  let out = await run(sectorNeeded);
  // Fewer valid values than expected (e.g. negative enterprise values): the
  // sector is the fallback, so price it too.
  if (out.incomplete) return null;
  if (!unlike && !sectorNeeded && metrics.some((metric) => !(out.stats.find((s) => s.level === "industry" && s.metric === metric)?.n >= MIN_INDUSTRY_COMPANIES))) {
    out = await run(true);
  }
  const computedAt = new Date().toISOString();
  return out.stats.map((s) => ({ ...s, computed_at: computedAt, close_dates: out.dates }));
}

// Custom peer groups (lib/valuation/peers.js) for a company whose industry
// is too small and very different from its sector; {} otherwise.
// Peer multiples come from Narwhal closes; without a price service there are
// none, so no custom group has enough peers.
async function loadPeerGroups(supabase, co, stats, prices) {
  if (!metricsNeedingPeers(co, stats).length) return {};
  const cols = PEER_SELECT;
  const repriced = new Map();
  const flat = (res) => {
    if (res.error) throw res.error;
    return (res.data || []).map((r) => {
      const pm = repriced.get(r.ticker);
      return { ticker: r.ticker, name: r.name, sic: r.sic, pe: pm?.pe ?? null, ev_ebitda: pm?.ev_ebitda ?? null, ev_sales: pm?.ev_sales ?? null };
    });
  };
  const manual = manualGroupFor(co);
  const lo = Math.floor(co.sic / 10) * 10;
  const [manualRes, sic4Res, sic3Res] = await Promise.all([
    manual ? supabase.from("companies").select(cols).in("ticker", manual.tickers) : Promise.resolve({ data: [] }),
    supabase.from("companies").select(cols).eq("sic", co.sic).limit(2000),
    supabase.from("companies").select(cols).gte("sic", lo).lte("sic", lo + 9).limit(2000),
  ]);
  if (prices) {
    const seen = new Set();
    const rows = [manualRes, sic4Res, sic3Res].flatMap((r) => r.data || []).map(peerRow)
      .filter((r) => r.cik !== co.cik && couldUsePrice(r) && !seen.has(r.cik) && seen.add(r.cik));
    const priced = await pricePeers(prices, rows);
    if (priced.coverage >= MIN_PEER_COVERAGE) for (const r of priced.rows) repriced.set(r.ticker, r.pm);
  }
  return resolvePeerGroups(co, stats, { manualRows: flat(manualRes), sic4Rows: flat(sic4Res), sic3Rows: flat(sic3Res) });
}

// Drops the _src / _tag columns (filing and tag ids) the methods don't use.
function stripSources(row) {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !k.endsWith("_src") && !k.endsWith("_tag")));
}

// The companies behind a peer statistic, with each one's value, from Narwhal
// closes (none without a price service).
export async function loadPeers(supabase, c, methodId, level, { prices = null } = {}) {
  const spec = COMPARISON[methodId === "forward-pe" ? "pe" : methodId];
  if (!spec || !prices) return [];
  const column = level === "sector" ? "sector" : "industry";
  const group = level === "sector" ? c.sector : c.industry;
  const { data, error } = await supabase.from("companies").select(PEER_SELECT).eq(column, group).limit(2000);
  if (error) throw error;
  const metric = methodId === "pb" ? "pb" : spec.stat;
  // The company itself is priced already (1-day limit); its row uses that.
  const rows = (data || []).map(peerRow).filter((r) => r.cik !== c.cik && couldUsePrice(r, metric));
  const res = await pricePeers(prices, rows);
  if (res.coverage < MIN_PEER_COVERAGE) return [];
  const priced = res.rows;
  const self = (data || []).map(peerRow).find((r) => r.cik === c.cik);
  if (self && c.price > 0) priced.push({ ...self, pm: c.m });
  return priced
    .map((r) => ({ ticker: r.ticker, name: r.name, value: peerValue(r.pm, r.fund, methodId, spec.stat) }))
    .filter((p) => validStatValue("pe", p.value)) // positive and finite
    .sort((a, b) => a.value - b.value);
}
