// Strong / Average / Weak grades for business numbers, and the key stats
// strips on the Valuation, Moat and Management pages. Pure: no fetching.
//
// Colours are only for how the BUSINESS is doing (returns, margins, debt,
// growth). Nothing that depends on the share price relative to a valuation
// (P/E, EV/EBITDA, yields, a valuation range) is ever graded or coloured:
// green or red there would read as a signal to trade.

import { resolveBenchmark } from "../market/sectors.js";
import { NOT_MEANINGFUL, notMeaningful, exMeaningless } from "./moat.js";
import { money, oneTimeHeadline, pct as pct1, signedPct } from "./wording.js";

export const GRADES = {
  strong: { word: "Strong", icon: "strong" },
  average: { word: "Average", icon: "average" },
  weak: { word: "Weak", icon: "weak" },
};

// The rules as shown in each metric's tooltip and in the report.
export const RULES = {
  returnSpread: "Return on capital is the profit a company makes on the money put into it. The cost of capital is what that money costs (what lenders and shareholders expect back). Strong: 5 or more points above that cost. Average: 0 to 5 points above. Weak: below it.",
  returnSpreadBank: "Return on equity is the profit a bank makes on its shareholders' money. The cost of equity is what shareholders expect back. Strong: 5 or more points above that. Average: 0 to 5 points above. Weak: below it.",
  peerPercentile: (group) => `Compared with ${group}. Strong: in the top quarter. Average: in the middle half. Weak: in the bottom quarter.`,
  leverage: "Net debt is debt minus cash. EBITDA is a year's profit before interest, tax and wear on equipment. Strong: debt under 1 year of that profit, or more cash than debt. Average: 1 to 3 years. Weak: over 3 years.",
  notGraded: "Not graded: this number depends on the share price, and a colour here could read as a signal to trade.",
  scoreBands: "The track record score's own bands: Strong record 75 and above, Mixed record 50 to 74, Weak record below 50.",
};

const ok = (v) => typeof v === "number" && Number.isFinite(v);

// Return minus the hurdle, in percentage points: ≥ 5 Strong, 0–5 Average, < 0 Weak.
export function gradeSpread(ret, hurdle) {
  if (!ok(ret) || !ok(hurdle)) return null;
  const spread = ret - hurdle;
  return spread >= 0.05 ? "strong" : spread >= 0 ? "average" : "weak";
}

// Against a peer group's 25th and 75th percentiles.
export function gradePercentile(value, bench) {
  if (!ok(value) || !bench || !ok(bench.p25) || !ok(bench.p75)) return null;
  return value > bench.p75 ? "strong" : value >= bench.p25 ? "average" : "weak";
}

// Net debt ÷ EBITDA; never for banks and insurers (debt is their raw material).
export function gradeLeverage(ratio, { isFinancial = false, netCash = false } = {}) {
  if (isFinancial) return null;
  if (netCash) return "strong";
  if (!ok(ratio)) return null;
  return ratio < 1 ? "strong" : ratio <= 3 ? "average" : "weak";
}

// ── Numbers from the company record ─────────────────────────────

const cashOf = (m) => (ok(m.cash_and_investments) ? m.cash_and_investments : ok(m.cash) ? m.cash : null);

export function netDebtToEbitda(c) {
  const m = c?.m || {};
  const cash = cashOf(m);
  if (!ok(m.total_debt) || cash === null) return { value: null, netCash: false };
  const net = m.total_debt - cash;
  if (net <= 0) return { value: net / (ok(m.ebitda_ttm) && m.ebitda_ttm > 0 ? m.ebitda_ttm : 1), netCash: true };
  if (!ok(m.ebitda_ttm) || m.ebitda_ttm <= 0) return { value: null, netCash: false, negativeEbitda: true };
  return { value: net / m.ebitda_ttm, netCash: false };
}

// Diluted share count, latest fiscal year against five years before.
export function shareChange5y(c) {
  const rows = (c?.fy || []).filter((r) => ok(r.shares_diluted) && r.shares_diluted > 0);
  if (rows.length < 6) return null;
  const last = rows[rows.length - 1];
  const first = rows.find((r) => r.fiscal_year === last.fiscal_year - 5) || rows[rows.length - 6];
  return { value: last.shares_diluted / first.shares_diluted - 1, from: first.fiscal_year, to: last.fiscal_year };
}

const groupLabel = (b) => (b ? `similar companies (${b.group_name}, ${b.n} companies)` : "similar companies");
const fcfMargin = (m) => (ok(m.fcf_ttm) && ok(m.revenue_ttm) && m.revenue_ttm > 0 ? m.fcf_ttm / m.revenue_ttm : null);

const times = (v) => `${v.toFixed(1)}×`;
const capped = (v) => (v > 1 ? "over 100%" : pct1(v));

// One tile: { id, label, value, grade|null, rule, detail }.
// A group that isn't the company's own industry or sector is named.
export const similarTo = (b) => (b?.of ? `Similar companies (${b.group_name})` : "Similar companies");

function peerTile(c, id, label, value, metric, meaning) {
  const b = resolveBenchmark(c.stats || [], c, metric);
  return {
    id, label,
    value: ok(value) ? pct1(value) : "—",
    grade: gradePercentile(value, b),
    detail: b && ok(b.median) ? `${similarTo(b)}: ${pct1(b.median)}.` : "No comparison yet.",
    rule: `${meaning} ${RULES.peerPercentile(groupLabel(b))}`,
  };
}

export function leverageTile(c) {
  const fin = !!c?.is_financial;
  const nd = netDebtToEbitda(c);
  const years = ok(nd.value) ? nd.value : null;
  return {
    id: "leverage", label: "Debt",
    value: fin ? "Not used for banks" : nd.netCash ? "More cash than debt" : years !== null ? `${years.toFixed(1)} years of profit` : nd.negativeEbitda ? "No profit to compare" : "—",
    grade: gradeLeverage(nd.value, { isFinancial: fin, netCash: nd.netCash }),
    detail: fin ? "Borrowing is how a bank does business, so this isn't used."
      : nd.netCash ? "It could pay off all its debt with the cash it has."
      : years !== null ? `Debt equals ${years < 0.75 ? "less than 1 year" : years < 1.5 ? "about 1 year" : `about ${Math.round(years)} years`} of profit (net debt ÷ EBITDA: ${years.toFixed(1)}).`
      : "Not available.",
    rule: fin ? "Not graded for banks and insurers." : RULES.leverage,
  };
}

// What the return means against its cost, in words.
function returnWords(ret, hurdle) {
  const d = ret - hurdle;
  return d >= 0.05 ? "Earns well above what its money costs" : d >= 0.005 ? "Earns a bit more than its money costs" : d > -0.005 ? "Earns about what its money costs" : "Earns less than its money costs";
}

// Return on capital (or equity, for banks) against the hurdle rate.
// exGoodwill: the same without goodwill and acquired intangibles.
// Every figure carries its period, because the same company shows a
// different figure for the last 12 months (latest balance sheet) and for a
// fiscal year (average of the start and end of the year).
export const PERIOD_RULE = {
  ttm: "Last 12 months: profit over the last 12 months ÷ the money invested at the latest balance sheet.",
  fiscal: "Fiscal year: profit over that fiscal year ÷ the average money invested at its start and end, so it differs from the last-12-months figure on other pages.",
};
export function returnTile({ ret, hurdle, isFinancial, year, period = null, exGoodwill = false, meaningless = false, why = NOT_MEANINGFUL }) {
  const base = isFinancial ? "Return on equity" : "Return on capital";
  const when = year ? `fiscal ${year}` : period;
  const what = when ? `${base}, ${when}` : base;
  const periodRule = year ? ` ${PERIOD_RULE.fiscal}` : period ? ` ${PERIOD_RULE.ttm}` : "";
  if (exGoodwill && meaningless) {
    return {
      id: "returnsEx", label: `${base}, without goodwill${when ? `, ${when}` : ""}`, value: "Not meaningful", grade: null,
      detail: why,
      rule: "Not graded. Leaving out goodwill and other intangibles from buying companies leaves too little money invested to measure against.",
    };
  }
  return {
    id: exGoodwill ? "returnsEx" : "returns",
    label: exGoodwill ? `${base}, without goodwill${when ? `, ${when}` : ""}` : exGoodwill === false && year ? `${base}, with goodwill, ${when}` : what,
    value: ok(ret) ? capped(ret) : "—",
    grade: gradeSpread(ret, hurdle),
    detail: ok(ret) && ok(hurdle) ? `${returnWords(ret, hurdle)}: ${capped(ret)} vs ${pct1(hurdle)}${when ? ` (${when})` : ""}.` : "Not available.",
    rule: `${exGoodwill ? "Leaves out goodwill and other intangibles from buying companies, to show how good the business underneath is. " : year ? "Counts what the company paid for the businesses it bought, to show whether those purchases paid off. " : ""}${isFinancial ? RULES.returnSpreadBank : RULES.returnSpread}${periodRule}`,
  };
}

// Business quality: the Moat page strip, reusable in the full report.
// returns / returnsEx: from moatReturns(numbers) when the Moat numbers are in.
export function businessTiles(c, { returns = null, returnsEx = null } = {}) {
  const m = c?.m || {};
  const fallbackRet = { ret: m.roic, hurdle: c?.discount?.wacc, isFinancial: !!c?.is_financial, period: "last 12 months" };
  return [
    returnTile(returns || fallbackRet),
    ...(returnsEx ? [returnTile({ ...returnsEx, exGoodwill: true })] : []),
    peerTile(c, "gross", "Gross margin", m.gross_margin, "gross_margin", "Gross margin is how much of each sale is left after the direct cost of making it."),
    peerTile(c, "operating", "Operating margin", m.operating_margin, "operating_margin", "Operating margin is how much of each sale is left as profit after running the business."),
    peerTile(c, "growth", "Sales growth", m.revenue_growth, "revenue_growth", "How much sales grew over the last year."),
    peerTile(c, "fcf", "Free cash flow margin", fcfMargin(m), "fcf_margin", "Free cash flow is the cash left after paying for running and investing in the business. This is that cash as a share of sales."),
    leverageTile(c),
  ].filter((t) => !(c?.is_financial && t.id === "gross" && !ok(m.gross_margin)));
}

// The Valuation page's key stats. Price-based numbers are never graded.
export function keyStats(c) {
  const m = c?.m || {};
  const peer = (metric) => resolveBenchmark(c?.stats || [], c || {}, metric);
  const multiple = (id, label, v, metric, explain) => {
    const b = peer(metric);
    return { id, label, value: ok(v) && v > 0 ? times(v) : "—", grade: null, detail: `${ok(v) && v > 0 ? explain(v) : "Not available."}${b && ok(b.median) ? ` Similar companies: ${times(b.median)}.` : ""}`, rule: RULES.notGraded };
  };
  const fcfYield = ok(m.fcf_ttm) && ok(m.market_cap) && m.market_cap > 0 ? m.fcf_ttm / m.market_cap : null;
  const sc = shareChange5y(c);
  return [
    multiple("pe", "P/E", m.pe, "pe", (v) => m.core_earnings?.adjusted
      ? `The price is ${Math.round(v)} times a year's profit. ${oneTimeHeadline(m.core_earnings)} (${money(m.core_earnings.reported)} of net income as reported in the 10-K and 10-Q filings), so profit here is operating profit less interest, after tax.`
      : `The price is ${Math.round(v)} times a year's profit per share.`),
    multiple("ev_ebitda", "EV / EBITDA", m.ev_ebitda, "ev_ebitda", (v) => `The whole company, debt included, costs ${Math.round(v)} times a year's profit before interest, tax and wear on equipment.`),
    { id: "div_yield", label: "Dividend yield", value: ok(m.dividend_yield) && m.dividend_yield > 0 ? pct1(m.dividend_yield) : "None", grade: null, detail: ok(m.dividend_yield) && m.dividend_yield > 0 ? `Its dividends for the last four quarters came to about $${(m.dividend_yield * 100).toFixed(2)} for each $100 of shares.` : "It paid no dividend over the last year.", rule: RULES.notGraded },
    { id: "fcf_yield", label: "Free cash flow yield", value: ok(fcfYield) ? pct1(fcfYield) : "—", grade: null, detail: ok(fcfYield) ? `For each $100 the company is worth on the market, it made about $${(fcfYield * 100).toFixed(2)} of spare cash last year.` : "Not available.", rule: RULES.notGraded },
    leverageTile(c),
    { id: "shares", label: "Number of shares, 5 years", value: sc ? signedPct(sc.value) : "—", grade: null, detail: sc ? (sc.value < -0.005 ? `Fewer shares than in ${sc.from}, so each share owns a bigger slice. The company bought back its own shares.` : sc.value > 0.005 ? `More shares than in ${sc.from}, so each share owns a smaller slice.` : `About the same number of shares as in ${sc.from}.`) : "Not enough history.", rule: "Shown for context, not graded." },
  ];
}

// Track record score bands (unchanged) as a grade.
export function scoreGrade(band) {
  return /^strong/i.test(band || "") ? "strong" : /^mixed/i.test(band || "") ? "average" : /^weak/i.test(band || "") ? "weak" : null;
}

// The Moat page's own return figures, latest fiscal year: ROIC (ROE for
// banks) with goodwill, and without goodwill and acquired intangibles,
// against today's hurdle rate. { returns, returnsEx }.
export function moatReturns(n) {
  if (!n?.returns?.years) return { returns: null, returnsEx: null };
  const base = n.isFinancial ? "roe" : "roic";
  const pick = (key) => {
    const y = [...n.returns.years].reverse().find((r) => ok(r[key]));
    return y ? { ret: y[key], hurdle: n.hurdle?.value ?? null, isFinancial: !!n.isFinancial, year: y.fiscalYear } : null;
  };
  const withGw = pick(base);
  // Without goodwill, for the same latest year: not meaningful when it's
  // over 100% or can't be worked out (bought assets larger than all the money).
  const exKey = `${base}ExGoodwill`;
  const latest = [...n.returns.years].reverse().find((r) => ok(r[base]));
  const returnsEx = latest && exMeaningless(latest, exKey)
    ? { ret: null, hurdle: n.hurdle?.value ?? null, isFinancial: !!n.isFinancial, year: latest.fiscalYear, exGoodwill: true, meaningless: true, why: notMeaningful(n.returns.years, exKey) }
    : pick(exKey);
  return { returns: withGw || { ret: null, hurdle: n.hurdle?.value ?? null, isFinancial: !!n.isFinancial }, returnsEx };
}
