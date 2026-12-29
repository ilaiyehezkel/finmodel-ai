import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeSpread, gradePercentile, gradeLeverage, netDebtToEbitda, shareChange5y, keyStats, businessTiles, scoreGrade, RULES } from "./grades.js";

test("return vs cost of capital: Strong 5+ points above, Average 0 to 5, Weak below", () => {
  assert.equal(gradeSpread(0.15, 0.08), "strong");
  assert.equal(gradeSpread(0.13, 0.08), "strong"); // exactly 5 points
  assert.equal(gradeSpread(0.10, 0.08), "average");
  assert.equal(gradeSpread(0.08, 0.08), "average"); // exactly at the hurdle
  assert.equal(gradeSpread(0.07, 0.08), "weak");
  assert.equal(gradeSpread(null, 0.08), null);
});

test("peer percentiles: Strong above p75, Average p25 to p75, Weak below p25", () => {
  const b = { p25: 0.1, median: 0.15, p75: 0.2 };
  assert.equal(gradePercentile(0.21, b), "strong");
  assert.equal(gradePercentile(0.2, b), "average");
  assert.equal(gradePercentile(0.1, b), "average");
  assert.equal(gradePercentile(0.09, b), "weak");
  assert.equal(gradePercentile(0.3, null), null);
});

test("net debt / EBITDA: Strong under 1, Average 1 to 3, Weak over 3, never for banks", () => {
  assert.equal(gradeLeverage(0.5), "strong");
  assert.equal(gradeLeverage(1), "average");
  assert.equal(gradeLeverage(3), "average");
  assert.equal(gradeLeverage(3.1), "weak");
  assert.equal(gradeLeverage(null, { netCash: true }), "strong");
  assert.equal(gradeLeverage(0.5, { isFinancial: true }), null);
});

const co = {
  ticker: "T", industry: "Ind", sector: "Sec", is_financial: false,
  m: { total_debt: 300, cash_and_investments: 100, ebitda_ttm: 100, pe: 20, ev_ebitda: 12, dividend_yield: 0.02, fcf_ttm: 50, revenue_ttm: 500, market_cap: 1000, roic: 0.2, gross_margin: 0.5, operating_margin: 0.25, revenue_growth: 0.04 },
  discount: { wacc: 0.08 },
  fy: [2019, 2020, 2021, 2022, 2023, 2024].map((y, i) => ({ fiscal_year: y, shares_diluted: 100 - i * 2 })),
  stats: ["pe", "ev_ebitda", "gross_margin", "operating_margin", "revenue_growth", "fcf_margin"].map((metric) => ({ level: "industry", group_name: "Ind", metric, p25: 0.1, median: 0.15, p75: 0.2, n: 20 })),
};

test("net debt / EBITDA and share count change come from the company record", () => {
  assert.deepEqual(netDebtToEbitda(co), { value: 2, netCash: false });
  assert.equal(netDebtToEbitda({ m: { ...co.m, cash_and_investments: 400 } }).netCash, true);
  const sc = shareChange5y(co);
  assert.equal(sc.from, 2019);
  assert.ok(Math.abs(sc.value - (90 / 100 - 1)) < 1e-9);
});

test("valuation key stats are never coloured; only net debt / EBITDA is a business number", () => {
  const tiles = keyStats(co);
  assert.deepEqual(tiles.map((t) => t.id), ["pe", "ev_ebitda", "div_yield", "fcf_yield", "leverage", "shares"]);
  for (const t of tiles.filter((t) => t.id !== "leverage")) assert.equal(t.grade, null, t.id);
  assert.equal(tiles.find((t) => t.id === "leverage").grade, "average");
  assert.equal(tiles.find((t) => t.id === "fcf_yield").value, "5.0%");
  assert.match(tiles.find((t) => t.id === "pe").rule, /Not graded/);
});

test("business tiles rate returns, margins, growth, free cash flow margin and debt", () => {
  const t = Object.fromEntries(businessTiles(co).map((x) => [x.id, x]));
  assert.equal(t.returns.grade, "strong"); // 20% vs 8%
  assert.equal(t.gross.grade, "strong");
  assert.equal(t.operating.grade, "strong");
  assert.equal(t.growth.grade, "weak");
  assert.equal(t.fcf.grade, "average"); // 10%
  assert.equal(t.leverage.grade, "average");
  for (const x of Object.values(t)) assert.ok(x.rule.length > 20, `${x.id} has a rule`);
  const bank = businessTiles({ ...co, is_financial: true });
  assert.equal(bank.find((x) => x.id === "leverage").grade, null);
  assert.match(bank.find((x) => x.id === "returns").rule, /cost of equity/);
});

test("the management score keeps its own bands", () => {
  assert.equal(scoreGrade("Strong record"), "strong");
  assert.equal(scoreGrade("Mixed record"), "average");
  assert.equal(scoreGrade("Weak record"), "weak");
  assert.equal(scoreGrade(null), null);
  assert.match(RULES.scoreBands, /75/);
});

test("the score bands in the tooltip match the tracker's own bands", async () => {
  const { SCORE } = await import("./promises.js");
  assert.deepEqual(SCORE.bands.map((b) => [b.min, b.label]), [[75, "Strong record"], [50, "Mixed record"], [0, "Weak record"]]);
  assert.match(RULES.scoreBands, /Strong record 75 and above, Mixed record 50 to 74, Weak record below 50/);
});

test("moat strip shows return on capital with and without goodwill, graded by the same rule", async () => {
  const { moatReturns, businessTiles } = await import("./grades.js");
  const n = { isFinancial: false, hurdle: { value: 0.08 }, returns: { years: [{ fiscalYear: 2025, roic: 0.08, roicExGoodwill: 3 }] } };
  const r = moatReturns(n);
  const tiles = businessTiles({ m: {}, stats: [] }, r);
  const [a, b] = tiles;
  assert.equal(a.label, "Return on capital, with goodwill, fiscal 2025");
  assert.equal(a.detail, "Earns about what its money costs: 8.0% vs 8.0% (fiscal 2025).");
  assert.match(a.rule, /Fiscal year: profit over that fiscal year ÷ the average money invested/);
  assert.equal(b.label, "Return on capital, without goodwill, fiscal 2025");
  // Without Moat numbers, the last-12-months figure is labelled as such.
  const ttm = businessTiles({ m: { roic: 0.352 }, stats: [], discount: { wacc: 0.07 } }, {})[0];
  assert.equal(ttm.label, "Return on capital, last 12 months");
  assert.match(ttm.detail, /35\.2% vs 7\.0% \(last 12 months\)\.$/);
  assert.match(ttm.rule, /Last 12 months: profit over the last 12 months ÷ the money invested at the latest balance sheet\./);
  // Over 100% without goodwill: not meaningful, and not graded.
  assert.equal(b.value, "Not meaningful");
  assert.equal(b.grade, null);
  assert.equal(b.detail, "The business needs almost no physical capital, so this number isn't meaningful.");
  // Can't be worked out (bought assets larger than all the money): the same.
  const c = moatReturns({ ...n, returns: { years: [{ fiscalYear: 2025, roic: 0.08, roicExGoodwill: null, exUnreliable: "too big" }] } });
  assert.equal(businessTiles({ m: {}, stats: [] }, c)[1].value, "Not meaningful");
  // A normal figure is graded by the same rule as the one with goodwill.
  const d = moatReturns({ ...n, returns: { years: [{ fiscalYear: 2025, roic: 0.08, roicExGoodwill: 0.2 }] } });
  const ex = businessTiles({ m: {}, stats: [] }, d)[1];
  assert.equal(ex.value, "20.0%");
  assert.equal(ex.grade, "strong");
});

test("debt under a year of profit reads plainly, and a tiny negative is 0.0%", async () => {
  const { leverageTile, businessTiles } = await import("./grades.js");
  const { pct, signedPct } = await import("./wording.js");
  const at = (debt) => leverageTile({ m: { total_debt: debt, cash: 0, ebitda_ttm: 100 } }).detail;
  assert.match(at(20), /^Debt equals less than 1 year of profit/);
  assert.match(at(100), /^Debt equals about 1 year of profit/);
  assert.match(at(310), /^Debt equals about 3 years of profit/);
  const stats = [{ level: "industry", group_name: "Software", metric: "operating_margin", p25: -0.3, median: -0.00037, p75: 0.12, n: 292 }];
  assert.equal(businessTiles({ industry: "Software", stats, m: { operating_margin: 0.47 } }).find((t) => t.id === "operating").detail, "Similar companies: 0.0%.");
  assert.deepEqual([pct(-0.0004), pct(-0.0006), signedPct(-0.0004), signedPct(0), signedPct(0.02)], ["0.0%", "−0.1%", "0.0%", "0.0%", "+2.0%"]);
});
