// The DCF defaults: working capital from the company's own history, capex
// from its last three years easing to D&A, terminal reinvestment from
// return on capital, and the growth the price implies when the base is far
// below it.

import test from "node:test";
import assert from "node:assert/strict";
import { computeDCF, validateAssumptions, capexPctForYear } from "../dcf.js";
import { workingCapitalRate, capexRate, terminalRoicFor, historyDefaults, DEFAULT_NWC_PCT, TERMINAL_ROIC_CAP } from "./assumptions.js";
import { runDcf, priceGap, priceGapSentence, solveImpliedGrowth, dcfBase, fcfMargin, REVERSE_YEARS } from "./compute.js";
import { hasForbiddenWords } from "./wording.js";

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const wc = (rows) => ({ traits: { workingCapital: rows.map(([y, revenue, nwc]) => ({ end: `${y}-08-31`, revenue, nwc })) } });

test("working capital: change in non-cash working capital over the change in sales, 3 to 5 years", () => {
  // Costco-like: members pay first, so working capital falls as sales grow.
  const r = workingCapitalRate(wc([[2020, 166, -2], [2021, 196, -3], [2022, 227, -4.5], [2023, 242, -5], [2024, 254, -6], [2025, 275, -7], [2026, 303, -8.5]]));
  // Last 5 years: 2021 → 2026. (−8.5 − −3) ÷ (303 − 196).
  close(r.rate, -5.5 / 107);
  assert.equal(r.years, 5);
  assert.match(r.reason, /2021–2026/);
  assert.match(r.reason, /frees up cash/);
  // Kept between −10% and +20%.
  assert.equal(workingCapitalRate(wc([[2022, 100, 0], [2023, 110, 5], [2024, 120, 10], [2025, 130, 30]])).rate, 0.2);
  assert.equal(workingCapitalRate(wc([[2022, 100, 0], [2023, 110, -5], [2024, 120, -10], [2025, 130, -30]])).rate, -0.1);
});

test("working capital: 10% when there are fewer than 4 year ends or sales barely moved", () => {
  assert.equal(workingCapitalRate(wc([[2024, 100, 5], [2025, 110, 6], [2026, 120, 7]])).rate, DEFAULT_NWC_PCT);
  assert.equal(workingCapitalRate({}).rate, DEFAULT_NWC_PCT);
  const flat = workingCapitalRate(wc([[2022, 100, 5], [2023, 101, 9], [2024, 99, 2], [2025, 102, 8]]));
  assert.equal(flat.rate, DEFAULT_NWC_PCT);
  assert.match(flat.reason, /changed too little/);
});

test("capex: the average share of sales over the last three years up to the latest filing", () => {
  const fy = [[2022, 100, 1], [2023, 100, 2], [2024, 100, 3], [2025, 200, 8]].map(([y, revenue, capex]) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue, capex }));
  // Twelve months ending at the last fiscal year end: the last three fiscal years.
  const r = capexRate({ fy, ttm: { period_end: "2025-12-31", revenue: 200, capex: 8 } });
  close(r.rate, (0.02 + 0.03 + 0.04) / 3);
  assert.equal(r.years, 3);
  // Twelve months ending later (Alphabet 2026: spending jumped): they count as the latest year.
  const later = capexRate({ fy, ttm: { period_end: "2026-09-30", revenue: 250, capex: 25 } });
  close(later.rate, (0.03 + 0.04 + 0.1) / 3);
  assert.deepEqual(later.parts.map((p) => p.label), ["fiscal 2024", "fiscal 2025", "the 12 months to 2026-09-30"]);
  // No fiscal-year capex: the last twelve months.
  close(capexRate({ fy: [], m: { revenue_ttm: 100 }, ttm: { capex: 5 } }).rate, 0.05);
});

test("terminal return on capital: ROIC capped at 25%, else the discount rate", () => {
  assert.equal(terminalRoicFor({ m: { roic: 1.36 } }, 0.073, 0.025).rate, TERMINAL_ROIC_CAP);
  assert.equal(terminalRoicFor({ m: { roic: 0.12 } }, 0.073, 0.025).rate, 0.12);
  assert.equal(terminalRoicFor({ m: { roic: 0.02 } }, 0.073, 0.025).rate, 0.073);
  assert.equal(terminalRoicFor({ m: {} }, 0.08, 0.025).rate, 0.08);
});

test("engine: capex holds for years 1–5 and eases toward D&A by year 10, never below what growth needs; the terminal reinvests growth ÷ ROIC", () => {
  const a = validateAssumptions({
    baseRevenue: 1000, revenueGrowth: Array(10).fill(0.05), ebitdaMargin: 0.2, taxRate: 0.25, daPct: 0.02, capexPct: 0.06,
    nwcPct: 0.1, nwcBasis: "growth", wacc: 0.08, terminalGrowth: 0.025, netDebt: 0, sharesOutstanding: 10,
    capexFade: true, terminalRoic: 0.2,
  });
  const r = computeDCF(a);
  assert.deepEqual(r.years.map((y) => Math.round(y.capexPct * 1e4) / 1e4), [0.06, 0.06, 0.06, 0.06, 0.06, 0.052, 0.0490, 0.0490, 0.0490, 0.0490]);
  // Still growing 5% in year 10: D&A 2% + 5% ÷ 20% × 13.5% after-tax profit,
  // less working capital (10% × 5% ÷ 1.05).
  close(r.years[9].capexPct, 0.02 + 0.25 * 0.135 - 0.1 * 0.05 / 1.05, 1e-9);
  // Without growth there is nothing to pay for beyond D&A.
  close(capexPctForYear({ ...a, revenueGrowth: Array(10).fill(0) }, 10), 0.02);
  // Terminal cash flow: after-tax operating profit, grown, less 2.5% ÷ 20% of it.
  close(r.terminalFcf, r.years[9].nopat * 1.025 * (1 - 0.025 / 0.2));
  close(r.terminalValue, r.terminalFcf / (0.08 - 0.025));
  // Five-year projections don't ease; Modeling (neither switch) is unchanged.
  assert.equal(capexPctForYear({ ...a, revenueGrowth: Array(5).fill(0.05) }, 5), 0.06);
  const plain = computeDCF({ ...a, capexFade: false, terminalRoic: null });
  close(plain.terminalValue, plain.years[9].ufcf * 1.025 / (0.08 - 0.025));
});

// A company whose DCF base is far below its price.
function company(over = {}) {
  const FY = [2021, 2022, 2023, 2024, 2025].map((y, i) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 8e8 * 1.05 ** i, capex: 3e7 * 1.05 ** i }));
  return {
    cik: 1, ticker: "TEST", name: "Test Co", sector: "Technology", industry: "Software", is_financial: false, price: 120,
    m: { revenue_ttm: 1e9, ebitda_ttm: 2e8, operating_income_ttm: 1.6e8, net_income_ttm: 1.2e8, cash: 1e8, total_debt: 2e8, market_cap: 1.2e10, revenue_growth: 0.05, roic: 0.18 },
    ttm: { income_tax: 3e7, d_and_a: 4e7, capex: 4e7, interest_expense: 1e7 },
    fy: FY, stats: [], traits: {},
    ...over,
  };
}

test("a DCF base under half the price shows the growth the price implies, from the same assumptions", () => {
  const c = company();
  const plan = historyDefaults(c);
  const r = runDcf(c, plan);
  assert.ok(r.base < 0.5 * c.price, `base ${r.base}`);
  const g = r.extra.priceGap;
  assert.ok(g);
  assert.equal(g.years, REVERSE_YEARS);
  // The implied growth reproduces the price with the DCF's own assumptions.
  const a = validateAssumptions({ ...plan.assumptions, ...dcfBase(c) });
  close(computeDCF({ ...a, revenueGrowth: Array(10).fill(g.impliedGrowth) }).impliedSharePrice, c.price, 1e-4);
  const line = priceGapSentence(g);
  assert.match(line, /^This DCF base is \d+% of the closing price\. The current price assumes about [\d.]+% yearly sales growth for 10 years/);
  assert.equal(hasForbiddenWords(line), false);
  // Close to the price: no line.
  assert.equal(priceGap(c, a, 0.6 * c.price), null);
  assert.ok(fcfMargin(a) > 0);
  assert.equal(solveImpliedGrowth(a, c.price).bound, null);
});
