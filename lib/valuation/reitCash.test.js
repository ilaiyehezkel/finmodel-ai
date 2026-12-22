import { test } from "node:test";
import assert from "node:assert/strict";
import { companyTraits } from "./traits.js";
import { methodFit, MIXED_DIVIDENDS } from "./fit.js";

const Y = [2021, 2022, 2023, 2024, 2025];
const fy = Y.map((y) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 1000e6, net_income: 50e6, operating_income: 200e6, d_and_a: 300e6, operating_cash_flow: 400e6, dividends_paid: 200e6 }));
const ttm = (o = {}) => ({ ...fy[4], period_end: "2026-09-30", ...o });
const inputs = (row = {}, years = {}) => [...Y.map((y) => ({ end: `${y}-12-31`, ffo: 250e6, ...years })), { end: "2026-09-30", ttm: true, ffo: 150e6, ...row }];
const run = (row, t, years) => { const traits = companyTraits({ fy, ttm: ttm(t), industry: "REITs", profitInputs: inputs(row, years) }); return { traits, ddm: methodFit(traits).ddm }; };

test("a REIT whose cash flow covers the dividend but funds from operations doesn't: caution, with both figures", () => {
  const { ddm } = run();
  assert.equal(ddm.label, "caution");
  assert.match(ddm.reason, /\$200\.0M in dividends, against \$150\.0M of funds from operations.* and \$400\.0M of operating cash flow/);
});

test("neither covers it: Doesn't fit, with the cash flow", () => {
  const { ddm } = run({}, { operating_cash_flow: 180e6 });
  assert.equal(ddm.label, "no");
  assert.match(ddm.reason, /to cover them either: \$180\.0M/);
});

test("cash flow is counted after preferred dividends and minority holders", () => {
  const row = { commonDividends: 200e6, dividendBasis: "common", preferredDividends: 60e6, otherHolders: 150e6 };
  const { traits, ddm } = run(row);
  assert.equal(traits.reitCash.cashTtm, 190e6);
  assert.equal(ddm.label, "no");
});

test("the payout uses common dividends when the line holds preferred ones too", () => {
  const { traits } = run({ ffo: 250e6, commonDividends: 150e6, dividendBasis: "separated", preferredDividends: 50e6 });
  assert.equal(traits.payoutRatio, 0.6);
});

test("our estimate is after preferred dividends as well", () => {
  const { traits } = run({ ffo: undefined, commonDividends: 150e6, dividendBasis: "separated", preferredDividends: 50e6 });
  assert.equal(traits.profitTtm, 300e6);
});

test("dividends that can't be separated: the payout can't be measured, and no dividend label rests on it", () => {
  const { traits, ddm } = run({ commonDividends: null, dividendBasis: "mixed", preferredDividends: 50e6 });
  assert.equal(traits.payoutRatio, null);
  assert.equal(traits.dividendsExceedProfit, false);
  assert.equal(ddm.reason, MIXED_DIVIDENDS);
});

test("a dividend that has all but stopped stays Doesn't fit even when cash flow covers it", () => {
  const { ddm } = run({ ffo: -5e6 }, { dividends_paid: 1e6 });
  assert.equal(ddm.label, "no");
  assert.match(ddm.reason, /all but stopped/);
});
