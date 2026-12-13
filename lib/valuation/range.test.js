import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bracketBase, makeResult } from "./compute.js";

test("a range always brackets its base: low ≤ base ≤ high, and the full band contains it", () => {
  // KO's DCF before the fix: the 75th percentile ($74) sat below the base ($76).
  assert.deepEqual(bracketBase({ low: 51.28, base: 76.16, high: 74, fullLow: 41.33, fullHigh: 90.33 }), { low: 51.28, base: 76.16, high: 76.16, fullLow: 41.33, fullHigh: 90.33 });
  assert.deepEqual(bracketBase({ low: 80, base: 76, high: 95, fullLow: 70, fullHigh: 99 }), { low: 76, base: 76, high: 95, fullLow: 70, fullHigh: 99 });
  // A full band narrower than the widened range grows with it.
  assert.deepEqual(bracketBase({ low: 50, base: 60, high: 55, fullLow: 45, fullHigh: 58 }), { low: 50, base: 60, high: 60, fullLow: 45, fullHigh: 60 });
  // Unchanged when already bracketed, or when parts are missing.
  assert.deepEqual(bracketBase({ low: 10, base: 12, high: 14, fullLow: null, fullHigh: null }), { low: 10, base: 12, high: 14, fullLow: null, fullHigh: null });
  assert.deepEqual(bracketBase({ low: 10, base: null, high: 14, fullLow: null, fullHigh: null }), { low: 10, base: null, high: 14, fullLow: null, fullHigh: null });
});

test("every result goes through makeResult, which brackets the base", () => {
  const c = { ticker: "T", name: "Test Co", sector: "S", industry: "I", price: 70, priceTime: null, fy: [], m: {} };
  const r = makeResult(c, "dcf", { low: 51.28, base: 76.16, high: 74, fullLow: 41.33, fullHigh: 90.33 });
  assert.ok(r.low <= r.base && r.base <= r.high);
  assert.ok(r.fullLow <= r.low && r.high <= r.fullHigh);
  // Every method runner in compute.js returns through makeResult or unavailableResult.
  const src = readFileSync(new URL("./compute.js", import.meta.url), "utf8");
  const runners = [...src.matchAll(/^export function (run\w+)\([^)]*\)[^{]*\{([\s\S]*?)^\}/gm)];
  assert.ok(runners.length >= 8);
  for (const [, name, body] of runners) {
    const returns = [...body.matchAll(/^\s{2}return (.+)/gm)].map((m) => m[1]);
    for (const ret of returns) assert.match(ret, /makeResult\(|unavailableResult\(|withAlternative\(|runComparison\(|result\b|r\b/, `${name} returns ${ret}`);
  }
});
