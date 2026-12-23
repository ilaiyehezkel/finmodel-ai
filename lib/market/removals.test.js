import test from "node:test";
import assert from "node:assert/strict";
import { saveEach, universeChanges } from "./removals.js";
import { shareChange } from "./shareChange.js";
import { ownersPayTax } from "../valuation/partnershipTax.js";
import { adjustFit } from "../valuation/fitAdjust.js";

test("one company the database refuses: the other 24 are saved, only it is reported", async () => {
  const batch = Array.from({ length: 25 }, (_, i) => ({ cik: i, ticker: `T${i}` }));
  const saved = new Set();
  const failed = await saveEach(batch, async (b) => {
    if (b.some((c) => c.cik === 7)) throw new Error("violates check constraint");
    for (const c of b) saved.add(c.cik);
  });
  assert.equal(saved.size, 24);
  assert.deepEqual(failed.map((f) => f.company.ticker), ["T7"]);
});

test("a company that failed to process or save is never removed; delisted and excluded ones are, with the reason", () => {
  const c = (cik) => ({ cik, ticker: `T${cik}` });
  const r = universeChanges({
    existing: [1, 2, 3, 4, 5].map(c), included: [1, 2, 6].map(c), failed: [c(2), c(3)],
    excluded: [{ ...c(4), reason: "files 20-F" }], listed: [1, 2, 3, 4, 6].map(c),
  });
  assert.deepEqual(r.removed.map((x) => x.cik), [4, 5]);
  assert.equal(r.removed[0].reason, "files 20-F");
  assert.deepEqual(r.added.map((x) => x.cik), [6]);
  assert.deepEqual(r.kept.map((x) => x.cik), [3]);
});

test("what explains a share count change is read after the 10-K's year end", () => {
  const f = (start, end, val) => ({ start, end, val, filed: end });
  const cf = { facts: { "us-gaap": {
    StockIssuedDuringPeriodSharesNewIssues: { units: { shares: [f("2025-01-01", "2025-12-31", 900), f("2026-01-01", "2026-03-31", 30), f("2026-04-01", "2026-06-30", 40)] } },
    PaymentsForRepurchaseOfCommonStock: { units: { USD: [f("2026-01-01", "2026-09-30", 500)] } },
    CommonStockSharesOutstanding: { units: { shares: [{ end: "2025-12-31", val: 1000, filed: "2026-02-01" }, { end: "2026-09-30", val: 1070, filed: "2026-10-30" }] } },
  } } };
  const x = shareChange(cf, { yearEnd: "2025-12-31" });
  assert.deepEqual([x.issued, x.boughtUsd, x.balanceSheet.then, x.balanceSheet.now], [70, 500, 1000, 1070]);
});

test("partnerships whose owners pay the tax: the DCF is at most caution; those taxed as corporations aren't touched", () => {
  for (const [cik, name] of [[1061219, "ENTERPRISE PRODUCTS PARTNERS L.P."], [1276187, "Energy Transfer LP"], [1552000, "MPLX LP"], [1383650, "Cheniere Energy Partners, L.P."]]) assert.ok(ownersPayTax({ cik, name }), name);
  assert.equal(ownersPayTax({ cik: 1789832, name: "Hess Midstream LP" }), false);
  assert.equal(ownersPayTax({ cik: 1, name: "Virtus Investment Partners, Inc." }), false);
  const fit = adjustFit({ cik: 1276187, name: "Energy Transfer", ownersPayTax: true, m: {}, ttm: {}, fy: [], traits: {} }, { dcf: { label: "best" } });
  assert.equal(fit.dcf.label, "caution");
  assert.equal(fit.dcf.reason, "This partnership doesn't pay income tax itself. Its owners pay it, so this value is before their tax.");
});
