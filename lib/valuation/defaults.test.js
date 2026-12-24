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

test("every DCF starts from the company's own recent growth: last 12 months from quarterly filings, else the latest fiscal year", async () => {
  const { recentGrowth } = await import("./compute.js");
  // Eight quarters, three months apart, the last ending where the TTM figures end.
  const ends = ["2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"];
  const quarters = ends.map((period_end, i) => ({ period_end, revenue: i < 4 ? 100 : 96 }));
  const g = recentGrowth(quarters, { period_end: "2026-09-30" });
  close(g.rate, -0.04);
  assert.equal(g.to, "2026-09-30");
  assert.equal(g.priorTo, "2025-09-30");
  assert.equal(recentGrowth(quarters.slice(1), { period_end: "2026-09-30" }), null, "needs eight quarters");
  assert.equal(recentGrowth(quarters, { period_end: "2026-12-31" }), null, "must end with the TTM figures");
  assert.equal(recentGrowth([...quarters.slice(0, 3), ...quarters.slice(4), { period_end: "2026-12-31", revenue: 96 }], {}), null, "a missing quarter");
  // No stored fourth quarters (Costco): each is the fiscal year less its three quarters.
  const noQ4 = quarters.filter((r) => r.period_end !== "2025-12-31");
  const years = [{ period_end: "2025-12-31", revenue: 3 * 100 + 96 }];
  assert.equal(recentGrowth(noQ4, { period_end: "2026-09-30" }), null);
  const derived = recentGrowth(noQ4, { period_end: "2026-09-30" }, years);
  close(derived.rate, -0.04);

  // A company that grew 16% a year but is now shrinking starts from the decline.
  const c = company({ cagr: 0.16, industryMedian: 0.06, over: { recentGrowth: g } });
  const tg = 0.025;
  const path = revenueGrowthPath(c, tg);
  assert.equal(path.years, 10);
  close(path.growth[0], -0.04);
  // The 6% median is above its own rate, so it stays at −4% through year 5.
  close(path.growth[4], -0.04);
  close(path.growth[2], -0.04);
  close(path.growth[7], -0.04 + ((tg + 0.04) * 3) / 5);
  close(path.growth[9], tg);
  close(path.start.rate, -0.04);
  assert.deepEqual(path.start, { rate: path.start.rate, source: "sales over the 12 months to 2026-09-30 against the 12 months to 2025-09-30 (quarterly filings)" });
  assert.match(path.reason, /^Year 1 starts at −4\.0%, the company's own recent growth: sales over the 12 months to 2026-09-30 against the 12 months to 2025-09-30 \(quarterly filings\)\. Growth then stays at −4\.0% through year 5: the Beverages median \(26 companies, latest fiscal year\) is 6\.0%, higher than the company's own rate, and the median is only used to pull growth down, never to raise it above the company's own, then to the 2\.5% terminal growth by year 10\. The projection runs 10 years because sales grew 16\.0% a year over the last five years, faster than 8%\.$/);
  const d = historyDefaults(c);
  assert.deepEqual(d.growthStart, path.start);

  // Without quarters: the latest fiscal year against the one before (10-K).
  const fy = revenueGrowthPath(company({ cagr: 0.07, industryMedian: 0.04 }), tg);
  assert.equal(fy.years, 5);
  close(fy.growth[0], 0.07);
  close(fy.growth[4], 0.04);
  assert.match(fy.start.source, /^sales in fiscal 2025 against the year before \(10-K\)$/);
  assert.match(fy.reason, /After year 5, the 2\.5% terminal growth applies\.$/);
  assert.equal(LONG_PROJECTION_GROWTH, 0.08);

  // The median only pulls growth down: above the company's own rate, growth stays at its own.
  const slow = revenueGrowthPath(company({ cagr: 0.03, industryMedian: 0.15 }), tg);
  for (const g of slow.growth) close(g, 0.03);
  assert.match(slow.reason, /Growth then stays at 3\.0% through year 5: the Beverages median \(26 companies, latest fiscal year\) is 15\.0%, higher than the company's own rate, and the median is only used to pull growth down, never to raise it above the company's own\. After year 5/);
  const slowTen = revenueGrowthPath(company({ cagr: 0.12, industryMedian: 0.2, over: { recentGrowth: { rate: 0.09, to: "2026-09-30", priorTo: "2025-09-30" } } }), tg);
  assert.equal(slowTen.years, 10);
  for (const g of slowTen.growth.slice(0, 5)) close(g, 0.09);
  close(slowTen.growth[9], tg);

  // The start is kept between −10% and 30%.
  const fast = revenueGrowthPath(company({ cagr: 0.45 }), tg);
  close(fast.growth[0], 0.3);
  assert.match(fast.reason, /starts at 30\.0% \(45\.0% before the limit of −10\.0% to 30\.0%\)/);
  // The DCF shows the starting point and its source.
  const r = runDcf(c, { ...d, source: "history" });
  const row = r.inputs.find((x) => x.label === "Starting growth (year 1)");
  assert.equal(row.value, "−4.0%");
  assert.match(row.note, /^From sales over the 12 months to 2026-09-30/);
});

test("cycle companies (oil, gas, chemicals, mining, or flagged cyclical) use the trend and average margin over a full cycle", async () => {
  const { cycleAverages, isCycleCompany } = await import("./compute.js");
  // Ten years: a low year (2020) and a high latest year around a 4% trend.
  const rev = [100, 104, 108, 112, 70, 121, 126, 131, 136, 190];
  const fy = rev.map((r, i) => ({ fiscal_year: 2016 + i, period_end: `${2016 + i}-12-31`, revenue: r * 1e9, operating_income: r * 1e9 * (i === 9 ? 0.3 : 0.1), d_and_a: r * 1e9 * 0.05, net_income: r * 1e8 }));
  // A market value in line with $190B of sales, so the 5-times-the-price rule stays out of it.
  const c = company({ over: { sector: "Energy", industry: "Integrated Oil & Gas", fy, ttm: { period_end: "2025-12-31", income_tax: 4e7, operating_income: 190e9 * 0.3, d_and_a: 190e9 * 0.05, capex: 6e7 }, m: { ...company().m, market_cap: 2e12, operating_income_ttm: 190e9 * 0.3, operating_margin: 0.3, revenue_ttm: 190e9, ebitda_ttm: 190e9 * 0.35, revenue_growth: 0.4 } } });
  assert.ok(isCycleCompany(c));
  const cyc = cycleAverages(c);
  assert.equal(cyc.years, 10);
  assert.ok(cyc.growth > 0.02 && cyc.growth < 0.08, `trend growth ${cyc.growth}`);
  assert.ok(cyc.trendRevenue < 190e9 * 0.9, "starts below the peak year");
  close(cyc.ebitdaMargin, (9 * 0.15 + 0.35) / 10);
  const d = historyDefaults(c);
  assert.equal(d.assumptions.revenueGrowth.length, 5);
  for (const g of d.assumptions.revenueGrowth) close(g, cyc.growth);
  close(d.assumptions.ebitdaMargin, cyc.ebitdaMargin);
  assert.match(d.reasons.revenueGrowth, /the trend in sales over fiscal 2016–2025 \(10 years, a full cycle\)/);
  assert.match(d.reasons.revenueGrowth, /a low year \(such as 2020\) as the starting point, or a high latest year/);
  assert.match(d.reasons.ebitdaMargin, /^The average EBITDA margin .* over fiscal 2016–2025 \(10 years, a full cycle\), not the 35\.0% of the last twelve months/);
  const r = runDcf(c, { ...d, source: "history" });
  const start = r.inputs.find((x) => x.label.startsWith("Starting sales"));
  assert.equal(start.label, "Starting sales (trend through fiscal 2016–2025)");
  close(r.extra.assumptions.baseRevenue, cyc.trendRevenue, 1);
  // Fewer than 7 years: the ordinary rule, still 5 years.
  const short = company({ cagr: 0.13, over: { sector: "Materials", industry: "Chemicals" } });
  assert.equal(cycleAverages(short), null);
  assert.equal(revenueGrowthPath(short).years, 5);
  // Flagged cyclical by its own history (traits.js) also counts.
  const cyclicalTraits = { historyYears: 10, netMarginAvg10: 0.08, opMarginStd10: 0.2, worstRevenueChange10: -0.4, revenueDeclineYears10: 3 };
  assert.ok(isCycleCompany(company({ over: { traits: cyclicalTraits } })));
  assert.equal(revenueGrowthPath(company({ cagr: 0.13 })).years, 10);
});

test("a DCF with over 75% of its value after the forecast years says so and shows the base 1 point either side", async () => {
  const { farFuture, farFutureSentence } = await import("./compute.js");
  const a = validateAssumptions({ baseRevenue: 1000, revenueGrowth: Array(5).fill(0.03), ebitdaMargin: 0.3, taxRate: 0.2, daPct: 0.03, capexPct: 0.03, nwcPct: 0.01, wacc: 0.06, terminalGrowth: 0.025, netDebt: 0, sharesOutstanding: 10 });
  const k = computeDCF(a);
  const f = farFuture(a, k);
  assert.ok(f.terminalShare > 0.75);
  close(f.rateSensitivity.higher, computeDCF({ ...a, wacc: 0.07 }).impliedSharePrice);
  close(f.rateSensitivity.lower, computeDCF({ ...a, wacc: 0.05 }).impliedSharePrice);
  const line = farFutureSentence(f);
  assert.match(line, /^Most of this value \(\d+%\) comes from years far in the future, so small changes in the discount rate move it a lot\. With the discount rate 1 point lower the base would be \$[\d,.]+ at 5\.0%; 1 point higher, \$[\d,.]+ at 7\.0%\.$/);
  // Negative forecast years: "All of this value", never a share over 100%.
  assert.match(farFutureSentence({ terminalShare: 2.24, rateSensitivity: { ...f.rateSensitivity } }), /^All of this value comes from years far in the future \(the forecast years' cash flow is negative in total\)/);
  // A short-lived value (high rate): no line.
  const b = { ...a, wacc: 0.3 };
  assert.equal(farFuture(b, computeDCF(b)).rateSensitivity, null);
  assert.equal(farFutureSentence(farFuture(b, computeDCF(b))), null);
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
  assert.ok(r.inputs.some((i) => i.label === "Sales growth, years 1–10" && /projection runs 10 years/.test(i.note)));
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
