import { test } from "node:test";
import assert from "node:assert/strict";
import { isMidstream } from "./midstream.js";
import { companyTraits } from "./traits.js";
import { methodFit } from "./fit.js";

const rows = (o) => [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({
  fiscal_year: y, period_end: `${y}-12-31`, revenue: 4e9, operating_income: 1.6e9, net_income: 1.0e9, d_and_a: 1.2e9,
  operating_cash_flow: 2.4e9, capex: 0.8e9, dividends_per_share: 2 + i * 0.05, dividends_paid: 1.1e9, share_repurchases: 0, stock_issued: 0, total_equity: 20e9, shares_basic: 5e8, ...o,
}));
const run = (o, extra) => {
  const fy = rows(o);
  const t = companyTraits({ fy, ttm: { ...fy.at(-1) }, midstream: true, ...extra });
  return { t, fit: methodFit(t) };
};

test("midstream group: pipelines by industry code, listed exceptions, local gas utilities out", () => {
  assert.ok(isMidstream({ cik: 1, sic: 4610 }) && isMidstream({ cik: 1, sic: "4922" }));
  assert.ok(isMidstream({ cik: 1039684, sic: 4923 }), "ONEOK");
  assert.equal(isMidstream({ cik: 1915657, sic: 4610 }), false, "HF Sinclair");
  assert.equal(isMidstream({ cik: 1, sic: 4924 }), false);
});

test("dividends above profit but within cash after capital spending: Use with caution, never higher", () => {
  assert.equal(methodFit(run({}, { midstream: false }).t).ddm.label, "no");
  const { fit } = run({});
  assert.equal(fit.ddm.label, "caution");
  assert.match(fit.ddm.reason, /cash its business brought in minus capital spending/);
  assert.match(fit.ddm.reason, /paid \$1\.10B in dividends, against \$2\.40B of operating cash flow, \$1\.60B left after capital spending and \$1\.00B of profit/);
});

test("operating cash flow covers the dividends, all capital spending and profit don't: Use with caution; no operating cover: Doesn't fit", () => {
  const building = run({ capex: 1.6e9 }).fit.ddm;
  assert.equal(building.label, "caution");
  assert.ok(building.reason.endsWith("Its operations bring in enough cash to cover the dividend, but not the dividend and its new building projects together, so it relies on borrowing or selling shares for the rest."));
  const short = run({ operating_cash_flow: 1.0e9 }).fit.ddm;
  assert.equal(short.label, "no");
  assert.match(short.reason, /didn't bring in enough cash to cover the dividends over the last 12 months, even before capital spending/);
  const w = run({ net_income: 1.5e9, capex: 2.6e9 });
  assert.equal(methodFit({ ...w.t, midstreamCash: null }).ddm.label, "best");
  assert.equal(w.fit.ddm.label, "caution");
  assert.equal(w.fit["total-payout"].label, "caution");
  assert.match(w.fit.ddm.reason, /a shortfall of \$200\.0M after capital spending/);
});

test("both cover the dividends: ordinary rules; no capital spending reported: profit alone", () => {
  assert.equal(run({ net_income: 1.5e9 }).fit.ddm.label, "best");
  const none = run({ capex: null });
  assert.equal(none.t.midstreamCash, null);
  assert.equal(none.fit.ddm.label, "no");
  // The capital improvements line stands in (Western Midstream).
  const inputs = [2024, 2025, 2026].map((y) => ({ end: `${y}-12-31`, improvements: 0.7e9 })).concat({ end: "2026-12-31", ttm: true, improvements: 0.7e9 });
  assert.equal(run({ capex: null }, { profitInputs: inputs }).t.midstreamCash.cashTtm, 1.7e9);
});
