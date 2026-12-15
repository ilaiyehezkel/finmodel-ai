import test from "node:test";
import assert from "node:assert/strict";
import { stratifiedSample, judgedPool, errorRates, wilson, VERDICTS } from "./accuracy.js";

const pool = [];
for (const [ticker, n] of [["AAA", 300], ["BBB", 40], ["CCC", 6]]) {
  for (let i = 0; i < n; i++) pool.push({ id: `${ticker}${i}`, ticker, category: i % 4 === 0 ? "goals" : "financial", status: ["kept", "partly", "missed", "cant-verify"][i % 4] });
}

test("sample: judged only, spread across companies, categories and statuses, repeatable", () => {
  const judged = judgedPool(pool);
  assert.ok(judged.every((r) => r.status !== "cant-verify"));
  const s = stratifiedSample(judged, 60, 7);
  assert.equal(s.length, 60);
  assert.equal(new Set(s.map((r) => r.id)).size, 60, "no repeats");
  const count = (t) => s.filter((r) => r.ticker === t).length;
  assert.equal(count("CCC"), judged.filter((r) => r.ticker === "CCC").length, "a small company is fully represented");
  assert.ok(count("BBB") >= 20, "companies take turns, so the biggest doesn't swamp the sample");
  assert.deepEqual(new Set(s.map((r) => r.status)), new Set(["kept", "partly", "missed"]));
  assert.deepEqual(new Set(s.map((r) => r.category)), new Set(["goals", "financial"]));
  assert.deepEqual(stratifiedSample(judged, 60, 7).map((r) => r.id), s.map((r) => r.id), "same seed, same sample");
  assert.equal(stratifiedSample(judged, 10000, 7).length, judged.length, "never more than the pool");
});

test("error rates overall and by category, confidence and status", () => {
  const items = [
    { category: "financial", confidence: "checked in code", status: "kept", verdict: "correct" },
    { category: "financial", confidence: "checked in code", status: "missed", verdict: "wrong_number" },
    { category: "goals", confidence: "AI judged", status: "kept", verdict: "not_a_promise" },
    { category: "goals", confidence: "AI judged", status: "kept", verdict: "correct" },
    { category: "goals", confidence: "AI judged", status: "partly", verdict: null },
  ];
  const r = errorRates(items);
  assert.equal(r.reviewed, 4);
  assert.equal(r.overall.rate, 0.5);
  assert.equal(r.byCategory.financial.errors, 1);
  assert.equal(r.byConfidence["AI judged"].byVerdict.not_a_promise, 1);
  assert.equal(r.byStatus.kept.n, 3);
  const [lo, hi] = wilson(1, 10);
  assert.ok(lo > 0 && lo < 0.1 && hi > 0.4 && hi < 0.5);
  assert.equal(Object.keys(VERDICTS).length, 4);
});

test("earlier verdicts carry over by promise ID only when the judgment is unchanged", async () => {
  const { carryVerdicts } = await import("./accuracy.js");
  const pool = [{ promise_id: "a", status: "kept", actual_value: 5 }, { promise_id: "b", status: "missed", actual_value: null }, { promise_id: "c", status: "kept" }];
  const r = (verdict, at) => ({ verdict, note: "", reviewed_at: at });
  const { carried, changed } = carryVerdicts([
    { promise_id: "a", status: "kept", actual_value: 5, review: r("correct", "2026-12-15T10:00:00Z") },
    { promise_id: "a", status: "kept", actual_value: 5, review: r("wrong_number", "2026-12-16T10:00:00Z") },
    { promise_id: "b", status: "kept", actual_value: null, review: r("correct", "2026-12-15T10:00:00Z") },
    { promise_id: "c", status: "kept", review: null },
    { promise_id: "gone", status: "kept", review: r("correct", "2026-12-15T10:00:00Z") },
  ], pool);
  assert.deepEqual([...carried.keys()], ["a"]);
  assert.equal(carried.get("a").review.verdict, "wrong_number", "the newest verdict");
  assert.equal(changed, 1, "b's status changed since the verdict");
});
