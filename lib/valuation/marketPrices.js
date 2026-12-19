// Public pages show Narwhal API prices only (lib/market/narwhal.js). The
// nightly pipeline still stores Finnhub prices and the multiples built on
// them (company_metrics, sector_stats); those are for admin use and are
// removed here before anything reaches a public page. Everything that uses
// a price is rebuilt from Narwhal closes:
//   • the company's price, market cap, P/E, EV/EBITDA, EV/Sales, dividend
//     yield and the market-cap check (key stats, price vs range, reverse DCF)
//   • the peer statistics (P/E, EV/EBITDA, EV/Sales low / median / high) and
//     the custom peer groups, from each peer's own Narwhal close
//   • the peer lists (including price-to-book for banks and insurers)
// A peer without a Narwhal close is left out of the statistics.

import { priceMetrics } from "../market/metrics.js";
import { computeGroupStats, validStatValue, MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { normalizeSymbol, shareCountMismatch, MAX_MARKET_CAP_TO_FLOAT } from "../market/shareClasses.js";
import { OWN_TTL_MS, PEER_TTL_MS } from "../market/narwhal.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export const PRICE_STATS = ["pe", "ev_ebitda", "ev_sales"];
// company_metrics columns that come from (Finnhub) prices.
export const PRICE_FIELDS = ["price", "price_time", "market_cap", "enterprise_value", "pe", "ev_ebitda", "ev_sales", "dividend_yield", "valuation_flag", "market_cap_detail"];
export const OVER_BUDGET_NOTE = "Prices update again next month";

// Columns a peer needs to be repriced.
export const PEER_COMPANY_COLS = "cik, ticker, name, exchange, industry, sector, sic, is_financial, shares_outstanding, ads_ratio, public_float, share_classes";
export const PEER_METRIC_COLS = "net_income_ttm, eps_ttm, ebitda_ttm, revenue_ttm, total_debt, cash, cash_and_investments, total_equity, dividends_paid_ttm, dividends_per_share_ttm, market_cap_detail";

export function stripPriceFields(m = {}) {
  const out = { ...m };
  for (const k of PRICE_FIELDS) out[k] = null;
  return out;
}

// Flattens a companies row with an embedded company_metrics row.
export function peerRow(r) {
  const fund = Array.isArray(r.company_metrics) ? r.company_metrics[0] : r.company_metrics;
  const { company_metrics: _drop, ...co } = r;
  return { ...co, fund: fund || {} };
}

// Ticker symbols whose prices give this company's market cap: its own, plus
// any other listed share class priced on its own (GOOG next to GOOGL).
export function symbolsFor(row) {
  const out = [normalizeSymbol(row.ticker)];
  for (const d of row.fund?.market_cap_detail || row.market_cap_detail || []) {
    if (d?.priced === "own" && d.symbol) {
      const s = normalizeSymbol(d.symbol);
      if (!out.includes(s)) out.push(s);
    }
  }
  return out;
}

// Could a price give this peer any statistic? Saves buying prices for
// companies that would be left out anyway (no profit, no revenue, no book).
export function couldUsePrice(row, metric = null) {
  const f = row.fund || {};
  const capKnown = row.shares_outstanding > 0 || (f.market_cap_detail || []).length > 0;
  if (!capKnown) return false;
  const evKnown = !row.is_financial && ok(f.total_debt) && (ok(f.cash_and_investments) || ok(f.cash));
  const can = {
    pe: f.net_income_ttm > 0 || f.eps_ttm > 0,
    ev_ebitda: evKnown && f.ebitda_ttm > 0,
    ev_sales: evKnown && f.revenue_ttm > 0,
    pb: !!row.is_financial && f.total_equity > 0,
  };
  return metric ? !!can[metric] : Object.values(can).some(Boolean);
}

// Market cap from the stored share-class breakdown, repriced: a class priced
// on its own uses its own close (else the primary close, as the pipeline
// does); an unlisted class uses the primary close × its conversion ratio.
export function marketCapFromDetail(detail, primaryClose, closes) {
  if (!(primaryClose > 0) || !detail?.length) return null;
  let total = 0;
  for (const d of detail) {
    if (!(d.shares > 0)) continue;
    if (d.priced === "own" && d.symbol) {
      const own = closes.get(normalizeSymbol(d.symbol));
      total += d.shares * (own > 0 ? own : primaryClose);
    } else {
      const m = String(d.priced || "").match(/×\s*([\d.]+)/);
      total += d.shares * primaryClose * (m ? Number(m[1]) : 1);
    }
  }
  return total > 0 ? total : null;
}

// Price-based metrics for one company from Narwhal closes (Map symbol → close).
export function metricsFromCloses(row, closes) {
  const price = closes.get(normalizeSymbol(row.ticker)) ?? null;
  const f = row.fund || {};
  const detail = f.market_cap_detail || [];
  const marketCap = detail.length ? marketCapFromDetail(detail, price, closes) : null;
  const pm = priceMetrics(f, {
    price, sharesOutstanding: row.shares_outstanding, marketCap, adsRatio: row.ads_ratio,
    multiClass: Array.isArray(row.share_classes) && row.share_classes.length > 1,
    isFinancial: row.is_financial,
  });
  pm.valuation_flag = shareCountMismatch(pm.market_cap, row.public_float)
    ? `market cap is over ${MAX_MARKET_CAP_TO_FLOAT}x the latest public float; check the share count (ADS ratio, reverse split) or the float`
    : null;
  return { price, ...pm };
}

// The peer statistics a company's methods use: banks and insurers have no
// enterprise-value methods, so only P/E.
export const statsFor = (c) => (c?.is_financial ? ["pe"] : PRICE_STATS);

// Which level each statistic uses: the industry when enough of its
// companies could have a value, else the sector. Decided before prices are
// bought, so only one group is priced.
export function levelsNeeded(c, rows) {
  const inIndustry = rows.filter((r) => r.industry === c.industry);
  const out = {};
  for (const metric of statsFor(c)) {
    out[metric] = inIndustry.filter((r) => couldUsePrice(r, metric)).length >= MIN_INDUSTRY_COMPANIES ? "industry" : "sector";
  }
  return out;
}

// Industry and sector statistics for the price metrics, from repriced rows.
// Sector statistics only when the whole sector was priced.
export function priceStats(c, rows, { sectorPriced = false } = {}) {
  const computed = computeGroupStats(rows.map((r) => ({ industry: r.industry, sector: r.sector, pe: r.pm?.pe, ev_ebitda: r.pm?.ev_ebitda, ev_sales: r.pm?.ev_sales })));
  return computed.filter((s) => PRICE_STATS.includes(s.metric)
    && ((s.level === "industry" && s.group_name === c.industry) || (sectorPriced && s.level === "sector" && s.group_name === c.sector)));
}

// The close dates behind a set of prices, for the sources line.
function dateSpan(entries) {
  const dates = entries.map((e) => e.date).filter(Boolean).sort();
  return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
}

// Peer statistics are only shown when at least this share of the peers that
// were wanted has a price; a median from a few peers could mislead.
export const MIN_PEER_COVERAGE = 0.9;

// Prices a set of rows (peers) with Narwhal; returns the rows with `pm` set
// (only those with a close), the share of rows priced, and the fetch state.
export async function pricePeers(service, rows) {
  const want = rows.flatMap((r) => symbolsFor(r).map((symbol) => ({ symbol, exchange: r.exchange })));
  const res = await service.get(want, { ttlMs: PEER_TTL_MS });
  const closes = new Map([...res.prices].map(([s, p]) => [s, p.close]));
  const priced = [];
  for (const r of rows) {
    if (!(closes.get(normalizeSymbol(r.ticker)) > 0)) continue;
    priced.push({ ...r, pm: metricsFromCloses(r, closes) });
  }
  return { rows: priced, coverage: rows.length ? priced.length / rows.length : 1, state: res, dates: dateSpan([...res.prices.values()]) };
}

// The company's own price: fetched with a 1-day limit, before any peer, so
// it gets the credit first.
export async function priceCompany(service, row) {
  const want = symbolsFor(row).map((symbol) => ({ symbol, exchange: row.exchange }));
  const res = await service.get(want, { ttlMs: OWN_TTL_MS });
  const own = res.prices.get(normalizeSymbol(row.ticker)) || null;
  const closes = new Map([...res.prices].map(([s, p]) => [s, p.close]));
  return {
    pm: own ? metricsFromCloses(row, closes) : null,
    price: own?.close ?? null,
    priceDate: own?.date ?? null,
    // Shown when the monthly credit limit stopped a fetch and the price is an older saved one.
    priceNote: res.overBudget && own && !own.fresh ? OVER_BUDGET_NOTE : null,
    state: res,
  };
}

// The peer value used for a list (P/E, EV/EBITDA, EV/Sales, P/B).
export function peerValue(pm, fund, methodId, stat) {
  if (!pm) return null;
  if (methodId === "pb") return fund?.total_equity > 0 && pm.market_cap > 0 ? pm.market_cap / fund.total_equity : null;
  const v = pm[stat];
  return validStatValue("pe", v) ? v : null; // positive and finite
}
