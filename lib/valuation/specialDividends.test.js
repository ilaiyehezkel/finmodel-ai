import { test } from "node:test";
import assert from "node:assert/strict";
import { companyTraits, regularDividends } from "./traits.js";
import { currentDividend } from "./compute.js";

// Costco's fiscal years (SEC 10-K figures): dividends per share include
// the special dividends ($7 in 2017, $15 in 2024).
const COST = [
  [2016, 1.7, 746e6], [2017, 8.9, 3904e6], [2018, 2.14, 689e6], [2019, 2.44, 1038e6], [2020, null, 1479e6],
  [2021, null, 5748e6], [2022, null, 1498e6], [2023, 3.84, 1251e6], [2024, 19.36, 9041e6], [2025, 4.92, 2183e6], [2026, 5.54, 2458e6],
];
const fyRows = (years) => years.map(([fy, dps, paid], i) => ({
  fiscal_year: fy, period_end: `${fy}-08-31`, revenue: 200e9 + i * 1e10, operating_income: 8e9, net_income: 6e9 + i * 3e8,
  dividends_per_share: dps, dividends_paid: paid, shares_basic: 443e6,
}));

test("special dividends: a year far above both neighbours is special; cuts and growth use the regular dividend", () => {
  const { dps, special } = regularDividends([3.84, 19.36, 4.92, 5.54]);
  assert.deepEqual(special, [1]);
  assert.ok(Math.abs(dps[1] - Math.sqrt(3.84 * 4.92)) < 1e-9); // ≈ 4.35, Costco's regular $4.36
  const t = companyTraits({ fy: fyRows(COST), ttm: { period_end: "2026-11-22", net_income: 9.6e9, dividends_per_share: 5.71, dividends_paid: 2534e6, shares_basic: 443.8e6 } });
  assert.deepEqual(t.specialDividendYears, [2017, 2024]);
  assert.equal(t.dividendCuts10, 0); // 19.36 → 4.92 isn't a cut
  assert.equal(t.specialDividendTtm, false);
  assert.ok(Math.abs(t.payoutRatio - 2534 / 9600) < 1e-9);
});

test("special dividends: Costco's $30 special in cash before the 10-K doesn't count as a regular dividend", () => {
  // The quarter after December 2026: $13.3B special in dividends paid; the
  // per-share figures (as Costco tags its quarters) leave it out.
  const ttm = { period_end: "2027-02-14", net_income: 9.8e9, dividends_per_share: 5.88, dividends_paid: 2.6e9 + 13.3e9, shares_basic: 443.8e6 };
  const t = companyTraits({ fy: fyRows(COST), ttm });
  assert.equal(t.specialDividendTtm, true);
  assert.ok(Math.abs(t.payoutRatio - (5.88 * 443.8e6) / 9.8e9) < 1e-9); // ≈ 27%, not 162%
  assert.equal(t.regularDividendPerShareTtm, 5.88);
});

test("special dividends: after the 10-K that includes the $30 special, the DDM starts from the regular dividend", () => {
  const fy = fyRows([...COST, [2027, 35.88, 15.9e9]]);
  const ttm = { period_end: "2027-08-29", net_income: 10e9, dividends_per_share: 35.88, dividends_paid: 15.9e9, shares_basic: 443.8e6 };
  const t = companyTraits({ fy, ttm });
  assert.deepEqual(t.specialDividendYears, [2024, 2027]); // 2017 is now outside the 11 years
  assert.equal(t.specialDividendTtm, true);
  assert.ok(t.regularDividendPerShareTtm > 5.54 && t.regularDividendPerShareTtm < 7); // ≈ $6.24
  assert.ok(t.payoutRatio < 0.35);
  const d = currentDividend({ traits: t, m: { dividends_per_share_ttm: 35.88, dividends_paid_ttm: 15.9e9 }, share_classes: [{ symbol: "COST" }] });
  assert.equal(d, t.regularDividendPerShareTtm);
});

test("special dividends: raises, first years and one-quarter figures aren't specials", () => {
  // ILPT tripled its dividend (0.04 → 0.12): a raise, not a special.
  assert.deepEqual(regularDividends([0.93, 1.32, 0.68, 0.04, 0.04, 0.12]).special, []);
  // A first partial year, then a full year.
  assert.deepEqual(regularDividends([null, 0.1, 0.4]).special, []);
  // A fiscal year holding one quarter's dividend (JBHT 0.44 against $1.76):
  // the 12 months aren't a special without the year confirming it.
  const rows = [[2022, 1.6, 168e6], [2023, 1.68, 175e6], [2024, 1.72, 177e6], [2025, 0.44, 178e6]].map(([fy, dps, paid]) => ({ fiscal_year: fy, period_end: `${fy}-12-31`, revenue: 12e9, operating_income: 8e8, net_income: 6e8, dividends_per_share: dps, dividends_paid: paid, shares_basic: 100e6 }));
  const t = companyTraits({ fy: rows, ttm: { period_end: "2026-09-30", net_income: 6e8, dividends_per_share: 1.79, dividends_paid: 179e6, shares_basic: 100e6 } });
  assert.equal(t.specialDividendTtm, false);
});
