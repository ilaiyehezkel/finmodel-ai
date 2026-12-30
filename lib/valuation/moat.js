// Moat section: the numbers (pure functions, code only, no AI).
//
// FinModel gathers evidence for and against a durable competitive
// advantage; the user makes the call. Nothing here labels a company's
// advantage or recommends anything: text states what the figures show.
//
//   Return on invested capital, up to 10 years:
//     NOPAT = operating income × (1 − tax rate). The tax rate is the
//     effective rate (income tax ÷ pretax income) clamped to 0–35%, or 21%
//     when it's missing or distorted (pretax loss, or a rate below −10% or
//     above 60%).
//     Invested capital = total equity + total debt + operating lease
//     liabilities − cash and investments beyond operating cash (2% of the
//     year's sales) and dividends declared but unpaid, averaged over the
//     start and end of each year (lib/market/investedCapital.js, the same
//     rule as every other page). With leases in invested capital, the interest
//     part of lease cost is added back to operating income: start-of-year
//     lease liabilities × the pre-tax cost of debt (Damodaran).
//     Compared with the company's cost of capital (Damodaran data, today's
//     estimate used for every year).
//   Banks and insurers: return on equity (net income ÷ average equity)
//   against the cost of equity, because borrowed money is the raw material of their business.
//   Gross and operating margins: level, spread (standard deviation), trend
//   and the industry median FinModel uses for valuation.
//   Pricing power: gross margin through the 2021–2023 cost inflation.
//   Reinvestment: capex and R&D as a share of revenue.
//
// A year is left blank, with the reason, only when invested capital is zero
// or negative or a figure is missing. Years with large acquisitions are
// shown with a note.
//   Gross margin uses one definition every year: revenue − the cost-of-sales
//   tag the company reports most often, so a year tagged differently in its
//   filing doesn't stand out.

import { investedCapitalAt } from "../market/investedCapital.js";
import { displayName } from "./companyName.js";

export const MOAT_NUMBERS_VERSION = 7;   // 7: debt that couldn't be read is never counted as zero; 6: only cash beyond operating cash and dividends owed leaves invested capital; 2: acquisition years shown, lease interest, one gross margin definition; 3-4: return without goodwill, unsecured debt, clearing money
export const MAX_YEARS = 10;
export const TAX = { min: 0, max: 0.35, fallback: 0.21, distortedBelow: -0.1, distortedAbove: 0.6 };
export const RETURN_CAP = 1;               // returns above 100% are shown as "over 100%"
export const ACQUISITION_SHARE = 0.25;   // acquisitions above this share of starting invested capital get a note
export const PEER_MIN_REVENUE = 1e9;     // margin medians count peers with more revenue than this
export const MIN_MARGIN_PEERS = 3;       // fewer qualifying industry peers: use the sector
export const STEADY_SPREAD = 0.1;        // max − min margin within 10 points: "stayed between"
export const FLAT_TREND = 0.0025;        // under 0.25 points a year: flat
// Pricing power: within 1.5 points and 15% of the 2021 level is steady;
// more than 4 points or 40% is a fall; in between, it slipped.
export const PRICING = { steady: 0.015, steadyShare: 0.15, fell: 0.04, fellShare: 0.4 };

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const DAY = 86400000;
const near = (a, b, days = 10) => Math.abs(Date.parse(a) - Date.parse(b)) <= days * DAY;
const year = (iso) => Number(String(iso).slice(0, 4));
const pct1 = (v) => `${v <= -0.0005 ? "−" : ""}${Math.abs(v * 100).toFixed(1)}%`;
const pct0 = (v) => `${v <= -0.005 ? "−" : ""}${Math.abs(Math.round(v * 100))}%`;
const pts = (v) => `${Math.abs(v * 100).toFixed(1)} points`;
const money = (v) => {
  if (!ok(v)) return "—";
  const a = Math.abs(v);
  const s = a >= 1e12 ? `${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(0)}M` : a.toFixed(0);
  return `${v < 0 ? "−" : ""}$${s}`;
};
export const fmt = { pct1, pct0, money, pts };

// ── Extra figures from the SEC company facts (not stored in financials) ──

export const EXTRA_TAGS = {
  pretax: { kind: "flow", tags: [
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
  ] },
  rnd: { kind: "flow", tags: ["ResearchAndDevelopmentExpense", "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost", "ResearchAndDevelopmentExpenseSoftwareExcludingAcquiredInProcessCost"] },
  acquisitions: { kind: "flow", tags: ["PaymentsToAcquireBusinessesNetOfCashAcquired", "PaymentsToAcquireBusinessesGross"] },
  leases: { kind: "instant", tags: ["OperatingLeaseLiability"], parts: ["OperatingLeaseLiabilityCurrent", "OperatingLeaseLiabilityNoncurrent"] },
  goodwill: { kind: "instant", tags: ["Goodwill"] },
  // Acquired intangible assets (customer lists, brands, technology bought
  // with companies) and their yearly amortization.
  intangibles: { kind: "instant", tags: ["IntangibleAssetsNetExcludingGoodwill", "FiniteLivedIntangibleAssetsNet"] },
  amortization: { kind: "flow", tags: ["AmortizationOfIntangibleAssets"] },
  // Bonds tagged only as unsecured debt (CME Group): used when the stored
  // total debt is missing.
  unsecuredDebt: { kind: "instant", tags: ["UnsecuredLongTermDebt"] },
  unsecuredDebtCurrent: { kind: "instant", tags: ["UnsecuredDebtCurrent"] },
  // Exchanges and clearing houses: cash held for clearing members (margin
  // deposits and guaranty funds). Total cash including restricted cash, and
  // margin deposits where tagged, to size it for the note.
  cashWithRestricted: { kind: "instant", tags: ["CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"] },
  marginDeposits: { kind: "instant", tags: ["GoodFaithAndMarginDepositsWithBrokerDealers"] },
};
export const COST_TAGS = ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfServices"];

function tagRows(cf, tag) {
  return (cf?.facts?.["us-gaap"]?.[tag]?.units?.USD || []).filter((r) => /^10-K/.test(r.form || "") && ok(r.val) && r.end);
}

// Latest-filed value per period end. Flows: full years only.
function series(cf, tag, kind) {
  const out = new Map();
  for (const r of tagRows(cf, tag)) {
    if (kind === "flow") {
      if (!r.start) continue;
      const d = (Date.parse(r.end) - Date.parse(r.start)) / DAY;
      if (d < 340 || d > 390) continue;
    } else if (r.start) continue;
    const cur = out.get(r.end);
    if (!cur || r.filed > cur.filed) out.set(r.end, { val: r.val, filed: r.filed });
  }
  return out;
}

// { pretax: {end: value}, rnd, acquisitions, leases, goodwill } from a
// companyfacts JSON. The first tag with a value for a date wins.
export function moatExtras(cf) {
  const out = {};
  for (const [key, spec] of Object.entries(EXTRA_TAGS)) {
    const vals = {};
    for (const tag of spec.tags) for (const [end, f] of series(cf, tag, spec.kind)) if (!(end in vals)) vals[end] = f.val;
    if (spec.parts) {
      const [a, b] = spec.parts.map((t) => series(cf, t, "instant"));
      for (const [end, f] of a) if (!(end in vals) && b.has(end)) vals[end] = f.val + b.get(end).val;
    }
    out[key] = vals;
  }
  // Each cost-of-sales tag on its own, so one can be used for every year.
  out.costByTag = {};
  for (const tag of COST_TAGS) {
    const m = series(cf, tag, "flow");
    if (m.size) out.costByTag[tag] = Object.fromEntries([...m].map(([end, f]) => [end, f.val]));
  }
  return out;
}

// Gross profit on one definition: revenue − the cost tag that covers the
// most years. Returns rows with gross_profit replaced, the tag, and the years
// whose stored figure differed by more than half a point of revenue.
export function consistentGross(fy, extras = {}) {
  const tags = Object.entries(extras.costByTag || {});
  if (!tags.length) return { rows: fy, tag: null, fixes: [] };
  const cover = (m) => fy.filter((r) => ok(extraAt(m, r.period_end))).length;
  const [tag, costs] = tags.reduce((best, t) => (cover(t[1]) > cover(best[1]) ? t : best));
  if (cover(costs) < Math.ceil(fy.filter((r) => ok(r.revenue)).length / 2)) return { rows: fy, tag: null, fixes: [] };
  const fixes = [];
  const rows = fy.map((r) => {
    const cost = extraAt(costs, r.period_end);
    if (!ok(cost) || !ok(r.revenue) || r.revenue <= 0) return r;
    const gp = r.revenue - cost;
    if (ok(r.gross_profit) && Math.abs(gp - r.gross_profit) / r.revenue > 0.005) {
      fixes.push({ fiscalYear: r.fiscal_year ?? year(r.period_end), stored: r.gross_profit / r.revenue, used: gp / r.revenue });
    }
    return { ...r, gross_profit: gp };
  });
  return { rows, tag, fixes };
}

const extraAt = (map, end) => {
  if (!map) return null;
  if (ok(map[end])) return map[end];
  for (const [e, v] of Object.entries(map)) if (near(e, end) && ok(v)) return v;
  return null;
};

// ── Fiscal-year rows ────────────────────────────────────────────

// Rows from the financials table (or the pipeline's extracted periods),
// oldest first, one per fiscal year.
export function fyRowsFromPeriods(periods) {
  const v = (p, k) => p.values?.[k]?.value ?? null;
  const keys = ["revenue", "gross_profit", "operating_income", "net_income", "income_tax", "total_equity", "total_debt", "cash", "short_term_investments", "capex"];
  return periods.filter((p) => p.type === "FY").map((p) => ({ period_end: p.end, fiscal_year: p.fiscalYear, ...Object.fromEntries(keys.map((k) => [k, v(p, k)])) }))
    .sort((a, b) => (a.period_end < b.period_end ? -1 : 1));
}

// ── Return on capital ───────────────────────────────────────────

export function taxRate(row, pretax) {
  const tax = row.income_tax;
  const base = ok(pretax) ? pretax : ok(row.net_income) && ok(tax) ? row.net_income + tax : null;
  if (!ok(tax) || !ok(base)) return { rate: TAX.fallback, source: "fallback", why: "tax figures missing" };
  if (base <= 0) return { rate: TAX.fallback, source: "fallback", why: "pretax loss" };
  const raw = tax / base;
  if (raw < TAX.distortedBelow || raw > TAX.distortedAbove) return { rate: TAX.fallback, source: "fallback", why: `effective rate ${pct0(raw)} looks distorted`, raw };
  const rate = Math.min(TAX.max, Math.max(TAX.min, raw));
  return { rate, source: rate === raw ? "effective" : "clamped", raw };
}

// Debt from the stored total, or the unsecured debt tags when the total is
// missing (the market-data pipeline didn't recognize the company's tags).
export function debtAt(row, extras = {}) {
  if (ok(row.total_debt)) return row.total_debt;
  const lt = extraAt(extras.unsecuredDebt, row.period_end);
  if (!ok(lt)) return null;
  const cur = extraAt(extras.unsecuredDebtCurrent, row.period_end);
  return lt + (ok(cur) ? cur : 0);
}

// Equity + debt + operating leases − cash − short-term investments. Cash is
// the company's own cash and equivalents only: money an exchange or clearing
// house holds for its members (margin deposits, guaranty funds) is a
// separate line, and so is the matching amount it owes them, so neither
// is in here.
export function investedCapital(row, leases) {
  const cash = ok(row.cash) ? row.cash + (row.short_term_investments ?? 0) + (row.long_term_marketable_securities ?? 0) : null;
  const ic = investedCapitalAt({ equity: row.total_equity, debt: row.total_debt ?? 0, leases, cashAndInvestments: cash, revenue: row.revenue, owed: row.dividends_payable });
  return { ...ic, parts: { ...ic.parts, cash: row.cash, shortTermInvestments: row.short_term_investments ?? 0 } };
}

// A company with no debt: the latest balance sheet was read and has none
// (stored as 0, null means unread), and no fiscal year shows any. Its years
// without a debt figure are then years without debt.
export function debtFree(fy, latestDebt) {
  return latestDebt === 0 && !fy.some((r) => ok(r.total_debt) && r.total_debt !== 0);
}

// One entry per year with a prior year-end, newest MAX_YEARS kept.
// latestDebt: total debt on the latest balance sheet (company_metrics).
export function returnsByYear(fyIn, extras = {}, { financial = false, debtCost = null, latestDebt = null } = {}) {
  let fy = fyIn.map((r) => ({ ...r, total_debt: debtAt(r, extras) }));
  if (debtFree(fy, latestDebt)) fy = fy.map((r) => ({ ...r, total_debt: 0 }));
  const out = [];
  for (let i = 1; i < fy.length; i++) {
    const prev = fy[i - 1];
    const row = fy[i];
    // Goodwill and acquired intangibles at the start and end of the year.
    const acquired = (r) => { const g = extraAt(extras.goodwill, r.period_end); const n = extraAt(extras.intangibles, r.period_end); return ok(g) || ok(n) ? (ok(g) ? g : 0) + (ok(n) ? n : 0) : null; };
    const acq = [acquired(prev), acquired(row)];
    const avgAcquired = acq.every(ok) ? (acq[0] + acq[1]) / 2 : null;
    const y = { end: row.period_end, year: year(row.period_end), fiscalYear: row.fiscal_year ?? year(row.period_end) };
    if (financial) {
      const eq = [prev.total_equity, row.total_equity];
      y.netIncome = row.net_income;
      y.avgEquity = eq.every(ok) ? (eq[0] + eq[1]) / 2 : null;
      if (!ok(y.netIncome)) y.unreliable = "net income not reported";
      else if (!ok(y.avgEquity)) y.unreliable = "shareholders' equity not reported";
      else if (y.avgEquity <= 0) y.unreliable = "shareholders' equity was negative";
      else y.roe = y.netIncome / y.avgEquity;
      // Return on tangible equity: without goodwill and acquired intangibles.
      if (ok(y.roe) && ok(avgAcquired)) {
        y.avgTangibleEquity = y.avgEquity - avgAcquired;
        if (y.avgTangibleEquity > 0) y.roeExGoodwill = y.netIncome / y.avgTangibleEquity;
        else y.exUnreliable = "goodwill and acquired intangibles are larger than shareholders' equity";
      }
      out.push(y);
      continue;
    }
    const tax = taxRate(row, extraAt(extras.pretax, row.period_end));
    const start = investedCapital(prev, extraAt(extras.leases, prev.period_end));
    const end = investedCapital(row, extraAt(extras.leases, row.period_end));
    // The interest part of lease cost, added back because the leases are
    // counted as capital (start-of-year liabilities × pre-tax cost of debt).
    const leaseStart = extraAt(extras.leases, prev.period_end);
    const leaseInterest = ok(leaseStart) && ok(debtCost) ? leaseStart * debtCost : 0;
    Object.assign(y, {
      operatingIncome: row.operating_income, leaseInterest, taxRate: tax.rate, taxSource: tax.source, taxWhy: tax.why || null,
      nopat: ok(row.operating_income) ? (row.operating_income + leaseInterest) * (1 - tax.rate) : null,
      icStart: start.value, icEnd: end.value, icParts: end.parts,
      investedCapital: ok(start.value) && ok(end.value) ? (start.value + end.value) / 2 : null,
    });
    const paid = extraAt(extras.acquisitions, row.period_end);
    const gw = [extraAt(extras.goodwill, prev.period_end), extraAt(extras.goodwill, row.period_end)];
    const gwJump = gw.every(ok) ? gw[1] - gw[0] : null;
    y.acquisitions = Math.max(ok(paid) ? paid : 0, ok(gwJump) ? gwJump : 0) || null;
    // A year without a debt figure is missing it, not free of debt.
    const noDebt = [prev.total_debt == null && "start", row.total_debt == null && "end"].filter(Boolean);
    if (!ok(y.nopat)) y.unreliable = "operating income not reported";
    else if (noDebt.length) y.unreliable = `total debt couldn't be read at the ${noDebt.join(" or ")} of the year`;
    else if (!ok(y.investedCapital)) y.unreliable = `${start.missing || end.missing || "balance sheet figures"} not reported`;
    else if (y.investedCapital <= 0) y.unreliable = "invested capital was negative (more cash than equity and debt), so a return on it means nothing";
    else {
      y.roic = y.nopat / y.investedCapital;
      // Without goodwill and acquired intangibles: the capital the business
      // itself runs on, and profit before amortizing what was bought.
      if (ok(avgAcquired)) {
        const amort = extraAt(extras.amortization, row.period_end);
        y.acquiredCapital = avgAcquired;
        y.amortization = ok(amort) ? amort : null;
        y.nopatExGoodwill = y.nopat + (ok(amort) ? amort * (1 - tax.rate) : 0);
        y.investedCapitalExGoodwill = y.investedCapital - avgAcquired;
        if (y.investedCapitalExGoodwill > 0) y.roicExGoodwill = y.nopatExGoodwill / y.investedCapitalExGoodwill;
        else y.exUnreliable = "goodwill and acquired intangibles are larger than all the capital, so the business runs on almost nothing else";
      }
      if (ok(start.value) && start.value > 0 && y.acquisitions > ACQUISITION_SHARE * start.value) {
        // The rise in goodwill isn't what was paid: say which one this is.
        const what = ok(gwJump) && !(ok(paid) && paid >= gwJump) ? `goodwill rose by about ${money(y.acquisitions)} that year, from companies bought` : `includes about ${money(y.acquisitions)} of acquisitions that year`;
        y.note = `${what} (${pct0(y.acquisitions / start.value)} of starting invested capital), so capital jumped partway through the year`;
      }
    }
    out.push(y);
  }
  return out.slice(-MAX_YEARS);
}

export function returnsSummary(years, hurdle, { financial = false, exGoodwill = false } = {}) {
  const key = `${financial ? "roe" : "roic"}${exGoodwill ? "ExGoodwill" : ""}`;
  const usable = years.filter((y) => ok(y[key]));
  const beat = usable.filter((y) => y[key] > hurdle).length;
  const spread = usable.length ? usable.reduce((a, y) => a + (y[key] - hurdle), 0) / usable.length : null;
  const avg = usable.length ? usable.reduce((a, y) => a + y[key], 0) / usable.length : null;
  // Above 100% the figure says more about how little capital is left once
  // goodwill is taken out than about the business: shown as "over 100%".
  const overCap = usable.filter((y) => y[key] > RETURN_CAP).length;
  return { measure: financial ? "Return on equity" : "Return on invested capital", key, hurdle, overCap, hurdleLabel: financial ? "cost of equity" : "cost of capital", years: years.length, usable: usable.length, beat, avgSpread: spread, avg, skipped: years.filter((y) => !ok(y[key])).map((y) => ({ year: y.fiscalYear, why: y.unreliable })) };
}

// ── Margins ─────────────────────────────────────────────────────

export function stats(points) {
  const v = points.filter((p) => ok(p.value));
  if (!v.length) return null;
  const n = v.length;
  const mean = v.reduce((a, p) => a + p.value, 0) / n;
  const sd = Math.sqrt(v.reduce((a, p) => a + (p.value - mean) ** 2, 0) / n);
  let slope = null;
  if (n >= 3) {
    const xm = v.reduce((a, p) => a + p.x, 0) / n;
    const num = v.reduce((a, p) => a + (p.x - xm) * (p.value - mean), 0);
    const den = v.reduce((a, p) => a + (p.x - xm) ** 2, 0);
    slope = den ? num / den : 0;
  }
  return { n, mean, sd, min: Math.min(...v.map((p) => p.value)), max: Math.max(...v.map((p) => p.value)), slope, latest: v[v.length - 1].value, first: v[0].value };
}

export function trendText(slope) {
  if (!ok(slope)) return "too few years for a trend";
  if (Math.abs(slope) < FLAT_TREND) return "roughly flat";
  return `${slope > 0 ? "rising" : "falling"} about ${(Math.abs(slope) * 100).toFixed(1)} points a year`;
}

export function marginsByYear(fy) {
  return fy.slice(-MAX_YEARS).map((r) => ({
    end: r.period_end, fiscalYear: r.fiscal_year ?? year(r.period_end), revenue: r.revenue,
    gross: ok(r.gross_profit) && r.revenue > 0 ? r.gross_profit / r.revenue : null,
    operating: ok(r.operating_income) && r.revenue > 0 ? r.operating_income / r.revenue : null,
    net: ok(r.net_income) && r.revenue > 0 ? r.net_income / r.revenue : null,
    capex: ok(r.capex) && r.revenue > 0 ? Math.abs(r.capex) / r.revenue : null,
  }));
}

// Gross margin through the 2021–2023 cost inflation: the fiscal year ending
// in 2021 against the lowest of the years ending in 2022 and 2023, with how
// much cost of sales grew. Operating margin when gross profit isn't reported.
export function pricingPower(fy) {
  const byYear = new Map(fy.map((r) => [year(r.period_end), r]));
  const rows = [2021, 2022, 2023].map((y) => byYear.get(y));
  const gross = rows.every((r) => r && ok(r.gross_profit) && r.revenue > 0);
  const opOk = rows.every((r) => r && ok(r.operating_income) && r.revenue > 0);
  if (!gross && !opOk) return { available: false, why: rows.some((r) => !r) ? "the company doesn't have figures for every year from 2021 to 2023" : "neither gross profit nor operating income is reported for 2021 to 2023" };
  const measure = gross ? "Gross margin" : "Operating margin";
  const m = rows.map((r) => (gross ? r.gross_profit : r.operating_income) / r.revenue);
  const low = Math.min(m[1], m[2]);
  const change = low - m[0];
  const costs = gross ? rows.map((r) => r.revenue - r.gross_profit) : rows.map((r) => r.revenue - r.operating_income);
  const costGrowth = costs[0] > 0 ? costs[2] / costs[0] - 1 : null;
  const share = m[0] !== 0 ? -change / Math.abs(m[0]) : 0;
  const held = m[2] - m[0] > PRICING.steady && change > -PRICING.steady ? "rose"
    : change >= -PRICING.steady && share <= PRICING.steadyShare ? "held"
    : change >= -PRICING.fell && share <= PRICING.fellShare ? "slipped" : "fell";
  return {
    available: true, measure, usedOperating: !gross, margins: { 2021: m[0], 2022: m[1], 2023: m[2] }, change, costGrowth, result: held,
    text: `${measure} was ${pct1(m[0])} in fiscal 2021, ${pct1(m[1])} in 2022 and ${pct1(m[2])} in 2023${ok(costGrowth) ? `, while ${gross ? "cost of sales" : "costs"} ${costGrowth >= 0 ? "rose" : "fell"} ${pct0(Math.abs(costGrowth))}` : ""}.`
      + (gross ? "" : " Gross profit isn't reported, so operating margin is used."),
  };
}

// ── Reinvestment ────────────────────────────────────────────────

export function reinvestment(fy, extras = {}) {
  const years = fy.slice(-MAX_YEARS).map((r) => {
    const rnd = extraAt(extras.rnd, r.period_end);
    return {
      fiscalYear: r.fiscal_year ?? year(r.period_end),
      capex: ok(r.capex) && r.revenue > 0 ? Math.abs(r.capex) / r.revenue : null,
      rnd: ok(rnd) && r.revenue > 0 ? rnd / r.revenue : null,
    };
  });
  const avg = (k) => {
    const v = years.slice(-5).map((y) => y[k]).filter(ok);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  return { years, capexAvg5: avg("capex"), rndAvg5: avg("rnd"), rndReported: years.some((y) => ok(y.rnd)) };
}

// ── Notes about the figures ─────────────────────────────────────

export function balanceSheetNotes(fy, extras = {}, ticker = "The company", { financial = false } = {}) {
  const notes = [];
  const last = fy[fy.length - 1];
  if (last && ok(last.total_equity) && last.total_equity < 0) {
    const profitable = fy.filter((r) => ok(r.net_income)).filter((r) => r.net_income > 0).length >= fy.filter((r) => ok(r.net_income)).length * 0.8;
    notes.push({
      id: "negative-equity",
      text: profitable
        ? `${ticker}'s shareholders' equity is negative (${money(last.total_equity)}) even though it has been profitable. That comes from returning more cash through buybacks and dividends than the profits it kept, often funded with debt. Return on equity means nothing here; return on invested capital still works because it counts the debt.`
        : `${ticker}'s shareholders' equity is negative (${money(last.total_equity)}), after losses and payouts larger than the capital it raised. Return on equity means nothing here.`,
    });
  }
  const leaseYears = fy.filter((r) => ok(extraAt(extras.leases, r.period_end)));
  if (!financial && leaseYears.length && leaseYears.length < fy.length) {
    notes.push({ id: "leases", text: `Operating lease liabilities are on the balance sheet only from fiscal ${leaseYears[0].fiscal_year ?? year(leaseYears[0].period_end)} (the lease accounting rule that took effect around 2019), so invested capital in earlier years leaves them out.` });
  }
  return notes;
}

// Money an exchange or clearing house holds for its members, at the latest
// year-end: { held, own } or null when there's none worth mentioning.
export function clearingMoney(fy, extras = {}) {
  const last = fy[fy.length - 1];
  if (!last || !ok(last.cash)) return null;
  const margin = extraAt(extras.marginDeposits, last.period_end);
  const total = extraAt(extras.cashWithRestricted, last.period_end);
  const held = ok(margin) ? margin : ok(total) ? total - last.cash : null;
  // Only when it dwarfs the company's own cash (exchanges hold tens of billions).
  return ok(held) && held > 5 * Math.max(last.cash, 1) && held > 1e9 ? { held, own: last.cash, fiscalYear: last.fiscal_year ?? year(last.period_end) } : null;
}

// ── Everything together ─────────────────────────────────────────

// fy: fiscal-year rows (oldest first, up to 11). extras: moatExtras(cf).
// rates: discountRates(...) result. Returns the stored numbers object;
// peer medians are added when read (withPeers), since they change nightly.
export function moatNumbers({ fy, extras = {}, rates, isFinancial = false, ticker = "", tenK = null, latestDebt = null }) {
  const sorted = [...fy].sort((a, b) => (a.period_end < b.period_end ? -1 : 1)).slice(-(MAX_YEARS + 1));
  const gross = isFinancial ? { rows: sorted, tag: null, fixes: [] } : consistentGross(sorted, extras);
  const rows = gross.rows;
  const hurdle = isFinancial ? rates?.costOfEquity : rates?.wacc;
  const debtCost = ok(rates?.debtCostPreTax) ? rates.debtCostPreTax : null;
  const years = returnsByYear(rows, extras, { financial: isFinancial, debtCost, latestDebt });
  const margins = marginsByYear(rows);
  const points = (k) => margins.map((m, i) => ({ x: i, value: m[k] }));
  return {
    version: MOAT_NUMBERS_VERSION, ticker, tenK, isFinancial,
    hurdle: ok(hurdle) ? { value: hurdle, label: isFinancial ? "cost of equity" : "cost of capital", reason: isFinancial ? rates.reasons?.costOfEquity : rates.reasons?.wacc, source: rates.source?.citation || null } : null,
    returns: {
      years,
      summary: ok(hurdle) ? returnsSummary(years, hurdle, { financial: isFinancial }) : null,
      summaryExGoodwill: ok(hurdle) ? returnsSummary(years, hurdle, { financial: isFinancial, exGoodwill: true }) : null,
    },
    clearing: clearingMoney(rows, extras),
    margins: { years: margins, gross: stats(points("gross")), operating: stats(points("operating")), net: stats(points("net")), grossTag: gross.tag, grossFixes: gross.fixes },
    leaseDebtCost: debtCost,
    pricing: pricingPower(rows),
    reinvestment: reinvestment(rows, extras),
    notes: balanceSheetNotes(rows, extras, ticker, { financial: isFinancial }),
    firstYear: margins[0]?.fiscalYear ?? null, lastYear: margins[margins.length - 1]?.fiscalYear ?? null,
  };
}

// No peer gross margin when the company itself doesn't report gross profit:
// there's nothing to compare it with.
export function withPeers(numbers, peer) {
  const ownGross = numbers?.margins?.gross?.n > 0;
  return { ...numbers, peers: { gross: ownGross ? peer?.gross || null : null, operating: peer?.operating || null, group: peer?.group || null } };
}

const medianOf = (v) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

// Margin medians over a peer group: companies other than this one with more
// than $1B of revenue (latest twelve months) and a margin on record. Lists
// the peers counted.
export function marginPeers(rows, selfTicker, metric) {
  const peers = rows
    .filter((r) => r.ticker !== selfTicker && ok(r.revenue_ttm) && r.revenue_ttm > PEER_MIN_REVENUE && ok(r[metric]))
    .map((r) => ({ ticker: r.ticker, name: displayName(r.name), value: r[metric] }))
    .sort((a, b) => a.ticker.localeCompare(b.ticker));
  return peers.length ? { median: medianOf(peers.map((p) => p.value)), n: peers.length, peers } : null;
}

// ── Headline facts ──────────────────────────────────────────────

// The two return figures differ a lot: at least 5 points and half again
// apart (averages over the same years). { with, without } or null.
export const GOODWILL_GAP = { points: 0.05, ratio: 1.5 };
export function goodwillGap(n) {
  const a = n?.returns?.summary;
  const b = n?.returns?.summaryExGoodwill;
  if (!a?.usable || !ok(a.avg)) return null;
  if (exMeaninglessMostYears(n)) return { with: a.avg, without: null, overCap: true, meaningless: true };
  if (!b?.usable || !ok(b.avg)) return null;
  const overCap = b.overCap >= Math.ceil(b.usable / 2);
  const hi = Math.max(a.avg, b.avg);
  const lo = Math.min(a.avg, b.avg);
  const differ = overCap || (hi - lo >= GOODWILL_GAP.points && (lo <= 0 || hi / lo >= GOODWILL_GAP.ratio));
  return differ ? { with: a.avg, without: b.avg, overCap, years: b.usable, overYears: b.overCap } : null;
}

// A yearly return for display: "over 100%" above the cap.
export const capPct = (v) => (!ok(v) ? "—" : v > RETURN_CAP ? "over 100%" : pct1(v));

// Without goodwill, a return over 100%, or one that can't be worked out
// because bought assets are larger than all the money invested, says
// nothing about the business: shown as this sentence and never graded.
export const NOT_MEANINGFUL = "Without goodwill, the return is over 100% or can't be worked out, so this number isn't meaningful.";
// The same sentence naming only the case the latest such year is in.
export function notMeaningful(years, key) {
  const last = (years || []).filter((y) => exMeaningless(y, key)).at(-1);
  if (!last) return NOT_MEANINGFUL;
  return ok(last[key]) ? "Without goodwill, the return is over 100%, so this number isn't meaningful." : "Without goodwill, bought assets are larger than all the money invested, so this number isn't meaningful.";
}
export const exMeaningless = (y, key) => !!y && ((ok(y[key]) && y[key] > RETURN_CAP) || (!ok(y[key]) && !!y.exUnreliable));
// Most years meaningless: the without-goodwill figure isn't shown as an average.
export function exMeaninglessMostYears(n) {
  const key = `${n.isFinancial ? "roe" : "roic"}ExGoodwill`;
  const base = n.isFinancial ? "roe" : "roic";
  const years = (n?.returns?.years || []).filter((y) => ok(y[base]));
  // Not said when the latest year's figure does mean something.
  return years.length > 0 && exMeaningless(years.at(-1), key) && years.filter((y) => exMeaningless(y, key)).length >= Math.ceil(years.length / 2);
}

// One plain line each, for the page.
export const GOODWILL_EXPLAINED = {
  with: "Including goodwill: counts what the company paid for the businesses it bought. It shows whether those purchases paid off.",
  without: "Without goodwill: leaves out the extra paid for bought businesses (goodwill and other acquired intangibles). It shows how good the business underneath is.",
};

// An average over years above 100% is a number no one can use: those years
// are counted, and the latest one is given.
function businessAlone(n, both) {
  const latest = n.returns.years.at(-1);
  const v = latest?.[n.isFinancial ? "roeExGoodwill" : "roicExGoodwill"];
  if (both.without > RETURN_CAP && ok(v) && v <= RETURN_CAP) return `On the business alone, it earned over 100% in ${both.overYears} of ${both.years} years, and ${pct0(v)} in fiscal ${latest.fiscalYear}`;
  return `On the business alone, it earned ${pct0(both.without)}`;
}

export function headlineFacts(n) {
  const out = [];
  const s = n.returns.summary;
  if (s && s.usable) {
    out.push(n.isFinancial
      ? `It earned more on shareholders' money than they expect (${pct1(s.hurdle)} a year) in ${s.beat} of ${s.usable} years`
      : `It earned more on its money than that money costs (${pct1(s.hurdle)} a year) in ${s.beat} of ${s.usable} years`);
    const both = goodwillGap(n);
    if (both) out.push(both.meaningless
      ? `Counting what it paid for companies it bought (goodwill), it earned ${pct0(both.with)} a year on average. ${notMeaningful(n.returns.years, `${n.isFinancial ? "roe" : "roic"}ExGoodwill`).slice(0, -1)}`
      : `Counting what it paid for companies it bought (goodwill), it earned ${pct0(both.with)} a year on average. ${businessAlone(n, both)}`);
  } else {
    const why = n.returns.years.find((y) => y.unreliable)?.unreliable;
    out.push(`Its return on ${n.isFinancial ? "shareholders' money" : "the money it uses"} couldn't be measured reliably${why ? `: ${why}` : ""}`);
  }
  const op = n.margins.operating?.n >= 3 ? { s: n.margins.operating, name: "Operating margin" } : n.margins.net?.n >= 3 ? { s: n.margins.net, name: "Net margin" } : null;
  if (op) {
    const yrs = op.s.n;
    const share = op.name === "Operating margin" ? "of each dollar of sales was left as profit after running costs" : "of each dollar of sales was left as final profit";
    // Spread out but climbing: the first year is near the lowest and the
    // latest near the highest.
    const series = (n.margins.years || []).map((y) => y[op.name === "Operating margin" ? "operating" : "net"]).filter(ok);
    const climbed = series.length >= 3 && series[0] - op.s.min <= 0.02 && op.s.max - series.at(-1) <= 0.02 && series.at(-1) > series[0];
    out.push(op.s.max - op.s.min <= STEADY_SPREAD
      ? `Steady profits: ${pct0(op.s.min)} to ${pct0(op.s.max)} ${share}, every year for ${yrs} years`
      : climbed
      ? `Profits grew: ${pct0(series[0])} ${share} ${yrs} years ago, and ${pct0(series.at(-1))} in the latest year`
      : `Profits moved around: ${pct0(op.s.min)} to ${pct0(op.s.max)} ${share} over ${yrs} years`);
  } else out.push("Margins couldn't be calculated from the reported figures");
  const p = n.pricing;
  const m = p.measure ? p.measure.toLowerCase() : "";
  if (!p.available) out.push(`Whether it could raise prices when costs jumped in 2021 to 2023 can't be checked: ${p.why}`);
  // Only what the figures show: a margin that moved or didn't says nothing on
  // its own about who set prices, or why.
  else out.push(`${p.measure} was ${pct1(p.margins[2021])} in fiscal 2021, ${pct1(p.margins[2022])} in 2022 and ${pct1(p.margins[2023])} in 2023, years when costs jumped`);
  return out;
}
