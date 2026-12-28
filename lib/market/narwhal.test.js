import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nyDate, isTradingDay, previousTradingDay, marketHolidays } from "./tradingDays.js";
import {
  listingId, closeFromQuote, createPriceService, createMemoryStore, createNarwhalClient, usageMonth,
  MONTHLY_CAP_MICRO, PRICE_COST_MICRO, OWN_TTL_MS, PEER_TTL_MS, BATCH_SIZE,
} from "./narwhal.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("trading days: weekends and NYSE holidays are skipped", () => {
  assert.equal(nyDate("2026-12-19T03:00:00Z"), "2026-12-18"); // 10pm in New York
  const h = marketHolidays(2026);
  for (const d of ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]) assert.ok(h.has(d), d);
  assert.ok(marketHolidays(2027).has("2027-12-24"), "Christmas on a Saturday is observed Friday");
  assert.ok(!marketHolidays(2022).has("2021-12-31"), "New Year's Day on a Saturday isn't moved");
  assert.equal(isTradingDay("2026-12-19"), false);
  assert.equal(previousTradingDay("2026-12-21"), "2026-12-18");
  assert.equal(previousTradingDay("2026-12-28"), "2026-12-24");
  assert.equal(previousTradingDay("2026-04-06"), "2026-04-02"); // Good Friday
});

test("listing ids: exchange code and dotted share class", () => {
  assert.equal(listingId("BRK-B", "NYSE"), "XNYS:BRK.B");
  assert.equal(listingId("GOOG", "Nasdaq"), "XNAS:GOOG");
  assert.equal(listingId("ABC", "OTC"), "ABC");
});

test("only the previous trading day's close is used, never a live price", () => {
  const sat = new Date("2026-12-19T15:00:00Z");
  // Weekend: the market is closed and the price is Friday's close.
  assert.deepEqual(closeFromQuote({ price: 282.49, previous_close: 280, market_session: "closed", timestamp: "2026-12-18T21:00:00Z" }, sat), { close: 282.49, date: "2026-12-18" });
  // During today's session: previous_close, dated the trading day before.
  const mon = new Date("2026-12-21T16:00:00Z");
  assert.deepEqual(closeFromQuote({ price: 290, previous_close: 282.49, market_session: "open", timestamp: "2026-12-21T15:59:00Z" }, mon), { close: 282.49, date: "2026-12-18" });
  for (const s of ["pre", "post"]) {
    assert.deepEqual(closeFromQuote({ price: 291, previous_close: 282.49, market_session: s, timestamp: "2026-12-21T12:00:00Z" }, mon), { close: 282.49, date: "2026-12-18" });
  }
  // Closed after today's session: still the previous trading day's close.
  const monNight = new Date("2026-12-22T02:00:00Z");
  assert.deepEqual(closeFromQuote({ price: 290, previous_close: 282.49, market_session: "closed", timestamp: "2026-12-22T00:59:00Z" }, monNight), { close: 282.49, date: "2026-12-18" });
  // No trade yet today during a session: can't tell, nothing used.
  assert.equal(closeFromQuote({ price: 290, previous_close: 280, market_session: "pre", timestamp: "2026-12-18T23:00:00Z" }, mon), null);
  // Before today's first trade, stamped exactly at the last close: that close.
  const pre = new Date("2026-12-28T13:50:00Z");
  assert.deepEqual(closeFromQuote({ price: "345.67", previous_close: "342.43", market_session: "pre", timestamp: "2026-12-24T18:00:00Z" }, pre), { close: 345.67, date: "2026-12-24" }, "Christmas Eve closes at 1 pm");
  assert.deepEqual(closeFromQuote({ price: 290, previous_close: 280, market_session: "pre", timestamp: "2026-12-18T21:00:00Z" }, mon), { close: 290, date: "2026-12-18" });
  // At 1 pm on a full day, or from an older day: can't tell.
  assert.equal(closeFromQuote({ price: 290, previous_close: 280, market_session: "pre", timestamp: "2026-12-18T18:00:00Z" }, mon), null);
  assert.equal(closeFromQuote({ price: 290, previous_close: 280, market_session: "pre", timestamp: "2026-12-17T21:00:00Z" }, mon), null);
  // No previous close known.
  assert.equal(closeFromQuote({ price: 290, market_session: "open", timestamp: "2026-12-21T15:59:00Z" }, mon), null);
});

const quote = (id, price = 10) => ({ id, price: price + 1, previous_close: price, market_session: "open", timestamp: "2026-12-21T15:00:00Z" });

function fakeClient({ balance = 10, status = 200, notFound = [] } = {}) {
  const calls = [];
  return {
    calls,
    async batch(ids) {
      calls.push(ids);
      if (status !== 200) return { status, prices: [], errors: [], costMicro: 0, balanceMicro: null };
      const prices = ids.filter((id) => !notFound.includes(id)).map((id) => quote(id.includes(":") ? id : `XNAS:${id}`));
      balance -= prices.length * 0.002;
      return { status, prices, errors: ids.filter((id) => notFound.includes(id)).map((id) => ({ id, code: "not_found" })), costMicro: prices.length * PRICE_COST_MICRO, balanceMicro: Math.round(balance * 1e6) };
    },
  };
}

const NOW = new Date("2026-12-21T16:00:00Z");

test("saved prices: a company's own for 1 day, peers for 7 days", async () => {
  const store = createMemoryStore();
  const old = (h) => new Date(NOW.getTime() - h * 3600000).toISOString();
  await store.savePrices([
    { symbol: "AAA", listing_id: "XNAS:AAA", close: 5, close_date: "2026-12-17", fetched_at: old(30) },
    { symbol: "BBB", listing_id: "XNAS:BBB", close: 6, close_date: "2026-12-18", fetched_at: old(3) },
  ]);
  const client = fakeClient();
  const svc = createPriceService({ client, store, now: () => NOW });
  const peers = await svc.get([{ symbol: "AAA", exchange: "Nasdaq" }, { symbol: "BBB", exchange: "Nasdaq" }], { ttlMs: PEER_TTL_MS });
  assert.equal(client.calls.length, 0, "30 hours old is fine for a peer");
  assert.equal(peers.prices.get("AAA").close, 5);
  const own = await svc.get([{ symbol: "AAA", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS });
  assert.deepEqual(client.calls, [["XNAS:AAA"]], "too old for the company's own price");
  assert.deepEqual(own.prices.get("AAA"), { close: 10, date: "2026-12-18", fetchedAt: NOW.toISOString(), fresh: true });
  assert.equal((await store.usage(usageMonth(NOW))).spent_micro, PRICE_COST_MICRO);
});

test("batch requests: at most 50 listing ids each, unknown ids retried as bare tickers for free", async () => {
  const store = createMemoryStore();
  const client = fakeClient({ notFound: ["XNYS:ZZZ"] });
  const svc = createPriceService({ client, store, now: () => NOW });
  const want = Array.from({ length: 120 }, (_, i) => ({ symbol: `T${i}`, exchange: "Nasdaq" }));
  want.push({ symbol: "ZZZ", exchange: "NYSE" });
  const res = await svc.get(want, { ttlMs: PEER_TTL_MS });
  assert.ok(client.calls.every((c) => c.length <= BATCH_SIZE));
  assert.ok(client.calls.some((c) => c.length === 1 && c[0] === "ZZZ"), "retried without the exchange");
  assert.equal(res.prices.size, 121);
  assert.equal(res.billed, 121);
  // Reserved per id, refunded for what wasn't billed: exactly 121 prices paid.
  assert.equal((await store.usage(usageMonth(NOW))).spent_micro, 121 * PRICE_COST_MICRO);
});

test("hard stop: never past $9.50 a month, never below a $0.50 balance; saved prices keep their dates", async () => {
  const store = createMemoryStore();
  const month = usageMonth(NOW);
  await store.savePrices([{ symbol: "OLD", listing_id: "XNAS:OLD", close: 7, close_date: "2026-11-28", fetched_at: "2026-11-29T00:00:00Z" }]);
  (await store.reserve(month, MONTHLY_CAP_MICRO - 3 * PRICE_COST_MICRO));
  const client = fakeClient();
  const svc = createPriceService({ client, store, now: () => NOW });
  const res = await svc.get([{ symbol: "OLD", exchange: "Nasdaq" }, ...["A", "B", "C", "D"].map((s) => ({ symbol: s, exchange: "Nasdaq" }))], { ttlMs: OWN_TTL_MS });
  assert.equal(client.calls.length, 0, "5 prices would pass the cap, so nothing is sent");
  assert.equal(res.overBudget, true);
  assert.deepEqual(res.prices.get("OLD"), { close: 7, date: "2026-11-28", fetchedAt: "2026-11-29T00:00:00Z", fresh: false });
  assert.ok((await store.usage(month)).spent_micro <= MONTHLY_CAP_MICRO);

  // The balance Narwhal reports is never taken below $0.50.
  const s2 = createMemoryStore();
  await s2.settle(month, { balanceMicro: 0 }); // creates the row
  await s2.reserve(month, 0);
  await s2.settle(month, { balanceMicro: 503_000 });
  const svc2 = createPriceService({ client: fakeClient({ balance: 0.503 }), store: s2, now: () => NOW });
  assert.equal((await svc2.get([{ symbol: "A", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS })).overBudget, false, "$0.503 - $0.002 ≥ $0.50");
  assert.equal((await svc2.get([{ symbol: "B", exchange: "Nasdaq" }, { symbol: "C", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS })).overBudget, true);

  // Out of credit (402): stopped for the rest of the month, nothing billed.
  const s3 = createMemoryStore();
  const c3 = fakeClient({ status: 402 });
  const svc3 = createPriceService({ client: c3, store: s3, now: () => NOW });
  assert.equal((await svc3.get([{ symbol: "A", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS })).overBudget, true);
  assert.equal((await s3.usage(month)).spent_micro, 0);
  await svc3.get([{ symbol: "B", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS });
  assert.equal(c3.calls.length, 1, "no request after the stop");
});

test("errors and an unreadable ledger never spend and are not reported as the monthly limit", async () => {
  const store = createMemoryStore();
  const svc = createPriceService({ client: fakeClient({ status: 500 }), store, now: () => NOW });
  const res = await svc.get([{ symbol: "A", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS });
  assert.equal(res.failed, true);
  assert.equal(res.overBudget, false);
  assert.equal((await store.usage(usageMonth(NOW))).spent_micro, 0);

  const broken = { ...createMemoryStore(), reserve: async () => null };
  const client = fakeClient();
  const r2 = await createPriceService({ client, store: broken, now: () => NOW }).get([{ symbol: "A", exchange: "Nasdaq" }], { ttlMs: OWN_TTL_MS });
  assert.equal(client.calls.length, 0, "fails closed");
  assert.equal(r2.failed, true);
  assert.equal(r2.overBudget, false);
});

test("client: key in a header only, cost and balance read from Narwhal's headers", async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, headers: new Map([["x-narwhal-cost", "0.004000"], ["x-narwhal-balance", "9.996000"]]), json: async () => ({ prices: [quote("XNAS:A")], errors: [] }) };
  };
  const res = await createNarwhalClient({ apiKey: "k-123", fetchImpl }).batch(["XNAS:A", "XNYS:BRK.B"]);
  assert.ok(!seen.url.includes("k-123"));
  assert.equal(seen.opts.headers.Authorization, "Bearer k-123");
  assert.match(seen.url, /\/v1\/equities\/prices\?ids=XNAS%3AA,XNYS%3ABRK\.B$/);
  assert.equal(res.costMicro, 4000);
  assert.equal(res.balanceMicro, 9_996_000);
});

test("nothing buys credit, and the migration keeps prices and usage server-only", () => {
  for (const f of ["./narwhal.js", "./narwhalStore.js"]) assert.doesNotMatch(read(f), /top_up|topup|top-up_url|\/billing|checkout/i, f);
  const sql = read("../../supabase/migrations/20261224000000_narwhal_prices.sql");
  for (const t of ["narwhal_prices", "narwhal_usage"]) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
    assert.match(sql, new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
    assert.doesNotMatch(sql, new RegExp(`create policy [^;]*on public\\.${t}`));
  }
  assert.match(sql, /spent_micro \+ p_cost <= p_cap/);
  assert.match(sql, /balance_micro - p_cost >= p_floor/);
});

test("rate limits: waits for the burst window, retries a 429 (free), then gives up", async () => {
  let t = 0;
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); t += ms; };
  const responses = [
    { status: 200, h: { "x-ratelimit-short-remaining": "0", "x-ratelimit-short-reset": new Date(2000).toISOString() } },
    { status: 429, h: { "retry-after": "1", "x-ratelimit-short-remaining": "0", "x-ratelimit-short-reset": new Date(5050).toISOString() } },
    { status: 200, h: { "x-ratelimit-short-remaining": "5" } },
  ];
  const fetchImpl = async () => {
    const r = responses.shift();
    return { ok: r.status === 200, status: r.status, headers: new Map(Object.entries(r.h)), json: async () => ({ prices: [quote("XNAS:A")], errors: [] }) };
  };
  const client = createNarwhalClient({ apiKey: "k", fetchImpl, sleep, now: () => t });
  assert.equal((await client.batch(["XNAS:A"])).status, 200);
  assert.equal((await client.batch(["XNAS:A"])).status, 200, "waited for the window, got a 429, retried");
  // Waits for the reset, not the 1-second Retry-After (which would be refused again).
  assert.deepEqual(waits, [2100, 3050]);
  const always429 = createNarwhalClient({ apiKey: "k", sleep, now: () => t, fetchImpl: async () => ({ ok: false, status: 429, headers: new Map([["retry-after", "1"]]), json: async () => ({}) }) });
  assert.equal((await always429.batch(["XNAS:A"])).status, 429);
});

test("a key that can't be sent, and a refused request, are logged without the key", async () => {
  const { keyLooksBroken } = await import("./narwhal.js");
  assert.equal(keyLooksBroken("nk_live_abc123"), false);
  assert.equal(keyLooksBroken("nk_live_\u2022\u2022\u2022\u2022"), true);
  assert.equal(keyLooksBroken(undefined), false);
  const said = [];
  const log = (m) => said.push(m);
  // The real fetch refuses such a header before anything is sent.
  const bad = createNarwhalClient({ apiKey: "nk_live_\u2022\u2022", log, fetchImpl: async (u, o) => { new Headers(o.headers); throw new Error("not reached"); } });
  assert.equal((await bad.batch(["XNAS:A"])).status, 0);
  const refused = createNarwhalClient({ apiKey: "secretkey", log, fetchImpl: async () => new Response(JSON.stringify({ error: { message: "bad key secretkey" } }), { status: 401 }) });
  assert.equal((await refused.batch(["XNAS:A"])).status, 401);
  assert.match(said[0], /characters that can't be sent/);
  assert.equal(said[1], "Narwhal prices: status 401 bad key [key]");
});
