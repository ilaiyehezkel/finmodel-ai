// Strong / Average / Weak grades for business numbers, and the key stats
// strips on the Valuation, Moat and Management pages. Pure: no fetching.
//
// Colours are only for how the BUSINESS is doing (returns, margins, debt,
// growth). Nothing that depends on the share price relative to a valuation
// (P/E, EV/EBITDA, yields, a valuation range) is ever graded or coloured:
// green or red there would read as a signal to trade.

import { resolveBenchmark } from "../market/sectors.js";

export const GRADES = {
  strong: { word: "Strong", icon: "strong" },
  average: { word: "Average", icon: "average" },
  weak: { word: "Weak", icon: "weak" },
};

// The rules as shown in each metric's tooltip and in the report.
export const RULES = {
  returnSpread: "Strong if return on capital is 5 or more points above the cost of capital, Average if 0 to 5 points above, Weak if below it.",
  returnSpreadBank: "Strong if return on equity is 5 or more points above the cost of equity, Average if 0 to 5 points above, Weak if below it.",
  peerPercentile: (group) => `Compared with ${group}: Strong if above the 75th percentile, Average between the 25th and 75th, Weak below the 25th.`,
  leverage: "Net debt ÷ EBITDA: Strong under 1, Average 1 to 3, Weak over 3. Net cash counts as Strong.",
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

const groupLabel = (b) => (b ? `the ${b.group_name} ${b.level} (${b.n} companies)` : "its peers");
const fcfMargin = (m) => (ok(m.fcf_ttm) && ok(m.revenue_ttm) && m.revenue_ttm > 0 ? m.fcf_ttm / m.revenue_ttm : null);

const pct1 = (v) => `${(v * 100).toFixed(1)}%`;
const signedPct = (v) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)}%`;
const times = (v) => `${v.toFixed(1)}×`;
const pts = (v) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)} pts`;

// One tile: { id, label, value, grade|null, rule, detail }.
function peerTile(c, id, label, value, metric) {
  const b = resolveBenchmark(c.stats || [], c, metric);
  return {
    id, label,
    value: ok(value) ? pct1(value) : "—",
    grade: gradePercentile(value, b),
    detail: b && ok(b.median) ? `Peer median ${pct1(b.median)}` : "No peer data yet",
    rule: RULES.peerPercentile(groupLabel(b)),
  };
}

export function leverageTile(c) {
  const fin = !!c?.is_financial;
  const nd = netDebtToEbitda(c);
  return {
    id: "leverage", label: "Net debt ÷ EBITDA",
    value: fin ? "Not used for banks" : nd.netCash ? "Net cash" : ok(nd.value) ? times(nd.value) : nd.negativeEbitda ? "EBITDA below zero" : "—",
    grade: gradeLeverage(nd.value, { isFinancial: fin, netCash: nd.netCash }),
    detail: fin ? "Debt is a bank's raw material" : "Debt minus cash, over the last 12 months' EBITDA",
    rule: fin ? "Not graded for banks and insurers." : RULES.leverage,
  };
}

// Return on capital (or equity, for banks) against the hurdle rate.
export function returnTile({ ret, hurdle, isFinancial, year }) {
  return {
    id: "returns", label: isFinancial ? "Return on equity vs cost of equity" : "Return on capital vs cost of capital",
    value: ok(ret) && ok(hurdle) ? pts(ret - hurdle) : "—",
    grade: gradeSpread(ret, hurdle),
    detail: ok(ret) && ok(hurdle) ? `${pct1(ret)} vs ${pct1(hurdle)}${year ? `, fiscal ${year}` : ""}` : "Not available",
    rule: isFinancial ? RULES.returnSpreadBank : RULES.returnSpread,
  };
}

// Business quality: the Moat page strip, reusable in the full report.
export function businessTiles(c, { returns = null } = {}) {
  const m = c?.m || {};
  const fallbackRet = { ret: m.roic, hurdle: c?.discount?.wacc, isFinancial: !!c?.is_financial };
  return [
    returnTile(returns || fallbackRet),
    peerTile(c, "gross", "Gross margin", m.gross_margin, "gross_margin"),
    peerTile(c, "operating", "Operating margin", m.operating_margin, "operating_margin"),
    peerTile(c, "growth", "Revenue growth", m.revenue_growth, "revenue_growth"),
    peerTile(c, "fcf", "Free cash flow margin", fcfMargin(m), "fcf_margin"),
    leverageTile(c),
  ].filter((t) => !(c?.is_financial && t.id === "gross" && !ok(m.gross_margin)));
}

// The Valuation page's key stats. Price-based numbers are never graded.
export function keyStats(c) {
  const m = c?.m || {};
  const peer = (metric) => resolveBenchmark(c?.stats || [], c || {}, metric);
  const multiple = (id, label, v, metric) => {
    const b = peer(metric);
    return { id, label, value: ok(v) && v > 0 ? times(v) : "—", grade: null, detail: b && ok(b.median) ? `Peer median ${times(b.median)}` : "No peer median", rule: RULES.notGraded };
  };
  const fcfYield = ok(m.fcf_ttm) && ok(m.market_cap) && m.market_cap > 0 ? m.fcf_ttm / m.market_cap : null;
  const sc = shareChange5y(c);
  return [
    multiple("pe", "P/E", m.pe, "pe"),
    multiple("ev_ebitda", "EV / EBITDA", m.ev_ebitda, "ev_ebitda"),
    { id: "div_yield", label: "Dividend yield", value: ok(m.dividend_yield) ? pct1(m.dividend_yield) : "None", grade: null, detail: "Last 12 months' dividends ÷ price", rule: RULES.notGraded },
    { id: "fcf_yield", label: "Free cash flow yield", value: ok(fcfYield) ? pct1(fcfYield) : "—", grade: null, detail: "Last 12 months' free cash flow ÷ market value", rule: RULES.notGraded },
    leverageTile(c),
    { id: "shares", label: "Share count, 5 years", value: sc ? signedPct(sc.value) : "—", grade: null, detail: sc ? `Diluted shares, fiscal ${sc.from} to ${sc.to}${sc.value < 0 ? " (fewer shares: buybacks)" : sc.value > 0 ? " (more shares: dilution)" : ""}` : "Not enough history", rule: "Shown for context, not graded." },
  ];
}

// Track record score bands (unchanged) as a grade.
export function scoreGrade(band) {
  return /^strong/i.test(band || "") ? "strong" : /^mixed/i.test(band || "") ? "average" : /^weak/i.test(band || "") ? "weak" : null;
}

// The Moat page's own return figure: the latest fiscal year's ROIC (ROE for
// banks) from its computed table, against today's hurdle rate.
export function moatReturn(n) {
  if (!n?.returns?.years) return null;
  const key = n.isFinancial ? "roe" : "roic";
  const y = [...n.returns.years].reverse().find((r) => ok(r[key]));
  return { ret: y ? y[key] : null, hurdle: n.hurdle?.value ?? null, isFinancial: !!n.isFinancial, year: y?.fiscalYear ?? null };
}
