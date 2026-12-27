import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFinancials } from "./xbrl.js";

// Minimal company facts: revenue for the TTM anchor plus dividend tags.
// Each fact: [start, end, value, form, filed].
const fact = ([start, end, val, form, filed]) => ({ start, end, val, form, filed, accn: `${form}-${filed}`, fy: Number(end.slice(0, 4)), fp: form === "10-K" ? "FY" : "Q" });
const cf = (tags) => ({ facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([k, xs]) => [k, { units: { USD: xs.map(fact) } }])) } });
const REVENUE = [
  ["2025-01-01", "2025-12-31", 100e9, "10-K", "2026-02-20"],
  ["2025-01-01", "2025-09-30", 75e9, "10-Q", "2025-11-01"],
  ["2026-01-01", "2026-09-30", 80e9, "10-Q", "2026-11-01"],
];
const ttmPaid = (tags) => extractFinancials(cf({ Revenues: REVENUE, ...tags })).periods.find((p) => p.type === "TTM").values.dividends_paid;

test("dividends paid: the year under one tag and the quarters under another make one TTM (Costco)", () => {
  const v = ttmPaid({
    PaymentsOfDividendsCommonStock: [["2025-01-01", "2025-12-31", 2458e6, "10-K", "2026-02-20"]],
    PaymentsOfDividends: [["2025-01-01", "2025-09-30", 1800e6, "10-Q", "2025-11-01"], ["2026-01-01", "2026-09-30", 1950e6, "10-Q", "2026-11-01"]],
  });
  assert.equal(v.value, 2458e6 + 1950e6 - 1800e6);
  assert.equal(v.tag, "PaymentsOfDividendsCommonStock+PaymentsOfDividends");
});

test("dividends paid: both year-to-date figures come from one tag (BNY's PaymentsOfDividends includes preferred)", () => {
  const v = ttmPaid({
    PaymentsOfDividendsCommonStock: [["2025-01-01", "2025-12-31", 1447e6, "10-K", "2026-02-20"], ["2025-01-01", "2025-09-30", 1070e6, "10-Q", "2025-11-01"]],
    PaymentsOfDividends: [["2025-01-01", "2025-09-30", 1269e6, "10-Q", "2025-11-01"], ["2026-01-01", "2026-09-30", 1386e6, "10-Q", "2026-11-01"]],
  });
  // Not 1447 + 1386 − 1070 (two bases); the common tag disagrees with the
  // other on last year's nine months, so the tags aren't combined.
  assert.equal(v, null);
});

test("dividends paid: tags that aren't the same line give no TTM; a 10-K's minus sign is dropped", () => {
  // XRN: a $6M line in the 10-K, $41M of nine-month dividends in the 10-Qs.
  assert.equal(ttmPaid({
    PaymentsOfDividends: [["2025-01-01", "2025-12-31", 6e6, "10-K", "2026-02-20"]],
    PaymentsOfDividendsCommonStock: [["2025-01-01", "2025-09-30", 41e6, "10-Q", "2025-11-01"], ["2026-01-01", "2026-09-30", 29e6, "10-Q", "2026-11-01"]],
  }), null);
  // Crown Castle tags its 2025 dividends as −$2.08B: 2,080 + 1,384 − 1,615.
  assert.equal(ttmPaid({
    PaymentsOfDividendsCommonStock: [["2025-01-01", "2025-12-31", -2080e6, "10-K", "2026-02-20"], ["2025-01-01", "2025-09-30", 1615e6, "10-Q", "2025-11-01"], ["2026-01-01", "2026-09-30", 1384e6, "10-Q", "2026-11-01"]],
  }).value, 1849e6);
});
