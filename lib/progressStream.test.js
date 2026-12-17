import test from "node:test";
import assert from "node:assert/strict";
import { progressResponse, readProgress } from "./progressStream.js";
import { readCache, writeCache, clearCache, MAX_ENTRIES, MAX_AGE_MS, CACHE_PREFIX } from "./clientCache.js";
import { readingText } from "./valuation/promiseStore.js";

test("progress lines stream in order, then the final status and body", async () => {
  const res = progressResponse(async (progress) => {
    progress("Reading the fiscal 2025 annual report");
    progress("Reading the fiscal 2025 annual report"); // repeats are dropped
    progress("Checking every quote against the filings");
    return { status: 200, body: { evidence: { items: [] } } };
  });
  const seen = [];
  const out = await readProgress(res, (t) => seen.push(t));
  assert.deepEqual(seen, ["Reading the fiscal 2025 annual report", "Checking every quote against the filings"]);
  assert.equal(out.status, 200);
  assert.ok(out.ok);
  assert.deepEqual(out.body, { evidence: { items: [] } });
  // Errors come through as a status, never as a broken stream.
  const bad = await readProgress(progressResponse(async () => { throw new Error("secret detail"); }));
  assert.equal(bad.status, 500);
  assert.doesNotMatch(JSON.stringify(bad.body), /secret detail/);
  // A plain JSON reply reads the same way.
  const plain = await readProgress(new Response(JSON.stringify({ error: "x" }), { status: 429, headers: { "Content-Type": "application/json" } }));
  assert.deepEqual([plain.status, plain.ok, plain.body.error], [429, false, "x"]);
});

test("the progress line names the newest annual report", () => {
  assert.equal(readingText([{ form: "10-K", filed: "2026-02-20", reportDate: "2025-12-31" }, { form: "10-Q", filed: "2026-04-30" }]), "Reading the fiscal 2025 annual report and 1 other filing");
  assert.equal(readingText([{ form: "8-K", filed: "2026-04-30" }]), "Reading 1 new filing");
  assert.equal(readingText([]), "Using filings read before");
});

test("the browser cache expires, keeps a few entries, and clears on sign-out", () => {
  const m = new Map();
  const storage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  writeCache(storage, "company.KO", { a: 1 }, 1000);
  assert.deepEqual(readCache(storage, "company.KO", 2000), { a: 1 });
  assert.equal(readCache(storage, "company.KO", 1000 + MAX_AGE_MS + 1), null);
  for (let i = 0; i < MAX_ENTRIES + 5; i++) writeCache(storage, `k${i}`, i, 2000 + i);
  assert.equal([...m.keys()].filter((k) => k.startsWith(CACHE_PREFIX)).length, MAX_ENTRIES);
  m.set("other", "kept");
  clearCache(storage);
  assert.deepEqual([...m.keys()], ["other"]);
});
