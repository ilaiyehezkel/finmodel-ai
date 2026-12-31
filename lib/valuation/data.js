// Loads companies and peer groups from Supabase for the valuation feature.
// Works with any Supabase client; RLS lets signed-in users read market data.

import REVIEWED from "./oneTimeReviewed.json" with { type: "json" };
import { staleItems } from "./oneTimeItems.js";
import { nonLenderStats } from "./nonLenders.js";
import { MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { HeldCompany, heldNow, withoutHeld } from "../market/held.js";
import { PEER_PRICES_MISSING, recentGrowth } from "./compute.js";
import { companyTraits } from "./traits.js";
import { MORTGAGE_REITS } from "./mortgageReits.js";
import { isMidstream } from "./midstream.js";
import { methodFit } from "./fit.js";
import { roicFromMetrics } from "../market/investedCapital.js";
import { peerProfile } from "../market/sectors.js";
import { adjustFit } from "./fitAdjust.js";
import { cautionFlagged } from "./runChecks.js";
import { correctInputs } from "./checkedInputs.js";
import { correctClass } from "../market/companyClass.js";
import { ownersPayTax } from "./partnershipTax.js";
import { isMemoryMaker } from "./memoryMakers.js";
import { isHealthInsurer } from "../market/securitiesBusiness.js";
import { knownSplits, pendingSplit, splitCompany, splitMetrics, splitPeriod, splitText } from "../market/recentSplits.js";
import { SPLITS_AFTER_FILING } from "../market/splitsAfterFiling.js";
import { coreEarnings, withCoreEarnings } from "../market/coreEarnings.js";
import { discountRates } from "./discountRates.js";
import { dataChecks } from "./checks.js";
import { dividendsAfterBalanceSheet } from "./basics.js";
import { metricsNeedingPeers, manualGroupFor, resolvePeerGroups, applyPeerFit, industryUnlikeSector, candidateGroups, customBenchmark, NO_PEERS_REASON } from "./peers.js";
import { displayName } from "./companyName.js";
import { groupTickers } from "./peerGroups.js";
import {
  PRICE_STATS, PEER_COMPANY_COLS, PEER_METRIC_COLS, stripPriceFields, peerRow,
  levelsNeeded, groupStats, lastClose, pricePeers, priceCompany, statsFor, topPeers, classDetail, MIN_PEER_COVERAGE, PEER_PRICES_LIMIT,
} from "./marketPrices.js";

// Every fiscal year the pipeline keeps (12 at most), plus room for a
// transition period: the traits need ten full years.
const FY_ROWS_FOR_TRAITS = 14;

const PEER_SELECT = `${PEER_COMPANY_COLS}, company_metrics(${PEER_METRIC_COLS})`;

// Strips characters that have meaning in PostgREST filters.
export function cleanQuery(q) {
  return String(q || "").replace(/[^A-Za-z0-9 .&'-]/g, "").trim().slice(0, 40);
}

export async function searchCompanies(supabase, q, limit = 8) {
  const query = cleanQuery(q);
  if (!query) return [];
  const upper = query.toUpperCase().replace(/\./g, "-");
  const cols = "cik, ticker, name, sector, industry";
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
  const found = await withoutHeld(supabase, [...(exact.data || []), ...(byText.data || [])]);
  return found
    .filter((r) => !seen.has(r.ticker) && seen.add(r.ticker))
    .sort((a, b) => rank(a) - rank(b) || a.ticker.length - b.ticker.length || a.ticker.localeCompare(b.ticker))
    .slice(0, limit)
    .map(({ cik: _cik, ...r }) => ({ ...r, name: displayName(r.name) }));
}

// Everything the valuation methods need for one company. Selects every
// column so the app keeps working before and after new columns are added.
//
// `prices`: the Narwhal price service (lib/market/narwhalStore.js). The
// stored Finnhub price and every multiple built on it are always removed;
// with a service, they're rebuilt from Narwhal closes (marketPrices.js).
// Without one, the company has no price and no price-based statistics.
//
// `second`: the second data source (lib/market/financialsDev.js), server
// only. Its figures are compared with ours here and never returned: the
// company gets the resulting red flags (c.checks) and, from its dividend
// list, the dividends that went ex-dividend after the balance sheet date.
export async function loadCompany(supabase, ticker, { prices = null, second = null } = {}) {
  const t = String(ticker || "").toUpperCase().replace(/\./g, "-");
  const { data: stored, error } = await supabase.from("companies").select("*").eq("ticker", t).maybeSingle();
  if (error) throw error;
  if (!stored) return null;
  if ((await heldNow(supabase)).has(stored.cik)) throw new HeldCompany(stored);
  let co = correctClass(stored);
  const [metrics, fy, ttm, stats, quarters] = await Promise.all([
    supabase.from("company_metrics").select("*").eq("cik", co.cik).maybeSingle(),
    supabase.from("financials").select("*").eq("cik", co.cik).eq("period_type", "FY").order("period_end", { ascending: false }).limit(FY_ROWS_FOR_TRAITS),
    supabase.from("financials").select("*").eq("cik", co.cik).eq("period_type", "TTM").order("period_end", { ascending: false }).limit(1),
    supabase.from("sector_stats").select("level, group_name, metric, p25, median, p75, n, computed_at")
      .or(`and(level.eq.industry,group_name.eq."${co.industry}"),and(level.eq.sector,group_name.eq."${co.sector}")`),
    // The last 8 quarters' revenue, for growth over the last 12 months.
    supabase.from("financials").select("period_end, revenue").eq("cik", co.cik).eq("period_type", "Q").order("period_end", { ascending: false }).limit(8),
  ]);
  for (const r of [metrics, fy, ttm, stats, quarters]) if (r.error) throw r.error;
  // The stored Finnhub price and everything built on it are dropped before
  // anything is worked out, so no figure or label can rest on them.
  let fund = { ...insurerCash(co, stripPriceFields(metrics.data || {})), market_cap_detail: classDetail(co) };
  // A split since the latest filing (lib/market/recentSplits.js): the stored
  // figures are put on the price's basis, or nothing per share is shown.
  // The pipeline notes one it couldn't confirm in the traits.
  let split = pendingSplit(co, knownSplits(co.cik, fund.traits, SPLITS_AFTER_FILING), { asOf: lastClose() });
  const onNewBasis = { co, fund };
  if (split?.confirmed) { co = splitCompany(co, split.ratio); fund = splitMetrics(fund, split.ratio); }
  let m = stripPriceFields(fund);
  let allStats = await nonLenderStats(supabase, co, (stats.data || []).filter((s) => !PRICE_STATS.includes(s.metric)));
  let price = null;
  let priceDate = null;
  let priceNote = null;
  let peerPrices = null;
  let peerPricesMissing = false;
  let peerPricesNote = null;
  if (prices) {
    let own = await priceCompany(prices, { ...co, fund });
    // An older saved close from before the split: the figures as filed.
    if (split && own.priceDate && own.priceDate < split.effective) {
      split = null;
      ({ co, fund } = onNewBasis);
      m = stripPriceFields(fund);
      own = await priceCompany(prices, { ...co, fund });
    }
    priceNote = own.priceNote;
    // Without the company's own price, no method compares with peers, so no
    // peer prices are bought.
    if (own.pm) {
      price = own.price;
      priceDate = own.priceDate;
      m = { ...m, ...own.pm, price: own.price, price_time: null };
      peerPrices = prices;
      const peerStats = await narwhalPeerStats(supabase, co, prices);
      peerPricesMissing = !!peerStats.missing;
      peerPricesNote = peerStats.note ?? null;
      allStats = [...allStats, ...(peerStats.stats || [])];
    }
  }
  const k = split?.confirmed ? split.ratio : null;
  const basis = (r) => (k ? splitPeriod(stripSources(r), k) : stripSources(r));
  // Figures checked against the filing where the SEC's data has them wrong
  // (checkedInputs.js).
  const right = correctInputs(co.cik, { m, ttm: basis(ttm.data?.[0] || {}), fy: (fy.data || []).slice().reverse().map(basis) });
  m = right.m;
  const allFyRows = right.fy;
  const fyRows = allFyRows.slice(-11);
  const ttmRow = right.ttm;
  // A partnership that reports no income tax pays none (its owners do), so
  // the 21% company rate doesn't stand in for it.
  // The same for a property trust: it pays its taxable income out as
  // dividends, so it owes little or no income tax and often reports none.
  const noTax = (ownersPayTax(co) || co.industry === "REITs") && ttmRow.income_tax == null && ttmRow.net_income != null;
  if (noTax) ttmRow.income_tax = 0;
  // P/E uses earnings without one-time items (lib/market/coreEarnings.js).
  const core = coreEarnings({ netIncome: m.net_income_ttm, operatingIncome: m.operating_income_ttm, revenue: m.revenue_ttm, interestExpense: ttmRow.interest_expense, incomeTax: ttmRow.income_tax });
  if (core) m = { ...m, core_earnings: { ...core, periodEnd: ttmRow.period_end ?? null } };
  if (core?.adjusted && m.price > 0) m = { ...m, pe: m.market_cap > 0 && core.value > 0 ? m.market_cap / core.value : null };
  // Return on capital with the current rule (lib/market/investedCapital.js),
  // so a stored figure from an older rule isn't shown before the next refresh.
  if (!co.is_financial) {
    m = { ...m, roic: roicFromMetrics({
      operatingIncome: m.operating_income_ttm, netIncome: m.net_income_ttm, incomeTax: ttmRow.income_tax,
      totalDebt: m.total_debt, equity: m.total_equity, cashAndInvestments: m.cash_and_investments, revenue: m.revenue_ttm, dividendsPayable: m.dividends_payable,
    }) ?? m.roic };
  }
  // Traits computed here from the same rows the pipeline stores, with the
  // current rules, over the pipeline's stored traits; the stored ones that
  // need the SEC filings themselves (working capital, finance leases,
  // spin-off and recast) are kept. So a rule change applies without waiting
  // for the next refresh, and labels are always recomputed too.
  const traits = { ...(m.traits || {}), ...companyTraits({ fy: allFyRows, ttm: ttmRow, isFinancial: co.is_financial, publicFloatShare: publicFloatShare(co, price), industry: co.industry, profitInputs: m.traits?.profitInputs ?? null, mortgageReit: MORTGAGE_REITS.has(Number(co.cik)), midstream: isMidstream({ cik: co.cik, sic: co.sic }) }) };
  if (right.extra?.preferred > 0) traits.owners = { ...(traits.owners || {}), preferred: right.extra.preferred };
  if (right.extra?.dealSales && traits.deal?.proFormaSales) traits.deal = { ...traits.deal, proFormaSales: { ...traits.deal.proFormaSales, value: right.extra.dealSales } };
  if (isMemoryMaker(co)) traits.memoryMaker = true;
  if (isMidstream({ cik: co.cik, sic: co.sic })) traits.midstream = true;
  const peerGroups = peerPricesMissing ? {} : await loadPeerGroups(supabase, co, allStats, peerPrices);
  const c = {
    // The name as people write it ("Costco Wholesale"); the SEC's legal
    // name ("COSTCO WHOLESALE CORP /NEW") stays in legalName.
    cik: co.cik, ticker: co.ticker, name: displayName(co.name), legalName: co.name, exchange: co.exchange, sector: co.sector, industry: co.industry, sic: co.sic ?? null,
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
    // Why, when the monthly limit for new prices is the reason.
    peerPricesNote,
    fy: fyRows,
    ttm: ttmRow,
    // Sales growth over the last 12 months against the 12 months before
    // (quarterly filings), the DCF's starting growth (assumptions.js).
    recentGrowth: right.extra?.growth ?? recentGrowth(quarters.data || [], ttmRow, fyRows),
    ownCapex: right.extra?.capex ?? null,
    checkedInputs: right.extra?.sources?.length ? right.extra.sources : null,
    stats: allStats,
    traits,
    peerGroups,
    // Trait and peer-group labels; attachChecks adds the rules that need
    // the price, the cash flow and the peers' margins (fitAdjust.js).
    traitFit: applyPeerFit(methodFit(traits), peerGroups),
    fit: applyPeerFit(methodFit(traits), peerGroups),
    // Default discount rates: Damodaran's industry data adjusted for the
    // company's debt (SEC balance sheet). No market prices are used.
    discount: discountRates({ ...co, m }),
    // The period end of the company's latest 10-K or 10-Q (SEC filing index),
    // to notice when the figures lag behind it.
    lastPeriodEnd: co.last_period_end ?? null,
    // When its latest 10-K or 10-Q was filed (oneTimeItems.js reviewedInputs).
    lastFiled: [co.last_10k_filed, co.last_10q_filed].filter(Boolean).sort().at(-1) ?? null,
    ownersPayTax: ownersPayTax(co), // from the SEC name: the display name drops "L.P."
    splitAdjusted: k ? { ratio: k, effective: split.effective, url: split.url, text: splitText(k) } : null,
    splitUnconfirmed: split && !split.confirmed ? { effective: split.effective, url: split.url, ...(split.shareDividend ? { shareDividend: true, class: split.class } : {}) } : null,
    // The latest 10-K cover-page share count, for the share check.
    shares10k: co.shares_10k > 0 ? { shares: co.shares_10k, asOf: co.shares_10k_as_of ?? null, accn: co.shares_10k_accn ?? null } : null,
  };
  if (staleItems(c)) c.reviewed = REVIEWED[String(Number(c.cik))] ?? null;
  return attachChecks(c, second);
}

// Health insurers: long-term bonds partly back medical claims, so they never
// count with cash (lib/market/statedSecurities.js; repeated here for figures
// stored before that rule).
export function insurerCash(co, fund) {
  if (!isHealthInsurer(co) || !(fund.long_term_marketable_securities > 0)) return fund;
  const cash = typeof fund.cash === "number" ? fund.cash + (fund.short_term_investments || 0) : fund.cash_and_investments;
  return { ...fund, long_term_marketable_securities: 0, cash_and_investments: cash };
}

// The 10-K cover's public float as a share of the market value (price ×
// shares outstanding), or null. The float is valued at an earlier date, so
// this is approximate; the waived-dividend check only needs to tell a
// company mostly owned by a parent from a widely held one.
export function publicFloatShare(co, price) {
  const cap = price > 0 && co?.shares_outstanding > 0 ? price * co.shares_outstanding : null;
  return cap && co.public_float > 0 ? co.public_float / cap : null;
}

// The second source's dividends after the balance sheet date and the data
// red flags (lib/valuation/checks.js); results add their own.
export async function attachChecks(c, second) {
  const checked = second ? await second.get({ cik: c.cik, ticker: c.ticker, m: c.m }).catch(() => null) : null;
  c.dividendsAfterBalanceSheet = checked?.dividends?.state === "ok" ? dividendsAfterBalanceSheet(c, checked.dividends.data) : [];
  c.checks = dataChecks(c, checked);
  // Whether the second source could be compared, without its figures.
  c.secondSource = { ttm: checked?.ttm?.state ?? "not_checked", dividends: checked?.dividends?.state ?? "not_checked" };
  c.fit = adjustFit(c, c.traitFit ?? c.fit);
  c.fit = cautionFlagged(c);
  return c;
}

// Peer statistics for the company's industry (or sector, when the industry
// is too small) from Narwhal closes of at most the 20 largest peers by SEC
// revenue, the company itself left out: { stats }, or { missing, note } when
// fewer than 90% of those peers have a price (no statistic rather than a
// skewed one).
async function narwhalPeerStats(supabase, co, prices) {
  const { data, error } = await supabase.from("companies").select(PEER_SELECT).eq("sector", co.sector).limit(2000);
  if (error) throw error;
  const rows = (await withoutHeld(supabase, data)).map(peerRow).filter((r) => r.cik !== co.cik);
  const metrics = statsFor(co);
  const levels = levelsNeeded(co, rows);
  const dates = [];
  let missing = null;
  const priceGroup = async (level) => {
    const group = level === "industry" ? rows.filter((r) => r.industry === co.industry) : rows;
    const priced = await pricePeers(prices, await coreRows(supabase, topPeers(group, metrics)));
    if (priced.coverage < MIN_PEER_COVERAGE) { missing = { missing: true, note: priced.state.overBudget ? PEER_PRICES_LIMIT : null }; return null; }
    if (priced.dates) dates.push(priced.dates.from, priced.dates.to);
    return groupStats(level, level === "industry" ? co.industry : co.sector, priced.rows, metrics);
  };
  const industry = metrics.some((m) => levels[m] === "industry") ? await priceGroup("industry") : [];
  if (industry === null) return missing;
  // An industry unlike its sector falls back to a custom peer group
  // (loadPeerGroups), never the sector, so the sector isn't priced.
  const short = metrics.some((m) => !(industry.find((s) => s.metric === m)?.n >= MIN_INDUSTRY_COMPANIES));
  const sector = short && !industryUnlikeSector(co) ? await priceGroup("sector") : [];
  if (sector === null) return missing;
  const sorted = dates.filter(Boolean).sort();
  const closeDates = sorted.length ? { from: sorted[0], to: sorted[sorted.length - 1] } : null;
  const computedAt = new Date().toISOString();
  return { stats: [...industry, ...sector].map((s) => ({ ...s, computed_at: computedAt, close_dates: closeDates })) };
}

// Custom peer groups (lib/valuation/peers.js) for a company whose industry
// is too small and very different from its sector; {} otherwise. Each
// candidate group (hand-picked, same SIC code, same 3-digit SIC group) is
// priced in turn, at most its 20 largest companies by SEC revenue, until one
// has enough peers. Without a price service no group has any.
async function loadPeerGroups(supabase, co, stats, prices) {
  const needed = metricsNeedingPeers(co, stats);
  if (!needed.length) return {};
  if (!prices) return resolvePeerGroups(co, stats, {});
  const manual = manualGroupFor(co);
  const lo = Math.floor(co.sic / 10) * 10;
  const [manualRes, sic4Res, sic3Res] = await Promise.all([
    manual ? supabase.from("companies").select(PEER_SELECT).in("ticker", groupTickers(manual)) : Promise.resolve({ data: [] }),
    supabase.from("companies").select(PEER_SELECT).eq("sic", co.sic).limit(2000),
    supabase.from("companies").select(PEER_SELECT).gte("sic", lo).lte("sic", lo + 9).limit(2000),
  ]);
  for (const r of [manualRes, sic4Res, sic3Res]) if (r.error) throw r.error;
  const held = await heldNow(supabase);
  const rows = (res) => (res.data || []).filter((r) => !held.has(r.cik)).map(peerRow).filter((r) => r.cik !== co.cik);
  const groups = candidateGroups(co, { manualRows: rows(manualRes), sic4Rows: rows(sic4Res), sic3Rows: rows(sic3Res) });
  const priced = new Map(); // group kind → priced rows, or null when under 90% priced
  let overBudget = false;
  const pricedGroup = async (g) => {
    if (!priced.has(g.kind)) {
      const res = await pricePeers(prices, await coreRows(supabase, topPeers(g.rows, needed)));
      if (res.state.overBudget) overBudget = true;
      priced.set(g.kind, res.coverage < MIN_PEER_COVERAGE ? null : res.rows.map((r) => ({
        ticker: r.ticker, name: displayName(r.name), revenue: r.fund?.revenue_ttm > 0 ? r.fund.revenue_ttm : null, oneTime: r.fund?.one_time_ttm ?? null,
        pe: r.pm.pe, ev_ebitda: r.pm.ev_ebitda, ev_sales: r.pm.ev_sales,
        operating_margin: r.fund?.operating_margin ?? null, revenue_growth: r.fund?.revenue_growth ?? null,
      })));
    }
    return priced.get(g.kind);
  };
  const out = {};
  for (const metric of needed) {
    let bench = null;
    for (const g of groups) {
      const groupRows = await pricedGroup(g);
      if (!groupRows) { bench = { none: true, reason: overBudget ? PEER_PRICES_LIMIT : PEER_PRICES_MISSING }; break; }
      const b = customBenchmark({ ...g, rows: groupRows }, metric, co.ticker);
      if (b) {
        // Names and revenue only: never the peers' multiples.
        const members = groupRows.map(({ ticker, name, revenue, oneTime }) => ({ ticker, name, revenue, ...(oneTime != null ? { oneTime } : {}) }));
        bench = { ...b, peers: members, profile: peerProfile(groupRows) };
        break;
      }
    }
    out[metric] = bench || { none: true, reason: NO_PEERS_REASON };
  }
  return out;
}

// Peers with P/E earnings without one-time items: each peer's income tax
// and interest expense (last 12 months) are read, and net income replaced
// where one-time items are found (lib/market/coreEarnings.js).
async function coreRows(supabase, rows) {
  const ciks = rows.map((r) => r.cik).filter(Boolean);
  if (!ciks.length) return rows;
  const { data, error } = await supabase.from("financials").select("cik, period_end, income_tax, interest_expense")
    .in("cik", ciks).eq("period_type", "TTM").order("period_end", { ascending: false });
  if (error) throw error;
  const ttm = new Map();
  for (const r of data || []) if (!ttm.has(r.cik)) ttm.set(r.cik, r);
  return rows.map((r) => ({ ...r, fund: withCoreEarnings(r.fund, ttm.get(r.cik) || {}).fund }));
}

// Drops the _src / _tag columns (filing and tag ids) the methods don't use.
function stripSources(row) {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !k.endsWith("_src") && !k.endsWith("_tag")));
}
