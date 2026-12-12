// Default assumptions: Damodaran discount rates, 10-year projections for fast
// growers, terminal growth kept 2 points under the discount rate, and the
// recent-weighted payout for the total payout model.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultsFor, historyDefaults, ddmDefaults, totalPayoutDefaults, jpbDefaults, defaultTerminalGrowth,
  revenueGrowthPath, parseDdmReply, parseTotalPayoutReply, LONG_PROJECTION_GROWTH,
} from "./assumptions.js";
import { computeDCF, validateAssumptions, computeSensitivity } from "../dcf.js";
import { buildDCFWorkbook } from "../excelExport.js";
import { cashReturns, payoutWeighting } from "./traits.js";
import { totalPayoutFacts, runTotalPayout, runDcf } from "./compute.js";
import { discountRates, DAMODARAN } from "./discountRates.js";
import XLSXStyle from "xlsx-js-style";

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} ≠ ${b}`);

// Revenue grows by `cagr` a year over six fiscal years (five years of growth).
function company({ cagr = 0.05, industryMedian = 0.06, discount = undefined, over = {} } = {}) {
  const fy = Array.from({ length: 6 }, (_, i) => ({ fiscal_year: 2020 + i, period_end: `${2020 + i}-12-31`, revenue: 1e9 * Math.pow(1 + cagr, i), net_income: 1e8 }));
  const c = {
    cik: 1, ticker: "TEST", name: "Test Co", sector: "Consumer Staples", industry: "Beverages", is_financial: false,
    price: 50,
    m: { revenue_ttm: fy[5].revenue, ebitda_ttm: 2.5e8, operating_income_ttm: 2e8, net_income_ttm: 1.5e8, total_debt: 3e8, cash: 1e8, cash_and_investments: 1e8, market_cap: 5e9, shares_outstanding: 1e8, revenue_growth: cagr },
    ttm: { income_tax: 4e7, d_and_a: 5e7, capex: 6e7 },
    fy,
    stats: [{ level: "industry", group_name: "Beverages", metric: "revenue_growth", median: industryMedian, n: 26 }],
    traits: {},
    ...over,
  };
  c.discount = discount === undefined ? discountRates(c, DAMODARAN, {}) : discount;
  return c;
}

test("DCF, DDM, total payout and justified P/B take their discount rate from Damodaran's data, cited and explained", () => {
  const c = company();
  const d = c.discount;
  const dcf = defaultsFor("dcf", c);
  assert.equal(dcf.assumptions.wacc, d.wacc);
  assert.equal(dcf.reasons.wacc, d.reasons.wacc);
  assert.match(dcf.reasons.wacc, /^\d+\.\d%, based on the Beverage \(Soft\) industry average cost of capital \(Damodaran, January 2026\)/);
  assert.deepEqual(dcf.citations.wacc, { id: "DM", title: "Aswath Damodaran, Cost of Equity and Capital (US), January 2026", url: DAMODARAN.source.page });
  for (const kind of ["ddm", "total-payout", "justified-pb"]) {
    const p = defaultsFor(kind, c);
    assert.equal(p.assumptions.costOfEquity, d.costOfEquity, kind);
    assert.match(p.reasons.costOfEquity, /industry average cost of equity \(Damodaran, January 2026\)/, kind);
    assert.equal(p.citations.costOfEquity.id, "DM", kind);
  }
  // Without Damodaran data (an older saved company object) the fixed defaults still apply.
  const old = company({ discount: null });
  assert.equal(historyDefaults(old).assumptions.wacc, 0.09);
  assert.equal(ddmDefaults(old).assumptions.costOfEquity, 0.085);
  assert.equal(jpbDefaults(old).assumptions.costOfEquity, 0.1);
});

test("terminal growth is 2.5% by default, never above the discount rate minus 2 points", () => {
  assert.equal(defaultTerminalGrowth(0.09), 0.025);
  close(defaultTerminalGrowth(0.04), 0.02);
  const low = { wacc: 0.042, costOfEquity: 0.043, reasons: { wacc: "w", costOfEquity: "e" }, source: DAMODARAN.source };
  const c = company({ discount: low });
  close(historyDefaults(c).assumptions.terminalGrowth, 0.022);
  assert.match(historyDefaults(c).reasons.terminalGrowth, /kept 2 points below the discount rate/);
  close(ddmDefaults(c).assumptions.longTermGrowth, 0.023);
  close(totalPayoutDefaults(c).assumptions.longTermGrowth, 0.023);
  close(jpbDefaults(c).assumptions.growth, 0.023);
  // Claude's rates can't break the gap either: its lowest accepted rate (5%) minus
  // 2 points is above the highest default growth (2.5%), and growth it proposes
  // closer than 2 points to the rate is rejected.
  assert.equal(defaultTerminalGrowth(0.05), 0.025);
  const p = parseDdmReply(JSON.stringify({ costOfEquity: 0.05, longTermGrowth: 0.035, reasons: {} }), ddmDefaults(company()));
  assert.equal(p.assumptions.costOfEquity, 0.05);
  assert.equal(p.assumptions.longTermGrowth, 0.025);
  const q = parseTotalPayoutReply(JSON.stringify({ costOfEquity: 0.06, longTermGrowth: 0.04, reasons: {} }), totalPayoutDefaults(company()));
  assert.equal(q.assumptions.longTermGrowth, 0.025);
});

test("revenue growth of 8% a year or less keeps a 5-year projection easing to 3%", () => {
  const c = company({ cagr: 0.07 });
  const path = revenueGrowthPath(c);
  assert.equal(path.years, 5);
  close(path.growth[0], 0.07);
  close(path.growth[4], 0.03);
  assert.equal(historyDefaults(c).assumptions.revenueGrowth.length, 5);
  assert.equal(LONG_PROJECTION_GROWTH, 0.08);
});

test("faster growth gets 10 years: from the company's rate to its industry median by year 5, then to terminal growth by year 10", () => {
  const c = company({ cagr: 0.16, industryMedian: 0.06 });
  const tg = 0.025;
  const { growth, years, reason } = revenueGrowthPath(c, tg);
  assert.equal(years, 10);
  close(growth[0], 0.16);
  close(growth[4], 0.06);
  close(growth[9], tg);
  for (let i = 1; i < 10; i++) assert.ok(growth[i] <= growth[i - 1] + 1e-12, "never rises");
  assert.match(reason, /^Revenue grew 16\.0% a year over the last five years, faster than 8%, so the projection runs 10 years: growth eases from that rate to the Beverages median \(6\.0%, 26 companies, latest year\) by year 5, then to the 2\.5% terminal growth by year 10\.$/);
  // A median below terminal growth stops at terminal growth; one above the company's rate holds the rate.
  const below = revenueGrowthPath(company({ cagr: 0.12, industryMedian: -0.01 }), tg);
  close(below.growth[4], tg);
  assert.match(below.reason, /because the Beverages median \(−1\.0%.*is below terminal growth, and stays there to year 10\.$/);
  const above = revenueGrowthPath(company({ cagr: 0.1, industryMedian: 0.2 }), tg);
  close(above.growth[4], 0.1);
  assert.match(above.reason, /growth holds at that rate through year 5, because the Beverages median \(20\.0%.*is higher/);
  // Very fast growth starts from the 30% cap.
  const fast = revenueGrowthPath(company({ cagr: 0.45 }), tg);
  close(fast.growth[0], 0.3);
  assert.match(fast.reason, /\(capped at 30\.0%\)/);
});

test("cyclical companies keep 5 years even after fast growth, since it may be a rebound from a low point", () => {
  // Deep revenue drop and swinging margins: flagged cyclical (lib/valuation/traits.js flags).
  const cyclicalTraits = { historyYears: 10, netMarginAvg10: 0.08, opMarginStd10: 0.2, worstRevenueChange10: -0.4, revenueDeclineYears10: 3 };
  const c = company({ cagr: 0.13, over: { traits: cyclicalTraits } });
  const path = revenueGrowthPath(c);
  assert.equal(path.years, 5);
  close(path.growth[0], 0.13);
  close(path.growth[4], 0.03);
  assert.match(path.reason, /stays at 5 years rather than 10: this company's results swing with the economic cycle/);
  // The same growth without the flag gets 10 years.
  assert.equal(revenueGrowthPath(company({ cagr: 0.13 })).years, 10);
});

test("the DCF engine projects 10 years when given 10 growth rates; 5 rates (Modeling) work as before", () => {
  const a = { baseRevenue: 1000, ebitdaMargin: 0.3, taxRate: 0.2, daPct: 0.03, capexPct: 0.03, nwcPct: 0.01, wacc: 0.09, terminalGrowth: 0.025, netDebt: 0, sharesOutstanding: 10 };
  const ten = computeDCF({ ...a, revenueGrowth: Array(10).fill(0.05) });
  assert.equal(ten.years.length, 10);
  close(ten.years[9].revenue, 1000 * Math.pow(1.05, 10));
  close(ten.terminalValue, (ten.years[9].ufcf * 1.025) / (0.09 - 0.025));
  close(ten.pvTerminalValue, ten.terminalValue / Math.pow(1.09, 10));
  const five = computeDCF({ ...a, revenueGrowth: Array(5).fill(0.05) });
  assert.equal(five.years.length, 5);
  close(five.terminalValue, (five.years[4].ufcf * 1.025) / (0.09 - 0.025));
  // Any other length falls back to 5 years.
  assert.equal(validateAssumptions({ revenueGrowth: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1] }).revenueGrowth.length, 5);
  // The sensitivity grid uses the same projection.
  const sens = computeSensitivity({ ...a, revenueGrowth: Array(10).fill(0.05) });
  close(sens.grid[2][2].price, ten.impliedSharePrice);
});

test("the Excel DCF sheet has one column per projection year and discounts the terminal value from the last year", () => {
  const a = validateAssumptions({ baseRevenue: 1000, revenueGrowth: Array.from({ length: 10 }, (_, i) => 0.1 - i * 0.008), ebitdaMargin: 0.3, taxRate: 0.2, daPct: 0.03, capexPct: 0.03, nwcPct: 0.01, wacc: 0.09, terminalGrowth: 0.025, netDebt: 0, sharesOutstanding: 10 });
  const { wb, refs } = buildDCFWorkbook(a, computeSensitivity(a));
  const ws = wb.Sheets["DCF Model"];
  const cell = (r, c) => ws[XLSXStyle.utils.encode_cell({ r, c })];
  const K = XLSXStyle.utils.encode_col(10); // year 10 is column 10
  assert.equal(cell(refs.rows.growth, 10).v, a.revenueGrowth[9]);
  assert.match(cell(refs.rows.sumPV, 1).f, new RegExp(`SUM\\(B\\d+:${K}\\d+\\)`));
  assert.match(cell(refs.rows.terminalValue, 1).f, new RegExp(`^${K}${refs.rows.ufcf + 1}\\*`));
  assert.match(cell(refs.rows.pvTerminalValue, 1).f, new RegExp(`\\*${K}${refs.rows.discountFactor + 1}$`));
});

test("a fast-growing company's DCF result shows the 10-year projection and why", () => {
  const c = company({ cagr: 0.15 });
  const r = runDcf(c, defaultsFor("dcf", c));
  assert.equal(r.extra.assumptions.revenueGrowth.length, 10);
  assert.deepEqual(r.inputs.find((i) => i.label === "Projection length"), { label: "Projection length", value: "10 years" });
  assert.ok(r.inputs.some((i) => i.label === "Revenue growth, years 1–10" && /projection runs 10 years/.test(i.note)));
});

// ── Total payout: recent-weighted when buybacks changed a lot ──

const year = (fiscal_year, dividends_paid, share_repurchases, extra = {}) => ({ fiscal_year, dividends_paid, share_repurchases, stock_issued: 0, net_income: 50e9, revenue: 1e11, ...extra });

test("when buybacks tripled (as at JPM), the latest year counts for half, the one before for a third, the oldest for a sixth", () => {
  // JPM fiscal 2023–2025: dividends 13.5 / 14.8 / 16.6, buybacks 9.8 / 18.8 / 31.6 ($B).
  const fy = [year(2023, 13.5e9, 9.8e9), year(2024, 14.8e9, 18.8e9), year(2025, 16.6e9, 31.6e9)];
  const t = cashReturns(fy);
  const totals = [23.3e9, 33.6e9, 48.2e9];
  close(t.totalPayoutAvg3, (totals[0] + totals[1] + totals[2]) / 3, 1);
  close(t.totalPayoutBase3, (totals[0] + 2 * totals[1] + 3 * totals[2]) / 6, 1);
  assert.equal(t.totalPayoutWeighting.direction, "up");
  assert.deepEqual(t.totalPayoutWeighting.years, [2023, 2024, 2025]);
  const c = { ...company(), traits: t, m: { ...company().m, market_cap: 1e12, shares_outstanding: 2.8e9 }, price: 1e12 / 2.8e9, fy };
  const facts = totalPayoutFacts(c);
  assert.equal(facts.weighted, true);
  close(facts.totalPayoutBase, t.totalPayoutBase3);
  assert.equal(facts.weightingNote,
    "Buybacks went up from $9.80B in fiscal 2023 to $31.60B in fiscal 2025, so a plain average would lean on an older level. " +
    "The latest year counts for half, the year before for a third and the oldest for a sixth. The plain 3-year average is $35.03B.");
  const r = runTotalPayout(c, defaultsFor("total-payout", c));
  const row = r.inputs.find((i) => /weighted toward the latest/.test(i.label));
  assert.ok(row && row.note === facts.weightingNote);
});

test("steady buybacks, or buybacks too small to matter, keep the plain 3-year average", () => {
  // AAPL-like: large but steady buybacks.
  const steady = cashReturns([year(2024, 15.2e9, 94.9e9), year(2025, 15.4e9, 90.7e9), year(2026, 15.7e9, 86.4e9)]);
  assert.equal(steady.totalPayoutWeighting, null);
  assert.equal(steady.totalPayoutBase3, steady.totalPayoutAvg3);
  // KO-like: buybacks fell by two thirds but were only about 16% of cash returned.
  const small = cashReturns([year(2023, 8.0e9, 2.3e9, { stock_issued: 0.5e9 }), year(2024, 8.4e9, 1.8e9, { stock_issued: 0.7e9 }), year(2025, 8.8e9, 0.7e9, { stock_issued: 0.3e9 })]);
  assert.equal(small.totalPayoutWeighting, null);
  // A large fall in large buybacks is weighted too.
  const down = payoutWeighting([year(2023, 1e9, 10e9), year(2024, 1e9, 6e9), year(2025, 1e9, 4e9)], { div3: 3e9, buy3: 20e9 });
  assert.equal(down.direction, "down");
  close(down.value, (11e9 + 2 * 7e9 + 3 * 5e9) / 6, 1);
  // Older stored traits without the weighting still work: the plain average is used.
  const c = { ...company(), traits: { totalPayoutAvg3: 5e9 }, m: { ...company().m, market_cap: 1e10, shares_outstanding: 1e8 }, price: 100 };
  assert.equal(totalPayoutFacts(c).totalPayoutBase, 5e9);
  assert.equal(totalPayoutFacts(c).weighted, false);
});
