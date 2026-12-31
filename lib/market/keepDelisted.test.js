import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { universeChanges } from "./removals.js";
import { LEFT_FORM, BACK_FORM, MAX_LEAVING, HELD_TTL_MS, TooManyLeaving, applyLeaving, releaseTickers, marker, readHeld, heldNow, resetHeld } from "./held.js";
import { createStore } from "./store.js";
import { searchCompanies, loadCompany } from "../valuation/data.js";

// A small database that records every write.
function fakeDb(tables, { broken = [] } = {}) {
  const writes = [];
  return { writes, broken, from(table) {
    let rows = [...(tables[table] || [])];
    const answer = () => (broken.includes(table) ? { data: null, error: { message: `${table} failed` } } : { data: rows, error: null });
    const q = {
      select: () => q, order: () => q, limit: () => q, or: () => q,
      range: (a, b) => { rows = rows.slice(a, b + 1); return q; },
      gte: (k, v) => { rows = rows.filter((r) => r[k] >= v); return q; },
      eq: (k, v) => { rows = rows.filter((r) => r[k] === v); return q; },
      in: (k, v) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
      upsert: (list) => {
        writes.push({ table, list });
        if (!broken.includes(`${table}:write`)) tables[table] = [...(tables[table] || []).filter((r) => !list.some((n) => n.accession === r.accession)), ...list];
        return Promise.resolve({ error: broken.includes(`${table}:write`) ? { message: "write failed" } : null });
      },
      update: (values) => ({ eq: (k, v) => { writes.push({ table, values, [k]: v }); return Promise.resolve({ error: null }); } }),
      maybeSingle: async () => ({ data: answer().data?.[0] ?? null, error: answer().error }),
      then: (done, fail) => Promise.resolve(answer()).then(done, fail),
    };
    return q;
  } };
}
const co = (cik, ticker = `T${cik}`) => ({ cik, ticker });
const row = (cik, ticker) => ({ cik, ticker, name: `${ticker} Inc.`, sector: "Energy", industry: "Oil", last_period_end: "2026-09-30" });
const today = "2027-01-03";

async function run(db, { existing, included = [], excluded = [], failed = [], listed = existing }) {
  const held = await readHeld(db);
  const changes = universeChanges({ existing, included, excluded, failed, listed, heldBefore: held });
  return applyLeaving(db, { changes, included, failed, held, today, onError: (e) => { throw e; } });
}

test("a company that left is kept and marked, once", async () => {
  const tables = {};
  const db = fakeDb(tables);
  const existing = [co(1), co(2), co(3)];
  const r = await run(db, { existing, included: [co(1)], excluded: [{ ...co(3), reason: "foreign filer (20-F)" }], listed: [co(1), co(3)] });
  assert.deepEqual([...r.held].sort(), [2, 3]);
  assert.deepEqual([...tables.filings].sort((a, b) => a.cik - b.cik), [marker(2, LEFT_FORM, today), marker(3, LEFT_FORM, today)]);
  assert.deepEqual(r.left.map((c) => c.cik).sort(), [2, 3]);
  assert.ok(db.writes.every((w) => w.table === "filings"), "nothing else is written");
  const again = await run(db, { existing, included: [co(1)], listed: [co(1)] });
  assert.equal(again.left.length, 0);
});

test("a company that came back is shown again, unless its save failed", async () => {
  const tables = { filings: [marker(1, LEFT_FORM, "2026-12-27"), marker(2, LEFT_FORM, "2026-12-27")] };
  const db = fakeDb(tables);
  const r = await run(db, { existing: [co(1), co(2)], included: [co(1), co(2)], failed: [co(2)] });
  assert.deepEqual([...r.held], [2]);
  assert.deepEqual(r.returned, [co(1)]);
  assert.equal(tables.filings.find((f) => f.cik === 1).form, BACK_FORM);
  assert.deepEqual([...await readHeld(db)], [2]);
});

test("a failed read hides nothing", async () => {
  const db = fakeDb({});
  const r = await run(db, { existing: [co(1), co(2)], failed: [co(1), co(2)], listed: [] });
  assert.equal(r.held.size, 0);
  assert.equal(db.writes.length, 0);
  // Nor does a failed read of the marks, in the app.
  resetHeld();
  const bad = fakeDb({ filings: [marker(1, LEFT_FORM, today)] }, { broken: ["filings"] });
  assert.equal((await heldNow(bad, { log: () => {} })).size, 0);
  await assert.rejects(readHeld(bad));
  bad.broken.length = 0;
  assert.equal((await heldNow(bad, { now: Date.now() + HELD_TTL_MS + 1 })).size, 1);
  resetHeld();
});

test("an unusually large number leaving stops the run before anything is written", async () => {
  const db = fakeDb({});
  const existing = Array.from({ length: MAX_LEAVING + 1 }, (_, i) => co(i + 1));
  await assert.rejects(run(db, { existing, listed: [] }), TooManyLeaving);
  assert.deepEqual(await releaseTickers(db, { existing, listed: [co(9999, "T1")], held: new Set(), onError: () => {} }), []);
  assert.equal(db.writes.length, 0);
});

test("a ticker the SEC now gives to another company is freed, the old row kept", async () => {
  const db = fakeDb({});
  const freed = await releaseTickers(db, { existing: [co(1, "ABC"), co(2, "XYZ")], listed: [co(7, "ABC"), co(2, "XYZ")], held: new Set(), onError: () => {} });
  assert.deepEqual(freed, [1]);
  assert.deepEqual(db.writes, [{ table: "companies", values: { ticker: "ABC~1" }, cik: 1 }]);
});

test("search leaves a hidden company out, and its page says why with the date", async () => {
  resetHeld();
  const db = fakeDb({ companies: [row(1, "GONE")], filings: [marker(1, LEFT_FORM, today)] });
  assert.deepEqual(await searchCompanies(db, "GONE"), []);
  await assert.rejects(loadCompany(db, "GONE"), (e) => e.answer.code === "not_covered"
    && e.message === "Gone is no longer listed or covered. The last data FinModel has is for the period ending September 30, 2026.");
  resetHeld();
});

test("saving financials writes before it clears, and clears nothing when the write fails", async () => {
  const log = [];
  let fail = false;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = new URL(url), method = init?.method || "GET";
    log.push(`${method} ${u.pathname.split("/").pop()}`);
    const bad = fail && method === "POST" && u.pathname.endsWith("/financials");
    return new Response(bad ? JSON.stringify({ message: "no" }) : "[]", { status: bad ? 500 : 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const store = createStore({ url: "http://db.test", secretKey: "x" });
    const extracted = { periods: [{ type: "FY", end: "2025-12-31", values: {} }] };
    await store.saveFinancials([{ cik: 1, extracted }]);
    assert.deepEqual(log.filter((l) => l.endsWith("financials") && !l.startsWith("GET")), ["POST financials", "DELETE financials"]);
    log.length = 0;
    fail = true;
    await assert.rejects(store.saveFinancials([{ cik: 1, extracted }]));
    assert.ok(!log.includes("DELETE financials"));
    log.length = 0;
    fail = false;
    await store.saveFinancials([{ cik: 1, extracted: { periods: [] } }]);
    assert.ok(!log.includes("DELETE financials"));
  } finally {
    globalThis.fetch = original;
  }
});

test("no scheduled job deletes a company, its prices or its metrics", () => {
  const files = ["pipeline/run.mjs", "lib/market/store.js", "scripts/preread.mjs", "scripts/health-check.mjs",
    ...readdirSync("app/api", { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => `app/api/${f}`)];
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /from\("(companies|company_metrics|prices|moat_results|management_promises)"\)\s*\.delete/, f);
});
