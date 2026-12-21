import { test } from "node:test";
import assert from "node:assert/strict";
import { companyTraits, dividendsVsProfit3, waivedDividends, sharesOf } from "./traits.js";
import { methodFit } from "./fit.js";

// TFS Financial (SEC 10-K figures, fiscal years to September): its parent,
// Third Federal Savings MHC, owns about 80% of the shares and waives its
// dividends, so cash paid ($61.7M) is a fifth of $1.17 × 280M shares.
const TFSL = [
  [2022, 74.565e6, 1.13, 58.297e6, 277.37e6], [2023, 75.25e6, 1.13, 58.294e6, 277.44e6], [2024, 79.588e6, 1.13, 58.953e6, 278.18e6],
  [2025, 90.959e6, 1.13, 59.533e6, 278.72e6], [2026, 100.716e6, 1.17, 61.697e6, 278.85e6],
];
const rows = (years) => years.map(([fy, ni, dps, paid, sh]) => ({
  fiscal_year: fy, period_end: `${fy}-09-30`, revenue: null, net_income: ni, dividends_per_share: dps, dividends_paid: paid, shares_basic: sh, total_equity: 1.9e9,
}));
const tfslTtm = { net_income: 100.716e6, dividends_per_share: 1.17, dividends_paid: 61.697e6 };

test("waived dividends: TFS Financial's DDM isn't Best fit, and the reason says why", () => {
  const before = companyTraits({ fy: rows(TFSL), ttm: tfslTtm, isFinancial: true });
  assert.equal(before.waivedDividends, null, "without the public float it isn't assumed");
  const t = companyTraits({ fy: rows(TFSL), ttm: tfslTtm, isFinancial: true, publicFloatShare: 0.18 });
  assert.ok(t.waivedDividends);
  assert.ok(Math.abs(t.waivedDividends.paidShare - 61.697 / (1.17 * 278.85)) < 1e-9);
  assert.equal(t.dividendsExceedProfit3y, false, "cash actually paid is below profit");
  const f = methodFit(t);
  assert.equal(f.ddm.label, "caution");
  assert.match(f.ddm.reason, /^Its dividend per share \(\$1\.17\) is three times its profit per share \(\$0\.36\)\. Only about a fifth of its shares received it/);
  assert.doesNotMatch(f.ddm.reason, /—/);
});

test("waived dividends: a widely held company with a low dividends-paid figure isn't a waiver (Annaly)", () => {
  // 88% of the shares are public: the gap is in the dividends-paid figure.
  const t = companyTraits({ fy: rows(TFSL), ttm: tfslTtm, isFinancial: true, publicFloatShare: 0.88 });
  assert.equal(t.waivedDividends, null);
  // A per-share figure in the wrong units (100 times too big) isn't a waiver either.
  assert.equal(waivedDividends({ ttm: { net_income: 1e7, shares_basic: 3.5e6 }, rows: rows(TFSL), regularDpsTtm: 98, paidTtm: 3.7e6, publicFloatShare: 0.4 }), null);
});

test("dividends over three years: cash actually paid, per share × shares only where it's missing", () => {
  const r = [
    { fiscal_year: 2023, net_income: 900, dividends_paid: 700 },
    { fiscal_year: 2024, net_income: 800, dividends_paid: 750 },
    { fiscal_year: 2025, net_income: 700, dividends_per_share: 2, shares_basic: 400, dividends_paid: null },
  ];
  assert.deepEqual(dividendsVsProfit3(r), { dividends: 2250, netIncome: 2400, source: "mixed", exceeds: false });
  r[2].net_income = 500;
  assert.equal(dividendsVsProfit3(r).exceeds, true);
  // A year without net income: unknown.
  assert.equal(dividendsVsProfit3([r[0], r[1], { fiscal_year: 2025 }]).exceeds, false);
  // A share count filed in the wrong units isn't used (F&M Bank 2022: 3,449,343,000 for 3,449,343).
  assert.equal(sharesOf({ net_income: 8.318e6, eps_diluted: 2.41, shares_basic: 3449343000, shares_diluted: 3449343 }), 3449343);
});

test("dividends over three years above profit: DDM and total payout aren't Best fit", () => {
  // A steady payer whose dividends exceeded its profit over the last 3 years.
  const fy = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({
    fiscal_year: y, period_end: `${y}-12-31`, revenue: 10e9, operating_income: 1.6e9, net_income: y >= 2024 ? 0.8e9 : 1.2e9,
    dividends_per_share: 2 + i * 0.05, dividends_paid: 0.85e9, share_repurchases: 0.1e9, stock_issued: 0, total_equity: 8e9, shares_basic: 4e8,
  }));
  const t = companyTraits({ fy, ttm: { revenue: 10e9, operating_income: 1.6e9, net_income: 1.0e9, dividends_per_share: 2.45, dividends_paid: 0.86e9 } });
  assert.equal(t.dividendsExceedProfit3y, true);
  const f = methodFit(t);
  assert.equal(f.ddm.label, "caution");
  assert.equal(f.ddm.reason, "Over the last three years it paid $2.55B in dividends, more than it earned ($2.40B of profit), so today's dividend may not last.");
  assert.notEqual(f["total-payout"].label, "best");
});
