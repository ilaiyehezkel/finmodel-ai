// Public pages show Narwhal API prices only (lib/market/narwhal.js). The
// nightly pipeline still stores Finnhub prices and the multiples built on
// them (company_metrics, sector_stats); those are for admin use and are
// removed here before anything reaches a public page. Everything that uses
// a price is rebuilt from Narwhal closes:
//   • the company's price, market cap, P/E, EV/EBITDA, EV/Sales, dividend
//     yield and the market-cap check (key stats, price vs range, reverse DCF)
//   • the peer statistics (P/E, EV/EBITDA, EV/Sales, and price-to-book for
//     banks and insurers: low / median / high) and the custom peer groups,
//     from each peer's own Narwhal close
// A peer group is at most the MAX_PEERS largest companies by SEC revenue
// (no price is needed to pick them). Statistics are only shown when at least
// 90% of them have a price. Pages get the statistics and the peers' names,
// never a list of peer prices or peer multiples.

import { priceMetrics } from "../market/metrics.js";
import { correctClass } from "../market/companyClass.js";
import { percentile, validStatValue, peerProfile, MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { normalizeSymbol, shareCountMismatch, loadShareAdjustments, MAX_MARKET_CAP_TO_FLOAT } from "../market/shareClasses.js";
import { OWN_TTL_MS, PEER_TTL_MS } from "../market/narwhal.js";
import { nyDate, tradingDaysSince } from "../market/tradingDays.js";
import { displayName } from "./companyName.js";
import { pendingSplit, splitCompany, splitMetrics } from "../market/recentSplits.js";
import { SPLITS_AFTER_FILING } from "../market/splitsAfterFiling.js";
import SHARE_ADJUSTMENTS from "../../pipeline/share-adjustments.json" with { type: "json" };

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export const PRICE_STATS = ["pe", "ev_ebitda", "ev_sales", "pb"];
export const MAX_PEERS = 20;
// company_metrics columns that come from (Finnhub) prices.
export const PRICE_FIELDS = ["price", "price_time", "market_cap", "enterprise_value", "pe", "ev_ebitda", "ev_sales", "dividend_yield", "valuation_flag", "market_cap_detail"];
// A close more than this many trading days old is said to be old on the page.
export const OLD_PRICE_DAYS = 2;
export function oldPriceNote(date, today = nyDate()) {
  const n = date ? tradingDaysSince(date, today) : 0;
  return n > OLD_PRICE_DAYS ? `This closing price is ${n} trading days old` : null;
}
export const OVER_BUDGET_NOTE = "Prices update again next month";
// The monthly limit is used up and nothing was saved before it was.
export const NO_SAVED_PRICE = "There's no saved closing price for this company yet, and this month's limit for new prices is used up. Prices update again next month.";
export const PEER_PRICES_LIMIT = "This month's limit for new share prices is used up before this company's peers were loaded, so there's no peer comparison. Prices update again next month.";

// Columns a peer needs to be repriced.
export const PEER_COMPANY_COLS = "cik, ticker, name, exchange, industry, sector, sic, is_financial, shares_outstanding, shares_as_of, last_10k_filed, last_10q_filed, ads_ratio, public_float, share_classes";
export const PEER_METRIC_COLS = "net_income_ttm, eps_ttm, ebitda_ttm, revenue_ttm, total_debt, cash, cash_and_investments, total_equity, dividends_paid_ttm, dividends_per_share_ttm, operating_margin, revenue_growth, operating_income_ttm";

export function stripPriceFields(m = {}) {
  const out = { ...m };
  for (const k of PRICE_FIELDS) out[k] = null;
  return out;
}

// The latest day a shown closing price can be from: yesterday.
export const lastClose = (now = Date.now()) => new Date(now - 86400000).toISOString().slice(0, 10);

// The share classes behind a company's market cap, from its SEC cover page
// (companies.share_classes) and the conversion rates companies state
// (pipeline/share-adjustments.json). The pipeline stores the same breakdown
// next to its Finnhub prices (market_cap_detail); this one needs no price.
// A listed class is priced on its own, except when it's the only class with
// a symbol (the company's own shares under an old ticker) or an all-digit
// symbol (a listing outside the US).
const ADJUSTMENTS = loadShareAdjustments(SHARE_ADJUSTMENTS);
export function classDetail(co) {
  const classes = co?.share_classes;
  if (!Array.isArray(classes) || !classes.length) return null;
  const adj = ADJUSTMENTS.get(Number(co.cik));
  const ads = adj?.adsRatio ?? co.ads_ratio ?? null;
  const ticker = normalizeSymbol(co.ticker);
  const onlyOne = classes.filter((c) => c.symbol).length === 1;
  return classes.map((c) => {
    const symbol = c.symbol ? normalizeSymbol(c.symbol) : null;
    const own = !!symbol && (symbol === ticker || (!onlyOne && !/^\d+$/.test(symbol)));
    const ratio = adj?.conversions?.[c.member] ?? 1;
    return { member: c.member, symbol: own ? symbol : null, shares: ads ? c.shares / ads : c.shares, priced: own ? "own" : ratio === 1 ? "primary" : `primary × ${ratio}` };
  });
}

// Flattens a companies row with an embedded company_metrics row.
export function peerRow(r) {
  const stored = Array.isArray(r.company_metrics) ? r.company_metrics[0] : r.company_metrics;
  const { company_metrics: _drop, ...raw } = r;
  const co = correctClass(raw);
  const fund = { ...stripPriceFields(stored || {}), market_cap_detail: classDetail(co) };
  // A split since the peer's latest filing (lib/market/recentSplits.js): its
  // share count on the price's basis, or no count when it isn't confirmed.
  const s = pendingSplit(co, SPLITS_AFTER_FILING, { asOf: lastClose() });
  if (s?.confirmed) return { ...splitCompany(co, s.ratio), fund: splitMetrics(fund, s.ratio) };
  if (s) return { ...co, shares_outstanding: null, fund: { ...fund, market_cap_detail: null } };
  return { ...co, fund };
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

// Market cap from the share-class breakdown (classDetail), priced: a class priced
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
// enterprise-value methods, but have price-to-book.
export const statsFor = (c) => (c?.is_financial ? ["pe", "pb"] : ["pe", "ev_ebitda", "ev_sales"]);

// Which level each statistic uses: the industry when enough of its
// companies could have a value, else the sector. Decided before prices are
// bought, so a group that's clearly too small isn't priced.
export function levelsNeeded(c, rows) {
  const inIndustry = rows.filter((r) => r.industry === c.industry);
  const out = {};
  for (const metric of statsFor(c)) {
    out[metric] = inIndustry.filter((r) => couldUsePrice(r, metric)).length >= MIN_INDUSTRY_COMPANIES ? "industry" : "sector";
  }
  return out;
}

// SEC revenue (last 12 months), the size used to pick peers. Banks and
// insurers often report no revenue figure; those come after every company
// with one, ordered by book value (also from SEC filings).
const size = (r) => [r.fund?.revenue_ttm > 0 ? r.fund.revenue_ttm : -Infinity, r.fund?.total_equity > 0 ? r.fund.total_equity : -Infinity];

// The MAX_PEERS largest companies by SEC revenue that could give one of the
// statistics. No price is needed to pick them.
export function topPeers(rows, metrics, max = MAX_PEERS) {
  return rows
    .filter((r) => metrics.some((m) => couldUsePrice(r, m)))
    .sort((a, b) => {
      const [ra, ea] = size(a);
      const [rb, eb] = size(b);
      return rb - ra || eb - ea || String(a.ticker).localeCompare(String(b.ticker));
    })
    .slice(0, max);
}

// The value of one statistic for a priced row.
export function statValue(r, metric) {
  const v = metric === "pb"
    ? (r.fund?.total_equity > 0 && r.pm?.market_cap > 0 ? r.pm.market_cap / r.fund.total_equity : null)
    : r.pm?.[metric];
  return validStatValue("pe", v) ? v : null; // positive and finite
}

// Low / median / high of each statistic over priced peers, with the peers'
// names and SEC revenue (never their prices or multiples).
export function groupStats(level, groupName, rows, metrics) {
  const members = rows
    .map((r) => ({ ticker: r.ticker, name: displayName(r.name), revenue: r.fund?.revenue_ttm > 0 ? r.fund.revenue_ttm : null, ...(r.fund?.one_time_ttm != null ? { oneTime: r.fund.one_time_ttm } : {}) }));
  const out = [];
  const profile = peerProfile(rows);
  for (const metric of metrics) {
    const values = rows.map((r) => statValue(r, metric)).filter((v) => v != null).sort((a, b) => a - b);
    if (!values.length) continue;
    out.push({
      level, group_name: groupName, metric,
      p25: percentile(values, 0.25), median: percentile(values, 0.5), p75: percentile(values, 0.75), n: values.length,
      peers: members, profile,
    });
  }
  return out;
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
    // Shown when the monthly credit limit stopped a fetch: the price is an
    // older saved one, or there is none.
    priceNote: own ? [oldPriceNote(own.date, nyDate(service.now?.() ?? new Date())), res.overBudget && !own.fresh ? OVER_BUDGET_NOTE : null].filter(Boolean).join(". ") || null : res.overBudget ? NO_SAVED_PRICE : null,
    state: res,
  };
}

