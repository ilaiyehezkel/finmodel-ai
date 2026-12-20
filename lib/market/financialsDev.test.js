import test from "node:test";
import assert from "node:assert/strict";
import { fdTicker, pickTtm, pickDividends, createWindowLimiter, createSecondSource, DAILY_CALL_CAP } from "./financialsDev.js";

test("tickers use a dot for share classes; blanks stay blank, capex turns positive", () => {
  assert.equal(fdTicker("brk-b"), "BRK.B");
  const t = pickTtm({ data: { rows: [{ end: "2026-09-30", capex: -1563, total_debt: null, free_cash_flow: "-4192" }] } });
  assert.equal(t.capex, 1563);
  assert.equal(t.total_debt, null, "a blank is not zero");
  assert.equal(t.free_cash_flow, -4192);
  assert.equal(pickTtm({ data: { rows: [] } }), null);
  assert.deepEqual(pickDividends({ data: { dividends: [{ ex_date: "2026-11-24", amount: 30, type: "special" }] } })[0].type, "special");
});

test("limiter: at most 10 calls in any 60 seconds", async () => {
  let clock = 0;
  const stamps = [];
  const limit = createWindowLimiter({ max: 10, windowMs: 60000, now: () => clock, sleep: async (ms) => { clock += ms; } });
  for (let i = 0; i < 25; i++) { await limit(); stamps.push(clock); clock += 1000; }
  for (const s of stamps) assert.ok(stamps.filter((t) => t >= s && t < s + 60000).length <= 10);
  assert.ok(clock > 120000, "25 calls take more than two minutes");
});

function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async read(cik, kind, key) { return { row: rows.get(`${cik}|${kind}|${key}`) || null }; },
    async save(r) { rows.set(`${r.cik}|${r.kind}|${r.filing_key}`, r); },
    async callsToday() { return rows.size; },
  };
}
const co = { cik: 1, ticker: "TEST", m: { period_end: "2026-09-30", balance_sheet_date: "2026-09-30" } };

test("second source: fetched once per filing; a refusal for going too fast is retried, a 404 isn't", async () => {
  let calls = 0;
  const statuses = { ttm: [429, 200], dividends: [404] };
  const client = {
    async ttm() { calls++; const s = statuses.ttm.shift(); return { status: s, body: { data: { rows: [{ end: "2026-09-30", total_debt: 5 }] } } }; },
    async dividends() { calls++; return { status: statuses.dividends.shift() ?? 404, body: null }; },
  };
  const store = memoryStore();
  const src = createSecondSource({ client, store });
  const first = await src.get(co);
  assert.equal(first.ttm.state, "cap");
  assert.equal(first.dividends.state, "failed");
  const second = await src.get(co);
  assert.equal(second.ttm.state, "ok");
  assert.equal(second.ttm.data.total_debt, 5);
  assert.equal(second.dividends.state, "failed");
  assert.equal(calls, 3, "the 404 isn't fetched again for the same filing");
  await src.get(co);
  assert.equal(calls, 3, "saved: no further calls");
});

test("second source: nothing is fetched past the daily cap, or without a key", async () => {
  const store = { ...memoryStore(), callsToday: async () => DAILY_CALL_CAP };
  const src = createSecondSource({ client: { ttm: () => assert.fail("fetched"), dividends: () => assert.fail("fetched") }, store });
  assert.equal((await src.get(co)).ttm.state, "cap");
  assert.equal((await createSecondSource({ client: null, store: memoryStore() }).get(co)).ttm.state, "no_key");
});
