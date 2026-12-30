// Forward assumptions for DCF, reverse DCF and Model Forward P/E.
//
// Every financial figure (revenue, debt, cash, shares) comes from SEC data.
// Claude only proposes rates (growth, margin, WACC, terminal growth), each
// with a one-line reason; anything outside sensible bounds, or any reason
// containing a dollar amount or wording we don't allow, is rejected and the
// history-based default is used instead.

import { revenueHistory, isCycleCompany, cycleAverages } from "./compute.js";
import { hasForbiddenWords, pct, money } from "./wording.js";
import { reviewedInputs, ttmItems, normalTax, middleTax, NORMAL_TAX } from "./oneTimeItems.js";
import { investedCapitalAt, returnOnCapital } from "../market/investedCapital.js";
import { resolveBenchmark } from "../market/sectors.js";
import { flags, payoutDivisor } from "./traits.js";
import { recastShares } from "./checks.js";
import { isMidstream } from "./midstream.js";
import { customerLoans } from "./financeArms.js";
import { activeDeal, dealGrowth, yearsBefore } from "./deals.js";
import { buildEvidence, citationsFor, historyCitations, GROUNDING_RULES } from "./guidance.js";

// Default discount rates come from c.discount (lib/valuation/discountRates.js:
// Damodaran's industry data adjusted for the company's debt), attached when
// the company is loaded. Without it, the older fixed defaults below apply.

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const BOUNDS = {
  revenueGrowth: [-0.3, 0.6],
  ebitdaMargin: [-0.5, 0.8],
  wacc: [0.05, 0.16],
  terminalGrowth: [0, 0.04],
};
export const DEFAULT_WACC = 0.09;
export const DEFAULT_TERMINAL_GROWTH = 0.025;
// Terminal (long-term) growth stays at least this far below the discount rate.
export const MIN_RATE_GAP = 0.02;
// Revenue growth above this over the last five years gets a 10-year projection.
export const LONG_PROJECTION_GROWTH = 0.08;
// Working capital tied up by each extra dollar of sales (not each dollar of
// all sales: that charged a company that stops growing forever). Each
// company's own history is used (workingCapitalRate); 10% is the fallback
// when there isn't enough of it.
export const DEFAULT_NWC_PCT = 0.10;
export const NWC_BOUNDS = [-0.10, 0.20];
// Sales that at least doubled over the measured years: the ratio rests on a
// large change, not noise, so up to 40% counts (Super Micro: 34.7% measured).
export const NWC_FAST_MAX = 0.40;
export const NWC_FAST_SALES = 2;
// Years of 10-K balance sheets: at least 3 changes (4 year ends), at most 5.
export const NWC_MIN_YEARS = 3;
export const NWC_MAX_YEARS = 5;
// Sales must have moved at least this much over the window, or the ratio is
// mostly noise (a small change in sales divides a working capital swing).
export const NWC_MIN_SALES_CHANGE = 0.05;
// Capex: the average share of sales over this many fiscal years.
export const CAPEX_YEARS = 3;
// Return on capital used for terminal reinvestment is capped here: higher
// returns on all future investment rarely last.
export const TERMINAL_ROIC_CAP = 0.25;
export const STATUTORY_TAX = 0.21;

// Ratios from the last twelve months, used for the assumptions Claude does
// not propose (tax, D&A, CapEx) and as context for the ones it does.
const DEFAULT_DA = 0.03;
// Tax below zero in most of the last five years (a utility with credits for
// its wind farms) is normal for the company, not a one-time benefit.
const usuallyNoTax = (c) => (c.fy || []).slice(-5).filter((y) => ok(y.income_tax) && y.income_tax < 0 && y.net_income > 0).length >= 3;
export function historyRatios(c) {
  const m = c.m || {};
  const t = c.ttm || {};
  const rev = m.revenue_ttm;
  const share = (v) => (ok(v) && rev > 0 ? v / rev : null);
  // Profit before tax from continuing operations where it was read from the
  // filing (checkedInputs.js): net income plus tax also holds the profit of
  // businesses sold and leaves out what belongs to outside owners.
  const pretax = ok(t.pretax) ? t.pretax : ok(m.net_income_ttm) && ok(t.income_tax) ? m.net_income_ttm + t.income_tax : null;
  // A rate below 0% or above 35% holds something that won't repeat (Palo Alto
  // Networks: $369M back for an old transaction), so a normal year's is used.
  const oneTime = ttmItems(c);
  const rate = pretax > 0 && ok(t.income_tax) ? t.income_tax / pretax : null;
  const odd = ok(rate) && (rate < 0 || rate > NORMAL_TAX[1] || (oneTime && rate < NORMAL_TAX[0])) ? middleTax(c) : null;
  const hist = revenueHistory(c);
  // Operating profit without one-time items (oneTimeItems.js). A company
  // that reports no operating profit line: profit before tax plus interest.
  const reported = m.operating_margin ?? share(m.operating_income_ttm);
  const worked = !ok(reported) && !c.is_financial && pretax !== null ? share(pretax + Math.abs(t.interest_expense ?? 0)) : null;
  const before = reported ?? worked;
  const operatingMargin = ok(before) && oneTime ? before + share(oneTime.total) : before;
  // After a spin-off with recast figures, cash flow on the new basis exists
  // only for the latest year-to-date until the next 10-K (checks.js
  // recastShares): its shares of sales stand in for the twelve months'.
  const recast = !ok(t.d_and_a) ? recastShares(c) : null;
  // No D&A for the last 12 months (10-Qs that don't give it in full): the
  // latest fiscal year's share of sales.
  const lastFy = (c.fy || []).at(-1);
  const fyDa = !ok(t.d_and_a) && !recast && lastFy?.d_and_a > 0 && lastFy.revenue > 0 && lastFy.d_and_a < lastFy.revenue ? { rate: lastFy.d_and_a / lastFy.revenue, year: lastFy.fiscal_year } : null;
  const daPct = share(t.d_and_a) ?? recast?.daPct ?? fyDa?.rate ?? null;
  // Operating profit plus D&A, always from the same two figures the forecast
  // uses: without D&A in it, D&A would be subtracted from it twice.
  const ebitdaMargin = ok(operatingMargin) ? operatingMargin + (daPct ?? DEFAULT_DA) : share(m.ebitda_ttm);
  const tax = normalTax(c);
  return {
    ebitdaMargin,
    operatingMargin,
    netMargin: m.net_margin ?? share(m.net_income_ttm),
    daPct,
    recastDa: ok(recast?.daPct) ? recast : null,
    fyDa, oneTime, workedOut: worked !== null, normalTax: tax ?? odd, reportedMargin: before,
    capexPct: share(t.capex),
    taxRate: tax ? tax.rate : odd ? odd.rate : ok(rate) && (rate >= 0 || c.industry === "REITs" || usuallyNoTax(c)) ? rate : null,
    lastYearGrowth: m.revenue_growth ?? null,
    cagr5: hist.cagr5,
    cagr10: hist.cagr10,
    yearlyGrowth: hist.growth.slice(-10),
  };
}

const oneTimeText = (r) => (r.oneTime ? ` Without one-time items of ${money(r.oneTime.total)}, listed below; with them the operating margin is ${pct(r.reportedMargin)}.` : "");

// Terminal growth: 2.5% by default, never above the discount rate − 2 points.
export function defaultTerminalGrowth(rate) {
  return ok(rate) ? Math.min(DEFAULT_TERMINAL_GROWTH, rate - MIN_RATE_GAP) : DEFAULT_TERMINAL_GROWTH;
}

function terminalReason(g) {
  return g < DEFAULT_TERMINAL_GROWTH
    ? `${pct(g)}: normally 2.5%, close to long-run inflation and economic growth, but kept 2 points below the discount rate.`
    : "2.5%, close to long-run inflation and economic growth.";
}

// The discount rate default and its reason: Damodaran's industry data
// adjusted for the company's debt, or the old fixed rate.
function discountDefault(c, kind, fallback, fallbackReason) {
  const d = c.discount;
  if (d && ok(d[kind])) return { rate: d[kind], reason: d.reasons[kind], damodaran: true };
  return { rate: fallback, reason: fallbackReason, damodaran: false };
}

// Yearly revenue growth for the DCF.
// Every company:
//   - Year 1 starts from the company's own recent growth: sales over the
//     last 12 months against the 12 months before (quarterly filings), else
//     its latest fiscal year against the one before (10-K).
//   - Growth moves in equal steps to its industry's median growth by year 5.
//   - Revenue grew more than 8% a year over the last five years: the
//     projection runs 10 years, easing from the industry median to terminal
//     growth by year 10. Otherwise 5 years, and terminal growth applies after.
// Cycle companies (oil, gas, chemicals, metals and mining, or flagged
// cyclical, compute.js isCycleCompany) with 7 or more years of results:
// 5 years at the trend growth through the full cycle (cycleAverages), so a
// low starting year or a high last year doesn't set the rate.
// A large acquisition in the last two years (deals.js): bought sales aren't
// growth. Year 1 uses the growth with the deal in both years from the
// company's pro forma sales, else its growth before the deal, held to the
// industry median; the 8% test and the cycle trend use the years before it.
// Midstream companies: profitGrowthPath.
// Returns { growth, years, reason, start: { rate, source } }.

// Pipelines and other midstream companies. Their sales include the price of
// the oil and gas they move, which they pass on, so sales growth mostly shows
// commodity prices. Year 1 is the lower of:
//   - the yearly growth of EBITDA (operating profit where D&A isn't known)
//     over the last five fiscal years, per share when that is lower (growth
//     paid for with new units isn't growth for today's);
//   - what its spending supports: long-term growth plus capital spending
//     beyond D&A ÷ the capital in the business. Past growth can come from
//     plants that are now finished (Cheniere Energy Partners spends 2.8% of
//     sales against D&A of 6.0%), and growth without investment doesn't last.
// It eases to terminal growth by year 5.
export const PROFIT_GROWTH_YEARS = 5;
export function profitGrowth(c, rows = c.fy || []) {
  const find = (f) => {
    const l = rows.filter((r) => ok(f(r)) && f(r) > 0);
    const b = l.at(-1), a = l.find((r) => r.fiscal_year === b?.fiscal_year - PROFIT_GROWTH_YEARS);
    return a ? { a, b, f } : null;
  };
  const x = find((r) => (ok(r.operating_income) && r.d_and_a > 0 ? r.operating_income + r.d_and_a : null));
  const y = x ?? find((r) => r.operating_income);
  if (!y) return null;
  const { a, b, f } = y;
  const yearly = (from, to) => Math.pow(to / from, 1 / PROFIT_GROWTH_YEARS) - 1;
  const total = yearly(f(a), f(b));
  const units = (r) => r.shares_diluted ?? r.shares_basic;
  const per = units(a) > 0 && units(b) > 0 ? (1 + total) / (1 + yearly(units(a), units(b))) - 1 : null;
  const rate = per !== null && per < total ? per : total;
  return { rate, total, what: x ? "EBITDA" : "operating profit", perShare: rate !== total, from: a.fiscal_year, to: b.fiscal_year };
}

// Growth paid for by capital spending beyond D&A, on top of terminal growth;
// null when the return on capital isn't known.
export function fundedGrowth(c, terminalGrowth) {
  const r = historyRatios(c), roic = normalRoic(c), sales = c.m?.revenue_ttm, capex = capexRate(c);
  if (!(roic > 0) || !(sales > 0) || !capex || !ok(r.operatingMargin)) return null;
  const capital = (r.operatingMargin * sales * (1 - (ok(r.taxRate) ? clamp(r.taxRate, 0, 0.35) : STATUTORY_TAX))) / roic;
  if (!(capital > 0)) return null;
  const net = Math.max(0, capex.rate - (r.daPct > 0 ? r.daPct : 0.03));
  return { rate: terminalGrowth + (net * sales) / capital, net };
}

function profitGrowthPath(c, terminalGrowth) {
  const deal = activeDeal(c);
  const p = profitGrowth(c, deal ? yearsBefore(c, deal) : c.fy || []);
  const funded = fundedGrowth(c, terminalGrowth);
  if (!p && !funded) return null;
  const byFunds = funded && (!p || funded.rate < p.rate);
  const raw = byFunds ? funded.rate : p.rate;
  const start = clamp(raw, -0.1, 0.3);
  const end = Math.min(terminalGrowth, start);
  const past = p ? `the yearly growth of ${p.what}${p.perShare ? " per share" : ""} over fiscal ${p.from}–${p.to}` : null;
  const source = byFunds ? `the growth its spending supports: ${pct(terminalGrowth)} long-term growth plus capital spending beyond D&A (${pct(funded.net)} of sales) ÷ the capital in the business` : past;
  return {
    growth: [0, 1, 2, 3, 4].map((i) => start + ((end - start) * i) / 4), years: 5,
    start: { rate: start, source },
    reason: `Year 1 starts at ${pct(start)}${start !== raw ? ` (${pct(raw)} before the limit of ${pct(-0.1)} to ${pct(0.3)})` : ""}: ${source}.${byFunds && p ? ` That is lower than ${past} (${pct(p.rate)}).` : ""} This company charges fees for moving oil and gas and passes the price of it on, so its sales mostly follow commodity prices and its profit shows its own growth better. Growth then ${end < start ? `eases in equal steps to ${pct(end)} by year 5` : `stays at ${pct(start)}`}. After year 5, the ${pct(terminalGrowth)} terminal growth applies.`,
  };
}

export function revenueGrowthPath(c, terminalGrowth = DEFAULT_TERMINAL_GROWTH) {
  const r = historyRatios(c);
  if (isMidstream(c)) {
    const path = profitGrowthPath(c, terminalGrowth);
    if (path) return path;
  }
  const cycleCo = isCycleCompany(c);
  const cyc = cycleCo ? cycleAverages(c) : null;
  const deal = activeDeal(c);
  const peer = resolveBenchmark(c.stats || [], c, "revenue_growth");
  if (cyc?.deal) {
    const limit = ok(peer?.median) ? Math.max(peer.median, 0) : cyc.growth;
    // The filing's own like-for-like growth when it is lower; a fall in one
    // year isn't carried forward for a company that follows a cycle.
    const same = dealGrowth(c, deal, peer?.median);
    if (ok(deal.growth?.rate) && Math.max(0, same.rate) < Math.min(cyc.growth, limit)) {
      const g = Math.min(0.3, Math.max(0, same.rate));
      return {
        growth: Array(5).fill(g), years: 5, start: { rate: g, source: same.source },
        reason: `${pct(g)} every year for 5 years${same.rate < 0 ? ` (${pct(same.rate)} in the filing; one year's fall isn't carried forward)` : ""}: ${same.source}. Sales that came with the purchase aren't growth. That is lower than the trend in the years before the deal (${pct(cyc.growth)}). After year 5, the ${pct(terminalGrowth)} terminal growth applies.`,
      };
    }
    const g = clamp(Math.min(cyc.growth, limit), -0.1, 0.3);
    const source = `the trend in sales over fiscal ${cyc.trendFirst}–${cyc.trendLast}, the years before ${deal.name || "a large business"} was bought${g < cyc.growth ? ", held to its industry's median" : ""}`;
    return {
      growth: Array(5).fill(g), years: 5, start: { rate: g, source },
      reason: `${pct(g)} every year for 5 years: ${source}${g < cyc.growth ? ` (the trend itself was ${pct(cyc.growth)})` : ""}. Sales that came with the purchase aren't growth. This company's sales follow the economic or commodity cycle, so growth is measured through good and bad years. After year 5, the ${pct(terminalGrowth)} terminal growth applies.`,
    };
  }
  if (cyc) {
    const g = clamp(cyc.growth, -0.1, 0.3);
    const capped = g !== cyc.growth ? ` (${pct(cyc.growth)} before the limit of ${pct(-0.1)} to ${pct(0.3)})` : "";
    const source = `the trend in sales over fiscal ${cyc.firstYear}–${cyc.lastYear} (${cyc.years} years, a full cycle)`;
    return {
      growth: Array(5).fill(g),
      years: 5,
      start: { rate: g, source },
      reason: `${pct(g)} every year for 5 years${capped}: ${source}. This company's sales follow the economic or commodity cycle, so growth is measured as the trend through good and bad years: a low year (such as 2020) as the starting point, or a high latest year, would mostly show where the cycle was. After year 5, the ${pct(terminalGrowth)} terminal growth applies.`,
    };
  }
  const lastFy = r.yearlyGrowth.at(-1);
  const recent = c.recentGrowth && ok(c.recentGrowth.rate) ? c.recentGrowth : null;
  const bought = deal ? dealGrowth(c, deal, peer?.median) : null;
  const own = bought ?? (recent
    ? { rate: recent.rate, source: recent.source ?? `sales over the 12 months to ${recent.to} against the 12 months to ${recent.priorTo} (quarterly filings)` }
    : ok(r.lastYearGrowth)
      ? { rate: r.lastYearGrowth, source: `sales in fiscal ${lastFy?.year ?? "the latest year"} against the year before (10-K)` }
      : { rate: 0.05, source: "a typical 5%, because the company's own recent growth isn't available" });
  const start = clamp(own.rate, -0.1, 0.3);
  const capped = start !== own.rate ? ` (${pct(own.rate)} before the limit of ${pct(-0.1)} to ${pct(0.3)})` : "";
  // Five-year growth without bought sales: the years before a large deal.
  const cagr5 = deal ? revenueHistory({ fy: yearsBefore(c, deal) }).cagr5 : r.cagr5;
  const ten = ok(cagr5) && cagr5 > LONG_PROJECTION_GROWTH && !cycleCo;
  const hasPeer = ok(peer?.median);
  // The industry median can pull growth down toward it, never above the
  // company's own starting rate: a slower company isn't assumed to catch up.
  const pull = hasPeer ? clamp(peer.median, -0.1, 0.3) : (start + terminalGrowth) / 2;
  const target = Math.min(pull, start);
  const held = pull > start;
  const first = [0, 1, 2, 3, 4].map((i) => start + ((target - start) * i) / 4);
  const second = ten ? [1, 2, 3, 4, 5].map((i) => target + ((terminalGrowth - target) * i) / 5) : [];
  const group = hasPeer ? `the ${peer.group_name} median (${peer.n} companies, latest fiscal year)` : null;
  const to = held
    ? hasPeer
      ? `stays at ${pct(start)} through year 5: ${group} is ${pct(pull)}, higher than the company's own rate, and the median is only used to pull growth down, never to raise it above the company's own`
      : `stays at ${pct(start)} through year 5`
    : hasPeer
      ? `moves in equal steps to ${pct(target)}, ${group}, by year 5`
      : `moves in equal steps to ${pct(target)}, halfway to terminal growth, by year 5, because no industry median was available`;
  const length = ten
    ? `, then to the ${pct(terminalGrowth)} terminal growth by year 10. The projection runs 10 years because sales grew ${pct(cagr5)} a year over ${deal ? "the five years before the deal" : "the last five years"}, faster than 8%.`
    : `. After year 5, the ${pct(terminalGrowth)} terminal growth applies.${cycleCo ? " The projection stays at 5 years because this company's results swing with the economic cycle." : ""}`;
  return {
    growth: [...first, ...second],
    years: ten ? 10 : 5,
    start: { rate: start, source: own.source },
    reason: `Year 1 starts at ${pct(start)}${capped}, ${bought ? "without sales that were bought" : "the company's own recent growth"}: ${own.source}. Growth then ${to}${length}`,
  };
}

// Working capital per extra dollar of sales from the company's 10-K balance
// sheets (lib/market/xbrl.js workingCapitalHistory): the change in non-cash
// working capital over the last 3 to 5 years divided by the change in sales
// over the same years. That is the average of each year's ratio weighted by
// how much sales moved that year, so a flat year (a tiny change in sales)
// can't swing it. Kept between −10% and +20%.
export function workingCapitalRate(c) {
  if (customerLoans(c)) {
    return { rate: DEFAULT_NWC_PCT, years: 0, reason: "10 cents of every extra dollar of sales, a typical figure: this company lends to its customers, and its balance sheets count those loans with the stock and unpaid bills, so its own figure can't be measured." };
  }
  const hist = (c.traits?.workingCapital || []).filter((h) => ok(h.nwc) && ok(h.revenue) && h.revenue > 0);
  const years = Math.min(NWC_MAX_YEARS, hist.length - 1);
  if (years < NWC_MIN_YEARS) {
    return { rate: DEFAULT_NWC_PCT, years: 0, reason: `10 cents of every extra dollar of sales, a typical figure, because fewer than ${NWC_MIN_YEARS + 1} years of 10-K balance sheets with current assets and liabilities were available. A company that stops growing stops tying up more.` };
  }
  const first = hist[hist.length - 1 - years];
  const last = hist[hist.length - 1];
  const dSales = last.revenue - first.revenue;
  if (Math.abs(dSales) < NWC_MIN_SALES_CHANGE * first.revenue) {
    return { rate: DEFAULT_NWC_PCT, years: 0, reason: `10 cents of every extra dollar of sales, a typical figure: sales changed too little over the last ${years} years to measure this company's own.` };
  }
  const raw = (last.nwc - first.nwc) / dSales;
  const max = last.revenue >= NWC_FAST_SALES * first.revenue ? NWC_FAST_MAX : NWC_BOUNDS[1];
  const rate = clamp(raw, NWC_BOUNDS[0], max);
  const span = `${first.end.slice(0, 4)}–${last.end.slice(0, 4)}`;
  const capped = rate !== raw ? ` (${pct(raw)} before the limit of ${pct(NWC_BOUNDS[0])} to ${pct(max)})` : "";
  const what = rate < 0
    ? "Negative: what it owes and hasn't paid yet, or has been paid in advance, has grown more than what it is owed and holds in stock, so growing frees up cash."
    : "The stock, unpaid customer bills and other day-to-day cash a growing business ties up.";
  return {
    rate, years, raw,
    reason: `${pct(rate)} of each year's extra sales${capped}: how this company's non-cash working capital changed against its sales over ${years} years (${span}, 10-K balance sheets). ${what} A company that stops growing stops tying up more.`,
  };
}

// "the average of fiscal 2025 (3.7%), fiscal 2026 (3.9%) and the 12 months to
// 30 September 2026 (4.0%)". The periods can share months, so they aren't
// called years.
function capexPeriods(parts) {
  const long = (label) => label.replace(/\d{4}-\d{2}-\d{2}/, (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }));
  const list = parts.map((p) => `${long(p.label)} (${pct(p.share)})`);
  return list.length === 1 ? `the figure for ${list[0]}` : `the average of ${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

// Capex as a share of sales over the last three years up to the latest
// filing: the last twelve months and the two fiscal years before the latest
// 10-K's (when the twelve months end after the last fiscal year; otherwise
// the last three fiscal years), each year's share averaged. Fiscal years
// alone lag by up to a year: Alphabet spent 33.9% of sales in the twelve
// months to 2026-09-30, against 16.1% averaged over 2023–2025.
export function capexRate(c) {
  // The company's own spending, where its cash flow statement also holds
  // what partners pay for (checkedInputs.js).
  if (c.ownCapex) return { rate: clamp(c.ownCapex.rate, 0, 1), years: 1, parts: [{ share: c.ownCapex.rate, label: c.ownCapex.source }] };
  const share = (r) => (ok(r?.capex) && ok(r?.revenue) && r.revenue > 0 ? r.capex / r.revenue : null);
  const fy = (c.fy || []).filter((r) => share(r) !== null);
  const t = c.ttm || {};
  const ttmShare = share({ capex: t.capex, revenue: t.revenue ?? c.m?.revenue_ttm });
  const lastFyEnd = fy.at(-1)?.period_end ?? null;
  const ttmNewer = ttmShare !== null && t.period_end && (!lastFyEnd || t.period_end > lastFyEnd);
  const label = (r) => String(r.fiscal_year ?? r.period_end?.slice(0, 4));
  const years = ttmNewer
    ? [...fy.slice(-(CAPEX_YEARS - 1)).map((r) => ({ share: share(r), label: `fiscal ${label(r)}` })), { share: ttmShare, label: `the 12 months to ${t.period_end}` }]
    : fy.slice(-CAPEX_YEARS).map((r) => ({ share: share(r), label: `fiscal ${label(r)}` }));
  // After a spin-off with recast figures and no twelve months of capital
  // spending on the new basis: the latest year-to-date share of sales.
  const recast = ttmShare === null ? recastShares(c) : null;
  if (recast && ok(recast.capexPct)) {
    return { rate: clamp(recast.capexPct, 0, 1), years: 1, recast: true, parts: [{ share: recast.capexPct, label: `the ${recast.months} months to ${recast.end}, the only figures yet for the business that remains after its spin-off` }] };
  }
  if (years.length) {
    const avg = years.reduce((s, y) => s + y.share, 0) / years.length;
    return { rate: clamp(avg, 0, 1), years: years.length, parts: years };
  }
  return ttmShare !== null ? { rate: clamp(ttmShare, 0, 1), years: 1, parts: [{ share: ttmShare, label: "the last 12 months" }] } : null;
}

// Return on capital for the terminal reinvestment: FinModel's ROIC (after-tax
// operating profit ÷ debt plus equity minus cash), capped at 25%. When it
// isn't available or is no higher than terminal growth, the discount rate:
// new investment then earns just what it costs, so growth adds no value.
export function normalRoic(c) {
  const m = c.m || {}, r = historyRatios(c);
  if (!r.oneTime && !r.workedOut) return m.roic;
  if (!ok(r.operatingMargin) || !ok(m.total_debt) || !ok(m.total_equity) || !(m.revenue_ttm > 0)) return m.roic;
  const capital = investedCapitalAt({ equity: m.total_equity, debt: m.total_debt, cashAndInvestments: m.cash_and_investments, revenue: m.revenue_ttm, owed: m.dividends_payable }).value;
  return returnOnCapital(r.operatingMargin * m.revenue_ttm * (1 - (ok(r.taxRate) ? clamp(r.taxRate, 0, 0.35) : STATUTORY_TAX)), capital) ?? m.roic;
}

export function terminalRoicFor(c, wacc, terminalGrowth) {
  const roic = normalRoic(c);
  if (ok(roic) && roic > terminalGrowth) {
    const rate = Math.min(roic, TERMINAL_ROIC_CAP);
    return {
      rate,
      reason: `${pct(rate)}: ${roic > TERMINAL_ROIC_CAP ? `the company's return on capital over the last 12 months is ${pct(roic)}, capped at ${pct(TERMINAL_ROIC_CAP)} because returns that high on all future investment rarely last` : "the company's return on capital over the last 12 months (after-tax operating profit ÷ debt plus equity minus cash beyond what it needs to operate)"}. After the forecast years, growing ${pct(terminalGrowth)} a year means reinvesting growth ÷ return on capital, ${pct(terminalGrowth / rate)} of after-tax operating profit.`,
    };
  }
  return {
    rate: wacc,
    reason: `Set to the discount rate (${pct(wacc)}) because ${ok(roic) ? "the company's return on capital is no higher than long-term growth" : "the company's return on capital isn't available"}: new investment then earns what it costs, so growth after the forecast adds no value.`,
  };
}

// Assumptions built from the company's own history, with no AI. Used when
// the daily limit is reached, when Claude is unavailable, and to fill
// anything Claude's proposal leaves out or gets wrong.
export function historyDefaults(c) {
  const last = reviewedInputs(c);
  if (last) return { assumptions: { ...last.assumptions }, reasons: { ...last.reasons }, source: "history", growthStart: last.growthStart };
  const r = historyRatios(c);
  const disc = discountDefault(c, "wacc", DEFAULT_WACC, "A typical 9% discount rate for a large US company.");
  const terminalGrowth = defaultTerminalGrowth(disc.rate);
  const path = revenueGrowthPath(c, terminalGrowth);
  // Cycle companies: the average margin over the full cycle, not one year's.
  const cyc = isCycleCompany(c) ? cycleAverages(c) : null;
  const cycleMargin = cyc && ok(cyc.ebitdaMargin) ? cyc.ebitdaMargin : null;
  const ebitdaMargin = clamp(cycleMargin ?? (ok(r.ebitdaMargin) ? r.ebitdaMargin : ok(r.operatingMargin) ? r.operatingMargin : 0.15), ...BOUNDS.ebitdaMargin);
  const taxRate = ok(r.taxRate) ? clamp(r.taxRate, 0, 0.35) : STATUTORY_TAX;
  const daPct = ok(r.daPct) ? clamp(r.daPct, 0, 0.3) : DEFAULT_DA;
  // Capex: the last three years' average share of sales for years 1–5; in a
  // 10-year projection it then eases toward D&A by year 10 (dcf.js capexFade).
  const capex = capexRate(c);
  const capexPct = capex ? capex.rate : daPct;
  const nwc = workingCapitalRate(c);
  const roic = terminalRoicFor(c, disc.rate, terminalGrowth);
  const assumptions = {
    revenueGrowth: path.growth, ebitdaMargin, taxRate, daPct, capexPct,
    nwcPct: nwc.rate, wacc: disc.rate, terminalGrowth,
    capexFade: true, terminalRoic: roic.rate,
  };
  const ten = path.growth.length > 5;
  const fadeText = ten ? " Years 6–10 ease from it toward D&A as growth slows, but never below what wears out plus what that year's growth needs (growth ÷ return on capital of after-tax operating profit)." : "";
  const reasons = {
    revenueGrowth: path.reason,
    ebitdaMargin: cycleMargin !== null
      ? `The average EBITDA margin (operating profit plus D&A, ÷ sales) over fiscal ${cyc.firstYear}–${cyc.lastYear} (${cyc.marginYears} years, a full cycle)${ok(r.ebitdaMargin) ? `, not the ${pct(r.ebitdaMargin)} of the last twelve months` : ""}: this company's margins swing with the cycle, so one year's margin would mostly show where the cycle was.`
      : r.recastDa && ok(r.ebitdaMargin) ? `The company's operating margin over the last twelve months (${pct(r.operatingMargin)}) plus D&A as a share of sales over the ${r.recastDa.months} months to ${r.recastDa.end} (${pct(r.recastDa.daPct)}): after its spin-off, D&A for the business that remains is reported only for those months so far.`
      : r.workedOut ? `Profit before tax plus interest (${pct(r.reportedMargin)} of sales) and D&A over the last twelve months, because the company doesn't report an operating profit line.${oneTimeText(r)}`
      : ok(r.ebitdaMargin) ? `The company's EBITDA margin over the last twelve months.${oneTimeText(r)}` : "Estimated from operating margin, because EBITDA wasn't available.",
    taxRate: c.industry === "REITs" && taxRate < 0.01 ? "Close to nothing: a property trust pays its taxable income out as dividends, so it owes little or no income tax itself." : c.ownersPayTax && taxRate < 0.01 ? "Close to nothing: a partnership's owners pay the income tax, not the partnership." : r.normalTax ? r.normalTax.note : ok(r.taxRate) ? "The effective tax rate over the last twelve months (income tax ÷ profit before tax), capped at 35%." : "The 21% US federal rate, because the company's own rate wasn't available.",
    daPct: r.recastDa ? `Depreciation and amortization as a share of sales over the ${r.recastDa.months} months to ${r.recastDa.end}: after its spin-off, the business that remains has no twelve months of figures yet.`
      : r.fyDa ? `Depreciation and amortization as a share of sales in fiscal ${r.fyDa.year}, because the figure for the last twelve months isn't available.`
      : ok(r.daPct) ? "Depreciation and amortization as a share of revenue over the last twelve months." : "A typical 3%, because the company's figure wasn't available.",
    capexPct: !capex
      ? `Set equal to D&A, because the company's capital spending wasn't available.${fadeText}`
      : capex.recast ? `The share of sales spent on capital over ${capex.parts[0].label}: ${pct(capex.parts[0].share)}, for years 1–5.${fadeText}`
      : `Spending on equipment and buildings as a share of sales: ${capexPeriods(capex.parts)}, for years 1–5.${fadeText}`,
    nwcPct: nwc.reason,
    wacc: disc.reason,
    terminalGrowth: terminalReason(terminalGrowth),
    terminalRoic: roic.reason,
  };
  return { assumptions, reasons, source: "history", growthStart: path.start };
}

// ── Claude's proposal ────────────────────────────────────────────

export const ASSUMPTION_SYSTEM_PROMPT = `You help a beginner-friendly educational tool estimate what a company may be worth with a discounted cash flow model.
You will receive the company's real historical ratios from SEC filings and its peer group's medians. Propose forward assumptions as decimal rates.

Rules:
- Propose ONLY these rates: revenueGrowth (an array with one rate per projection year; the context says whether the projection is 5 or 10 years), ebitdaMargin, wacc, terminalGrowth.
- Never state any dollar amount, revenue, profit, share count, share price or other financial figure. Rates and percentages only.
- Base each rate on the history and peer data given. Growth usually moves toward the long-run rate over the projection.
- Start from the discount rate given (from Damodaran's industry data, adjusted for the company's debt) and move it only for a clear reason.
- wacc between 0.05 and 0.16; terminalGrowth between 0 and 0.04 and at least 0.02 below wacc.
- Give a one-sentence plain-English reason (max 25 words) for each, written for someone new to finance.
- Stay neutral: never say whether the stock is a good or bad deal, and never recommend any action.

Reply with JSON only, no other text:
{"revenueGrowth":[g1,g2,...],"ebitdaMargin":m,"wacc":w,"terminalGrowth":t,"reasons":{"revenueGrowth":"...","ebitdaMargin":"...","wacc":"...","terminalGrowth":"..."}}`;

// The user message for Claude: ratios only, no dollar figures.
export function buildAssumptionContext(c) {
  const r = historyRatios(c);
  const stats = c.stats || [];
  const peer = (metric) => resolveBenchmark(stats, c, metric);
  const line = (label, v) => `${label}: ${ok(v) ? pct(v) : "not available"}`;
  const pg = peer("revenue_growth");
  const pm = peer("operating_margin");
  const years = historyDefaults(c).assumptions.revenueGrowth.length;
  return [
    `Company: ${c.legalName ?? c.name} (${c.ticker})`,
    `Sector: ${c.sector}; industry: ${c.industry}`,
    `Projection length: ${years} years (revenueGrowth needs ${years} rates)`,
    discountLine(c, "wacc"),
    line("Revenue growth, latest fiscal year", r.lastYearGrowth),
    line("Revenue growth per year, last 5 years", r.cagr5),
    line("Revenue growth per year, last 10 years", r.cagr10),
    `Yearly revenue growth history: ${r.yearlyGrowth.map((g) => `${g.year}: ${pct(g.growth)}`).join(", ") || "not available"}`,
    line("EBITDA margin, last 12 months", r.ebitdaMargin),
    line("Operating margin, last 12 months", r.operatingMargin),
    line("Net margin, last 12 months", r.netMargin),
    pg ? `Peer group (${pg.group_name}, ${pg.n} companies) median revenue growth: ${pct(pg.median)}` : "Peer revenue growth: not available",
    pm ? `Peer group (${pm.group_name}, ${pm.n} companies) median operating margin: ${pct(pm.median)}` : "Peer operating margin: not available",
  ].join("\n");
}

function discountLine(c, kind) {
  const d = c.discount;
  const label = kind === "wacc" ? "Discount rate (WACC)" : "Cost of equity";
  return d && ok(d[kind]) ? `${label}: ${pct(d[kind])} — ${d.reasons[kind]}` : `${label}: not available`;
}

const DOLLAR_AMOUNT = /\$\s?\d|\b\d[\d,.]*\s?(million|billion|trillion|bn|mm)\b/i;

function cleanReason(text) {
  if (typeof text !== "string") return null;
  const t = text.trim().replace(/\s+/g, " ").slice(0, 220);
  if (!t || hasForbiddenWords(t) || DOLLAR_AMOUNT.test(t)) return null;
  return t;
}

const inBounds = (v, [lo, hi]) => ok(v) && v >= lo && v <= hi;

// Parses Claude's reply and merges it over the history defaults. Each rate
// is accepted only if it is within bounds; otherwise the default (and its
// reason) is kept. Returns null if nothing usable came back.
export function parseAssumptionReply(text, defaults) {
  let raw;
  try {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    raw = match ? JSON.parse(match[0]) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return null;
  const a = { ...defaults.assumptions };
  const reasons = { ...defaults.reasons };
  const accepted = [];
  const take = (key, value) => {
    const reason = cleanReason(raw.reasons?.[key]);
    a[key] = value;
    reasons[key] = reason || "AI-suggested.";
    accepted.push(key);
  };
  const years = defaults.assumptions.revenueGrowth.length;
  if (Array.isArray(raw.revenueGrowth) && raw.revenueGrowth.length === years && raw.revenueGrowth.every((g) => inBounds(g, BOUNDS.revenueGrowth))) {
    take("revenueGrowth", raw.revenueGrowth.map(Number));
  }
  if (inBounds(raw.ebitdaMargin, BOUNDS.ebitdaMargin)) take("ebitdaMargin", raw.ebitdaMargin);
  if (inBounds(raw.wacc, BOUNDS.wacc)) take("wacc", raw.wacc);
  if (inBounds(raw.terminalGrowth, BOUNDS.terminalGrowth) && raw.terminalGrowth <= a.wacc - MIN_RATE_GAP) take("terminalGrowth", raw.terminalGrowth);
  if (!accepted.length) return null;
  return { assumptions: a, reasons, source: "ai", accepted };
}

// Runs the assumption step for one company. `consume` uses one AI message
// from the daily allowance ({ allowed, used, limit }); `ask(system, user)`
// calls Claude and returns the reply text. Falls back to history defaults
// (free) when the limit is reached or Claude's reply isn't usable.
export async function proposeAssumptions(c, opts) {
  return proposeFor("dcf", c, opts);
}

// ── Dividend discount model ──────────────────────────────────────

export const DDM_BOUNDS = {
  growth: [-0.1, 0.25],
  longTermGrowth: [0, 0.04],
  costOfEquity: [0.05, 0.16],
};
export const DEFAULT_COST_OF_EQUITY = 0.085;
export const DEFAULT_DDM_LONG_TERM_GROWTH = 0.025;

const equityDefault = (c, fallback = DEFAULT_COST_OF_EQUITY, fallbackReason = "8.5%, a typical return shareholders expect from a large US company.") =>
  discountDefault(c, "costOfEquity", fallback, fallbackReason);

// History-based DDM assumptions (no AI).
export function ddmDefaults(c) {
  const t = c.traits || {};
  const g5 = (t.dividendGrowth5y !== undefined ? t.dividendGrowth5y : c.m?.dividend_growth_5y ?? null);
  const growth = ok(g5) ? clamp(g5, 0, 0.12) : 0.04;
  const disc = equityDefault(c);
  const longTermGrowth = defaultTerminalGrowth(disc.rate);
  return {
    assumptions: { growth, longTermGrowth, costOfEquity: disc.rate },
    reasons: {
      growth: ok(g5)
        ? `The ${pct(g5)} a year its dividend per share grew over the last five years, kept between 0% and 12%.`
        : "A modest 4%, because five years of dividend history weren't available.",
      longTermGrowth: terminalReason(longTermGrowth),
      costOfEquity: disc.reason,
    },
    source: "history",
  };
}

export const DDM_SYSTEM_PROMPT = `You help a beginner-friendly educational tool estimate what a company may be worth with a two-stage dividend discount model.
You will receive the company's real dividend history and payout ratio from SEC filings. Propose assumptions as decimal rates.

Rules:
- Propose ONLY these rates: growth (dividend growth per year for years 1-5), longTermGrowth (forever after year 5), costOfEquity.
- Never state any dollar amount, dividend amount, profit, share price or other financial figure. Rates and percentages only.
- Base growth on the dividend history and payout ratio: a high payout leaves less room for dividends to grow faster than profit.
- costOfEquity between 0.05 and 0.16; longTermGrowth between 0 and 0.04 and at least 0.02 below costOfEquity.
- Give a one-sentence plain-English reason (max 25 words) for each, written for someone new to finance.
- Stay neutral: never say whether the stock is a good or bad deal, and never recommend any action.

Reply with JSON only, no other text:
{"growth":g,"longTermGrowth":t,"costOfEquity":r,"reasons":{"growth":"...","longTermGrowth":"...","costOfEquity":"..."}}`;

export function buildDdmContext(c) {
  const t = c.traits || {};
  const line = (label, v) => `${label}: ${ok(v) ? pct(v) : "not available"}`;
  const annual = (c.m?.dividend_history?.annual || []).slice(-10);
  const growth = [];
  for (let i = 1; i < annual.length; i++) if (annual[i - 1].value > 0) growth.push(`${annual[i].end.slice(0, 4)}: ${pct(annual[i].value / annual[i - 1].value - 1)}`);
  return [
    `Company: ${c.legalName ?? c.name} (${c.ticker})`,
    `Sector: ${c.sector}; industry: ${c.industry}${c.is_financial ? " (bank or insurer)" : ""}`,
    discountLine(c, "costOfEquity"),
    line("Dividend growth per share per year, last 5 years", (t.dividendGrowth5y !== undefined ? t.dividendGrowth5y : c.m?.dividend_growth_5y)),
    line("Dividend growth per share per year, last 10 years", (t.dividendGrowth10y !== undefined ? t.dividendGrowth10y : c.m?.dividend_growth_10y)),
    `Yearly dividend growth history (not adjusted for stock splits): ${growth.join(", ") || "not available"}`,
    line(`Payout ratio (${t.supplementalDividendsTtm > 0 ? "regular dividends" : "dividends"} ÷ ${payoutDivisor(t)}), last 12 months`, (t.payoutRatio !== undefined ? t.payoutRatio : c.m?.payout_ratio)),
    `Years with a dividend in the last 10: ${t.dividendYearsPaid10 ?? "not available"}${t.dividendYearsKnown10 != null && t.dividendYearsKnown10 < 10 ? ` (only ${t.dividendYearsKnown10} of those years have figures)` : ""}; dividend cuts of more than 10%: ${t.dividendCuts10 ?? "not available"}`,
    line("Revenue growth per year, last 5 years", t.revenueGrowth5y),
    line("Average net margin, last 10 years", t.netMarginAvg10),
  ].join("\n");
}

export function parseDdmReply(text, defaults) {
  let raw;
  try {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    raw = match ? JSON.parse(match[0]) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return null;
  const a = { ...defaults.assumptions };
  const reasons = { ...defaults.reasons };
  const accepted = [];
  for (const key of ["costOfEquity", "growth", "longTermGrowth"]) {
    const v = raw[key];
    if (!inBounds(v, DDM_BOUNDS[key])) continue;
    if (key === "longTermGrowth" && v > a.costOfEquity - MIN_RATE_GAP) continue;
    a[key] = v;
    reasons[key] = cleanReason(raw.reasons?.[key]) || "AI-suggested.";
    accepted.push(key);
  }
  return accepted.length ? { assumptions: a, reasons, source: "ai", accepted } : null;
}

export async function proposeDdmAssumptions(c, opts) {
  return proposeFor("ddm", c, opts);
}

// ── Shared helpers for the payout and book-value methods ─────────

function parseJson(text) {
  try {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    const raw = match ? JSON.parse(match[0]) : null;
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}

// Accepts each rate within bounds (and below cost of equity − 2 points for
// growth rates), keeping the default for anything else.
function parseRates(text, defaults, bounds, { growthKeys = [], extraCheck = () => true } = {}) {
  const raw = parseJson(text);
  if (!raw) return null;
  const a = { ...defaults.assumptions };
  const reasons = { ...defaults.reasons };
  const accepted = [];
  for (const key of ["costOfEquity", ...Object.keys(bounds).filter((k) => k !== "costOfEquity")]) {
    const v = raw[key];
    if (!inBounds(v, bounds[key])) continue;
    if (growthKeys.includes(key) && v > a.costOfEquity - MIN_RATE_GAP) continue;
    if (!extraCheck(key, v, a)) continue;
    a[key] = v;
    reasons[key] = cleanReason(raw.reasons?.[key]) || "AI-suggested.";
    accepted.push(key);
  }
  return accepted.length ? { assumptions: a, reasons, source: "ai", accepted } : null;
}

// ── Total payout model ───────────────────────────────────────────

export const TOTAL_PAYOUT_BOUNDS = { growth: [-0.1, 0.2], longTermGrowth: [0, 0.04], costOfEquity: [0.05, 0.16] };

export function totalPayoutDefaults(c) {
  const t = c.traits || {};
  const g5 = t.revenueGrowth5y;
  const growth = ok(g5) ? clamp(g5, 0, 0.08) : 0.04;
  const disc = equityDefault(c);
  const longTermGrowth = defaultTerminalGrowth(disc.rate);
  return {
    assumptions: { growth, longTermGrowth, costOfEquity: disc.rate },
    reasons: {
      growth: ok(g5)
        ? `The ${pct(g5)} a year its revenue grew over the last five years, kept between 0% and 8%, since payouts tend to follow the business.`
        : "A modest 4%, because five years of revenue history weren't available.",
      longTermGrowth: terminalReason(longTermGrowth),
      costOfEquity: disc.reason,
    },
    source: "history",
  };
}

export const TOTAL_PAYOUT_SYSTEM_PROMPT = `You help a beginner-friendly educational tool estimate what a company may be worth with a two-stage total payout model: the cash returned to shareholders through dividends plus net share buybacks.
You will receive the company's real payout history as ratios from SEC filings. Propose assumptions as decimal rates.

Rules:
- Propose ONLY these rates: growth (total payout growth per year for years 1-5), longTermGrowth (forever after year 5), costOfEquity.
- Never state any dollar amount, payout amount, profit, share price or other financial figure. Rates and percentages only.
- Buybacks are less dependable than dividends; payouts above profit can't last.
- costOfEquity between 0.05 and 0.16; longTermGrowth between 0 and 0.04 and at least 0.02 below costOfEquity.
- Give a one-sentence plain-English reason (max 25 words) for each, written for someone new to finance.
- Stay neutral: never say whether the stock is a good or bad deal, and never recommend any action.

Reply with JSON only, no other text:
{"growth":g,"longTermGrowth":t,"costOfEquity":r,"reasons":{"growth":"...","longTermGrowth":"...","costOfEquity":"..."}}`;

export function buildTotalPayoutContext(c) {
  const t = c.traits || {};
  const line = (label, v) => `${label}: ${ok(v) ? pct(v) : "not available"}`;
  return [
    `Company: ${c.legalName ?? c.name} (${c.ticker})`,
    `Sector: ${c.sector}; industry: ${c.industry}${c.is_financial ? " (bank or insurer)" : ""}`,
    discountLine(c, "costOfEquity"),
    line("Dividends as a share of all cash returned (dividends + buybacks), last 3 years", t.dividendShareOfReturns3y),
    line("Cash returned ÷ net income, last 3 years", t.totalPayoutRatio3),
    `Years with cash returned in the last 5: ${t.totalPayoutYearsPositive5 ?? "not available"}`,
    line("Year-to-year variation of cash returned (standard deviation ÷ average), last 5 years", t.totalPayoutVariation5),
    line("Revenue growth per year, last 5 years", t.revenueGrowth5y),
    line("Average net margin, last 10 years", t.netMarginAvg10),
    line("Dividend growth per share per year, last 5 years", (t.dividendGrowth5y !== undefined ? t.dividendGrowth5y : c.m?.dividend_growth_5y)),
  ].join("\n");
}

export function parseTotalPayoutReply(text, defaults) {
  return parseRates(text, defaults, TOTAL_PAYOUT_BOUNDS, { growthKeys: ["longTermGrowth"] });
}

// ── Justified price-to-book ──────────────────────────────────────

export const JPB_BOUNDS = { growth: [0, 0.05], costOfEquity: [0.06, 0.16] };
export const DEFAULT_JPB_COST_OF_EQUITY = 0.1;

// Residual income model (lib/valuation/compute.js): ROE fades from the
// 5-year average to the industry's median ROE over 10 years, and that
// excess return then continues, growing at g. g defaults to 2.5% (long-run
// growth), never above cost of equity − 2 points.
export function jpbDefaults(c) {
  const disc = equityDefault(c, DEFAULT_JPB_COST_OF_EQUITY, "10%, a typical return shareholders expect from a large bank or insurer.");
  const growth = defaultTerminalGrowth(disc.rate);
  return {
    assumptions: { growth, costOfEquity: disc.rate },
    reasons: {
      growth: growth < DEFAULT_TERMINAL_GROWTH
        ? `${pct(growth)} a year: normally 2.5%, close to long-run economic growth, but kept 2 points below the cost of equity. It's how fast book value, and the return above the cost of equity, grow.`
        : "2.5% a year, close to long-run economic growth: how fast book value grows, and the return above the cost of equity after year 10.",
      costOfEquity: disc.reason,
    },
    source: "history",
  };
}

export const JPB_SYSTEM_PROMPT = `You help a beginner-friendly educational tool estimate what a bank or insurer may be worth with a residual income model: value = book value + the present value of returns above the cost of equity, with return on equity fading in a straight line from its 5-year average to the industry's median return on equity (at least the cost of equity) over 10 years, and that industry-level excess return continuing after year 10.
You will receive the company's real return on equity history and payout ratios from SEC filings. Propose two rates as decimals.

Rules:
- Propose ONLY: costOfEquity (the yearly return shareholders expect) and growth (g, how fast book value and the lasting excess return grow per year).
- Never state any dollar amount, book value, profit, share price or other financial figure. Rates and percentages only. Do not propose ROE: it comes from the filings.
- growth should be close to long-run economic growth (around 2.5%) and well below costOfEquity.
- costOfEquity between 0.06 and 0.16; growth between 0 and 0.05 and at least 0.02 below costOfEquity.
- Start from the cost of equity given (from Damodaran's industry data) and move it only for a clear reason.
- Give a one-sentence plain-English reason (max 25 words) for each, written for someone new to finance.
- Stay neutral: never say whether the stock is a good or bad deal, and never recommend any action.

Reply with JSON only, no other text:
{"growth":g,"costOfEquity":r,"reasons":{"growth":"...","costOfEquity":"..."}}`;

export function buildJpbContext(c) {
  const t = c.traits || {};
  const line = (label, v) => `${label}: ${ok(v) ? pct(v) : "not available"}`;
  return [
    `Company: ${c.legalName ?? c.name} (${c.ticker})`,
    `Sector: ${c.sector}; industry: ${c.industry} (bank or insurer)`,
    discountLine(c, "costOfEquity"),
    line(`Return on equity, average of the last ${t.roeYears ?? "?"} years`, t.roeAvg5),
    line(`${t.supplementalDividendsTtm > 0 ? "Regular dividends" : "Dividends"} ÷ ${payoutDivisor(t)}, last 12 months`, t.payoutRatio),
    line("Dividends + buybacks ÷ net income, last 3 years", t.totalPayoutRatio3),
    line("Revenue growth per year, last 5 years", t.revenueGrowth5y),
    `Profitable years in the last 5: ${t.profitableYears5 ?? "not available"}${t.profitYearsKnown5 != null && t.profitYearsKnown5 < 5 ? ` (only ${t.profitYearsKnown5} of those years have figures; the others are unknown, not losses)` : ""}`,
  ].join("\n");
}

export function parseJpbReply(text, defaults) {
  return parseRates(text, defaults, JPB_BOUNDS, { growthKeys: ["growth"] });
}

// ── One entry point for every method with proposed assumptions ──

// Which rates each method proposes, and where its defaults come from.
const DEFAULT_SOURCE = (method) => ({ id: "D", title: "FinModel default (explained on the method page)", url: `/valuation/learn/${method}` });

export const PROPOSAL_KINDS = {
  dcf: {
    defaults: historyDefaults, system: ASSUMPTION_SYSTEM_PROMPT, context: buildAssumptionContext, parse: parseAssumptionReply,
    keys: ["revenueGrowth", "ebitdaMargin", "wacc", "terminalGrowth"],
    history: ["revenueGrowth", "ebitdaMargin", "taxRate", "daPct", "capexPct", "nwcPct", "terminalRoic"], conventions: ["wacc", "terminalGrowth"],
    fallback: "the company's own history",
  },
  ddm: {
    defaults: ddmDefaults, system: DDM_SYSTEM_PROMPT, context: buildDdmContext, parse: parseDdmReply,
    keys: ["growth", "longTermGrowth", "costOfEquity"], history: ["growth"], conventions: ["longTermGrowth", "costOfEquity"],
    fallback: "the company's own dividend history",
  },
  "total-payout": {
    defaults: totalPayoutDefaults, system: TOTAL_PAYOUT_SYSTEM_PROMPT, context: buildTotalPayoutContext, parse: parseTotalPayoutReply,
    keys: ["growth", "longTermGrowth", "costOfEquity"], history: ["growth"], conventions: ["longTermGrowth", "costOfEquity"],
    fallback: "the company's own payout history",
  },
  "justified-pb": {
    defaults: jpbDefaults, system: JPB_SYSTEM_PROMPT, context: buildJpbContext, parse: parseJpbReply,
    keys: ["growth", "costOfEquity"], history: [], conventions: ["growth", "costOfEquity"],
    fallback: "the company's own history",
  },
};

// Sources for history-based defaults: SEC data for figures taken from the
// company's filings, the method page for standard conventions.
export function defaultCitations(kind, c) {
  const k = PROPOSAL_KINDS[kind];
  const method = kind === "dcf" ? "dcf" : kind;
  const cites = { ...historyCitations(c, k.history), ...Object.fromEntries(k.conventions.map((key) => [key, DEFAULT_SOURCE(method)])) };
  // The discount rate cites Damodaran's table when it came from there.
  const rateKey = kind === "dcf" ? "wacc" : "costOfEquity";
  if (c.discount?.source?.page) cites[rateKey] = DAMODARAN_SOURCE(c.discount);
  return cites;
}

const DAMODARAN_SOURCE = (d) => ({ id: "DM", title: `Aswath Damodaran, Cost of Equity and Capital (US), ${d.source.label}`, url: d.source.page });

export function defaultsFor(kind, c) {
  const k = PROPOSAL_KINDS[kind];
  return { ...k.defaults(c), citations: defaultCitations(kind, c) };
}

// Runs the assumption step. `consume` uses one AI message from the daily
// allowance; `ask(system, user)` calls Claude. `sources` are guidance and
// news excerpts (lib/valuation/guidance.js): they go to Claude as context
// only, and every accepted rate cites the source it rests on. Falls back to
// history defaults (free) when the limit is reached or the reply isn't usable.
// `saved(system, user)`: an earlier answer to exactly this request, or null.
// When a limit stops the AI, that answer is used if there is one.
export async function proposeFor(kind, c, { consume, ask, sources = [], gate = async () => null, refund = async () => {}, saved = async () => null }) {
  const k = PROPOSAL_KINDS[kind];
  const defaults = defaultsFor(kind, c);
  const evidence = buildEvidence(c, sources);
  const user = evidence.text ? `${k.context(c)}\n\n${evidence.text}` : k.context(c);
  const system = `${k.system}\n${GROUNDING_RULES}`;
  const accept = (reply) => {
    const parsed = k.parse(reply, defaults);
    if (!parsed) return null;
    const citations = { ...defaults.citations, ...citationsFor(parseJson(reply), parsed.accepted, evidence) };
    return { ...parsed, citations, sourcesUsed: evidence.sources.map(({ id, title, url, kind: sk }) => ({ id, title, url, kind: sk })) };
  };
  const earlier = async () => { const reply = await saved(system, user).catch(() => null); return reply ? accept(reply) : null; };
  // AI unavailable or today's AI budget spent: defaults, no message used.
  const blocked = await gate().catch(() => null);
  if (blocked) return (await earlier()) || { ...defaults, aiUnavailable: true, notice: `${blocked.message} These assumptions come from ${k.fallback}.` };
  let usage;
  try {
    usage = await consume();
  } catch {
    // The daily count can't be read or raised, so no AI call is made.
    return (await earlier()) || { ...defaults, aiUnavailable: true, notice: `AI suggestions aren't available right now, so these assumptions come from ${k.fallback}.` };
  }
  if (!usage.allowed) {
    const before = await earlier();
    return before ? { ...before, usage } : { ...defaults, usage, limitReached: true, notice: `You've used today's AI messages, so these assumptions come from ${k.fallback} instead of the AI.` };
  }
  let reply = null;
  try {
    // validate: the reply passes our number and JSON checks. A reply that
    // doesn't is retried once on a stronger model.
    reply = await ask(system, user, (text) => !!k.parse(text, defaults));
  } catch (err) {
    if (err?.code === "ai_unavailable" || err?.code === "ai_paused") {
      await refund().catch(() => {});
      return { ...defaults, aiUnavailable: true, notice: `${err.message} These assumptions come from ${k.fallback}.` };
    }
    reply = null;
  }
  const accepted = accept(reply);
  if (!accepted) return { ...defaults, usage, notice: `The AI's suggestion couldn't be used, so these assumptions come from ${k.fallback}.` };
  return { ...accepted, usage };
}
