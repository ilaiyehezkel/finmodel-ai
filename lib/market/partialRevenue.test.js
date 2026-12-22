import { test } from "node:test";
import assert from "node:assert/strict";
import { dropPartialRevenues } from "./partialRevenue.js";

const f = (val, accn = "k1") => ({ start: "2025-01-01", end: "2025-12-31", val, accn, form: "10-K", filed: "2026-02-20" });
const cf = (total, contract, more = {}) => ({ facts: { "us-gaap": { Revenues: { units: { USD: total } }, RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: contract } }, ...more } } });
const left = (c) => dropPartialRevenues(c).facts["us-gaap"].Revenues.units.USD.map((x) => x.val);

test("a small part of revenue tagged as the total is left out, in every filing that repeats it", () => {
  assert.deepEqual(left(cf([f(133), f(133, "k2"), f(980, "k3")], [f(979)])), [980]);
});
test("hedging losses, scale errors, banks and figures from different filings are kept", () => {
  assert.deepEqual(left(cf([f(3065)], [f(6804)])), [3065]);
  const producer = cf([f(42)], [f(413)]);
  assert.equal(dropPartialRevenues(producer, { industry: "Oil & Gas Exploration & Production" }), producer);
  assert.deepEqual(left(cf([f(103.5)], [f(103536)])), [103.5]);
  assert.deepEqual(left(cf([f(1)], [f(50)], { Deposits: { units: { USD: [] } } })), [1]);
  assert.deepEqual(left(cf([f(133)], [f(979, "other")])), [133]);
  assert.deepEqual(left(cf([f(0)], [f(979)])), [0]); // zeros have their own rule
});
