import test from "node:test";
import assert from "node:assert/strict";
import { factFlags, USES, NAMES } from "./factChecks.js";
import LIST from "./factChecks.json" with { type: "json" };

const c = (m, ttm = {}, fy = []) => ({ cik: 9, m, ttm: { period_end: "2026-09-30", ...ttm }, fy });
const list = (f) => ({ 9: { ticker: "T", facts: [f] } });

test("a wrong stored figure hides the methods that use it, until it is replaced", () => {
  const l = list({ field: "capex", stored: 779e6, filed: 1431e6 });
  const [f] = factFlags(c({}, { capex: 779e6 }), l);
  assert.deepEqual(f.methods, ["dcf", "reverse-dcf"]);
  assert.match(f.message, /capital spending figure \(\$779\.0M\) doesn't match the company's filings \(\$1\.43B\)/);
  assert.deepEqual(factFlags(c({}, { capex: 1431e6 }), l), []);
});

test("a missing figure counts as wrong while it is missing", () => {
  const l = list({ field: "revenue", stored: null, filed: 5e9 });
  assert.equal(factFlags(c({ revenue_ttm: null }), l).length, 1);
  assert.equal(factFlags(c({ revenue_ttm: 5e9 }), l).length, 0);
});

test("a figure that can't be confirmed hides its methods for that period only", () => {
  const l = list({ field: "ocf", end: "2026-09-30", why: "no figures without the business it spun off" });
  assert.match(factFlags(c({}), l)[0].message, /couldn't be confirmed .* \(no figures without/);
  assert.deepEqual(factFlags(c({}, { period_end: "2026-12-31" }), l), []);
});

test("one fiscal year can be wrong on its own", () => {
  const l = list({ field: "dividends", period: "2025-12-31", stored: -2080e6, filed: 2080e6 });
  assert.deepEqual(factFlags(c({}, {}, [{ period_end: "2025-12-31", dividends_paid: -2080e6 }]), l)[0].methods, ["total-payout"]);
  assert.deepEqual(factFlags(c({}, {}, [{ period_end: "2025-12-31", dividends_paid: 2080e6 }]), l), []);
});

test("the list names known figures only", () => {
  for (const [cik, e] of Object.entries(LIST)) {
    assert.match(cik, /^\d+$/);
    for (const f of e.facts) {
      assert.ok(USES[f.field] && NAMES[f.field], `${e.ticker} ${f.field}`);
      assert.ok(f.end || "stored" in f, `${e.ticker} ${f.field}`);
    }
  }
});
