import { test } from "node:test";
import assert from "node:assert/strict";
import { withCommonDividends, flowAt } from "./commonDividends.js";

const Y = [2023, 2024, 2025];
const year = (y, val) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, form: "10-K", filed: `${y + 1}-02-20` });
const cfOf = (tags) => ({ facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([t, vals]) => [t, { units: { USD: vals.map((v, i) => (typeof v === "object" ? v : year(Y[i], v))) } }])) } });
const periods = (paid, tag, perShare = null, shares = null) => Y.map((y, i) => ({ type: "FY", end: `${y}-12-31`, paid: paid[i], paidTag: tag, perShare, shares, netIncomeTag: "NetIncomeLoss" }));
const inputs = () => Y.map((y) => ({ end: `${y}-12-31`, ffo: 300 }));
const got = (rows) => rows.map((r) => [r.dividendBasis, r.commonDividends]);

test("one line for common and preferred shares: the preferred part comes off (SL Green)", () => {
  const rows = withCommonDividends(inputs(), cfOf({ DividendsPreferredStock: [15, 15, 15], DividendsCommonStock: [200, 205, 210] }), periods([216, 221, 226], "PaymentsOfDividends"));
  assert.deepEqual(got(rows), [["separated", 201], ["separated", 206], ["separated", 211]]);
  assert.equal(rows[0].preferredDividends, 15);
});

test("a common tag on a combined line doesn't hide the preferred part (Braemar)", () => {
  const rows = withCommonDividends(inputs(), cfOf({ PreferredStockDividendsIncomeStatementImpact: [35, 35, 35] }), periods([47, 47, 47], "PaymentsOfDividendsCommonStock", 0.2, 65));
  assert.deepEqual(got(rows), [["separated", 12], ["separated", 12], ["separated", 12]]);
});

test("a figure that is common only isn't reduced (preferred paid on its own line, or a match with per share × shares)", () => {
  const own = withCommonDividends(inputs(), cfOf({ PaymentsOfDividendsPreferredStockAndPreferenceStock: [62, 62, 62] }), periods([129, 141, 141], "PaymentsOfDividendsCommonStock"));
  assert.deepEqual(got(own), [["common", 129], ["common", 141], ["common", 141]]);
  const match = withCommonDividends(inputs(), cfOf({ PreferredStockDividendsIncomeStatementImpact: [44, 44, 44] }), periods([190, 190, 190], "PaymentsOfDividendsCommonStock", 1.9, 100));
  assert.deepEqual(got(match).at(-1), ["common", 190]);
});

test("a preferred line under the company's own tag counts as its own line (Empire State Realty OP)", () => {
  const facts = cfOf({ PreferredStockDividendsAndOtherAdjustments: [4.2, 4.2, 4.2] });
  const p = periods([37, 38, 39], "PaymentsOfDividends");
  assert.deepEqual(got(withCommonDividends(inputs(), facts, p, { flow: [{ tag: "PaymentsOfPrivatePerpetualPreferredUnitsDistributions", val: 4.2 }] })).at(-1), ["common", 39]);
  assert.deepEqual(got(withCommonDividends(inputs(), facts, p)).at(-1), ["mixed", null]);
});

test("nothing declared on common shares: none paid, whatever the line holds (Wheeler)", () => {
  const rows = withCommonDividends(inputs(), cfOf({ OtherPreferredStockDividendsAndAdjustments: [9, 8, 7], DividendsCommonStock: [0, 0, 0] }), periods([11, 10, 7], "PaymentsOfDividends"));
  assert.deepEqual(got(rows), [["none", 0], ["none", 0], ["none", 0]]);
});

test("a figure far from the common dividends: another tagged total, else what was declared", () => {
  const annaly = withCommonDividends(inputs(), cfOf({ PreferredStockDividendsIncomeStatementImpact: [150, 150, 150], DividendsCommonStock: [1700, 1750, 1800], PaymentsOfDividends: [1840, 1880, 1930] }), periods([325, 376, 495], "PaymentsOfDividendsCommonStock"));
  assert.deepEqual(got(annaly).at(-1), ["separated", 1780]);
  const xenia = withCommonDividends(inputs(), cfOf({ PreferredStockDividendsIncomeStatementImpact: [6, 6, 6], DividendsCommonStock: [55, 56, 44] }), periods([6, 6, 6], "PaymentsOfDividends"));
  assert.deepEqual(got(xenia).at(-1), ["declared", 44]);
});

test("no preferred dividends: rows are left alone", () => {
  const rows = withCommonDividends(inputs(), cfOf({ DividendsCommonStock: [100, 100, 100] }), periods([140, 140, 140], "PaymentsOfDividends"));
  assert.deepEqual(rows, inputs());
});

test("12 months: the year plus the year to date less the same part of last year", () => {
  const cf = cfOf({ X: [year(2025, 100), { start: "2025-01-01", end: "2025-09-30", val: 70, form: "10-Q", filed: "2025-11-01" }, { start: "2026-01-01", end: "2026-09-30", val: 90, form: "10-Q", filed: "2026-11-01" }] });
  assert.equal(flowAt(cf, "X", "2026-09-30", true), 120);
  assert.equal(flowAt(cf, "X", "2026-09-30"), null);
});
