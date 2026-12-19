// Narwhal API share prices for public pages (docs/market-data.md, "Public
// prices"). Server only.
//
// • Prices are fetched only when someone opens a company, with the batch
//   endpoint GET /v1/equities/prices?ids=… (up to 50 listing ids a request,
//   billed $0.002 for each id that returns a price; errors are free).
// • Only the previous trading day's close is used, never a live price
//   (closeFromQuote).
// • Saved: a company's own price for 1 day, peer prices for 30 days.
// • Hard stop: at most $9.50 of the $10 free monthly credit is used, and the
//   balance Narwhal reports is never taken below $0.50. Nothing here can buy
//   credit. Past the stop, saved prices are used with their dates.
//
// The API key goes in a header, never a URL, and is never logged.

import { nyDate, previousTradingDay } from "./tradingDays.js";

export const NARWHAL_BASE = "https://api.narwhalapi.com";
export const BATCH_SIZE = 50;
export const PRICE_COST_MICRO = 2000;          // $0.002 per price, in millionths of a dollar
export const MONTHLY_CAP_MICRO = 9_500_000;    // $9.50 of the $10 free credit
export const BALANCE_FLOOR_MICRO = 500_000;    // never take the reported balance below $0.50
export const OWN_TTL_MS = 24 * 3600 * 1000;    // a company's own price: 1 day
export const PEER_TTL_MS = 30 * 24 * 3600 * 1000; // peer prices: 30 days
const CONCURRENCY = 1; // one request at a time: the limit refills at about one a second
export const DEADLINE_MS = 20000; // per page load; the rest is fetched on the next open
const TIMEOUT_MS = 15000;

// Free credit renews at 00:00 UTC on the first of each month.
export const usageMonth = (now = new Date()) => new Date(now).toISOString().slice(0, 7);

const MIC = { nasdaq: "XNAS", nyse: "XNYS" };

// Our ticker (BRK-B) on its exchange → Narwhal listing id (XNYS:BRK.B).
export function listingId(symbol, exchange) {
  const t = String(symbol).toUpperCase().replace(/[-/]/g, ".");
  const mic = MIC[String(exchange || "").toLowerCase()];
  return mic ? `${mic}:${t}` : t;
}

// The previous trading day's close from a batch price item, or null when it
// can't be told apart from a live or extended-hours price.
//   • Market closed and the price is from an earlier day: that day's close.
//     (Narwhal's closed-market price matched the official close for all 200
//     companies in docs/price-source-test.md.)
//   • A session today (pre, open, post, or closed after today's session):
//     previous_close, dated the trading day before today.
//   • A pre/open/post session with no trade yet today: ambiguous, null.
export function closeFromQuote(q, now = new Date()) {
  if (!q) return null;
  const price = Number(q.price);
  const prev = q.previous_close == null ? null : Number(q.previous_close);
  const today = nyDate(now);
  const day = q.timestamp ? nyDate(q.timestamp) : null;
  if (!day) return null;
  if (day < today) {
    if (q.market_session === "closed" && price > 0) return { close: price, date: day };
    return null;
  }
  if (prev > 0) return { close: prev, date: previousTradingDay(today) };
  return null;
}

// One batch request. Returns { status, prices, errors, costMicro, balanceMicro }.
// Narwhal's limit on free credit (measured 2026-12-19): a burst of 8
// requests, refilled at about one a second. A refused request (429, free)
// pushes X-RateLimit-Reset further out, and Retry-After (1 second)
// understates the wait, so requests wait until the reset time once the
// window is used up, and a 429 waits for the reset before one retry. Waits
// longer than MAX_WAIT_MS give up (saved prices are used).
const MAX_WAIT_MS = 10000;
const RETRIES_429 = 3;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createNarwhalClient({ apiKey, fetchImpl = fetch, sleep = realSleep, now = () => Date.now() } = {}) {
  if (!apiKey) throw new Error("NARWHAL_API_KEY is not set.");
  const window = { remaining: null, resetAt: 0 };
  const waitForWindow = async () => {
    if (window.remaining != null && window.remaining <= 0 && window.resetAt > now()) {
      await sleep(Math.min(MAX_WAIT_MS, window.resetAt - now() + 100));
    }
  };
  const readWindow = (res) => {
    const g = (k) => res.headers?.get?.(k);
    const rem = g("x-ratelimit-short-remaining") ?? g("x-ratelimit-remaining");
    const reset = g("x-ratelimit-short-reset") ?? g("x-ratelimit-reset");
    if (rem != null && Number.isFinite(Number(rem))) window.remaining = Number(rem);
    const t = reset ? Date.parse(reset) : NaN;
    if (Number.isFinite(t)) window.resetAt = t;
  };

  async function once(url) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
    try {
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: ctrl?.signal, cache: "no-store" });
      readWindow(res);
      const header = (k) => {
        const v = res.headers?.get?.(k);
        return v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 1e6);
      };
      const body = await res.json().catch(() => ({}));
      if (res.status === 402) {
        return { status: 402, prices: [], errors: [], costMicro: 0, balanceMicro: Number.isFinite(body?.balance_micro) ? body.balance_micro : null };
      }
      if (res.status === 429) {
        const ra = Number(res.headers?.get?.("retry-after"));
        const waitMs = Math.max(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000, window.resetAt - now() + 100);
        return { status: 429, prices: [], errors: [], costMicro: 0, balanceMicro: null, waitMs };
      }
      if (!res.ok) return { status: res.status, prices: [], errors: [], costMicro: 0, balanceMicro: null };
      return {
        status: res.status,
        prices: Array.isArray(body.prices) ? body.prices : [],
        errors: Array.isArray(body.errors) ? body.errors : [],
        costMicro: header("x-narwhal-cost"),
        balanceMicro: header("x-narwhal-balance"),
      };
    } catch {
      return { status: 0, prices: [], errors: [], costMicro: 0, balanceMicro: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    async batch(ids) {
      const url = `${NARWHAL_BASE}/v1/equities/prices?ids=${ids.map(encodeURIComponent).join(",")}`;
      for (let attempt = 0; ; attempt++) {
        await waitForWindow();
        const res = await once(url);
        if (res.status !== 429 || attempt >= RETRIES_429 || res.waitMs > MAX_WAIT_MS) return res;
        window.remaining = 0;
        await sleep(res.waitMs);
      }
    },
  };
}

// In-memory store with the same interface as the database store
// (narwhalStore.js). Used by tests and the test script.
export function createMemoryStore() {
  const prices = new Map();
  const usage = new Map();
  const row = (month) => {
    if (!usage.has(month)) usage.set(month, { month, spent_micro: 0, prices: 0, requests: 0, balance_micro: null, stopped_at: null });
    return usage.get(month);
  };
  return {
    prices, usage,
    async readPrices(symbols) {
      return new Map(symbols.filter((s) => prices.has(s)).map((s) => [s, prices.get(s)]));
    },
    async savePrices(rows) {
      for (const r of rows) prices.set(r.symbol, { ...r });
    },
    async reserve(month, costMicro, { capMicro = MONTHLY_CAP_MICRO, floorMicro = BALANCE_FLOOR_MICRO } = {}) {
      const u = row(month);
      if (u.stopped_at) return false;
      if (u.spent_micro + costMicro > capMicro) return false;
      if (u.balance_micro != null && u.balance_micro - costMicro < floorMicro) return false;
      u.spent_micro += costMicro;
      u.requests += 1;
      if (u.balance_micro != null) u.balance_micro -= costMicro;
      return true;
    },
    async settle(month, { refundMicro = 0, prices: n = 0, balanceMicro = null, stop = false }) {
      const u = row(month);
      u.spent_micro = Math.max(0, u.spent_micro - refundMicro);
      u.prices += n;
      if (balanceMicro != null) u.balance_micro = balanceMicro;
      if (stop && !u.stopped_at) u.stopped_at = new Date().toISOString();
    },
    async usage(month) {
      return usage.get(month) || null;
    },
  };
}

// Saved prices plus fetches for the ones that are missing or too old.
//   requests: [{ symbol, exchange }]; symbol is our normalized ticker (BRK-B)
// → { prices: Map(symbol → { close, date, fetchedAt, fresh }), overBudget, failed, billed }
export function createPriceService({ client, store, now = () => new Date() }) {
  const inflight = new Map();

  async function fetchMissing(list, out) {
    const month = usageMonth(now());
    const state = { overBudget: false, failed: false, failures: 0, billed: 0 };
    const chunks = [];
    for (let i = 0; i < list.length; i += BATCH_SIZE) chunks.push(list.slice(i, i + BATCH_SIZE));

    const runChunk = async (chunk, { retry = true } = {}) => {
      if (state.overBudget) return;
      const reserved = chunk.length * PRICE_COST_MICRO;
      const ok = await store.reserve(month, reserved);
      if (ok !== true) {
        // false: the cap or the balance floor; null: the ledger couldn't be read.
        if (ok === false) state.overBudget = true;
        else { state.failed = true; state.failures = 2; }
        return;
      }
      const byId = new Map(chunk.map((r) => [r.id, r]));
      const res = await client.batch([...byId.keys()]);
      if (res.status !== 200) {
        await store.settle(month, { refundMicro: reserved, balanceMicro: res.balanceMicro, stop: res.status === 402 });
        if (res.status === 402) state.overBudget = true;
        else { state.failed = true; state.failures++; }
        return;
      }
      const billed = res.prices.length;
      const cost = res.costMicro ?? billed * PRICE_COST_MICRO;
      await store.settle(month, { refundMicro: Math.max(0, reserved - cost), prices: billed, balanceMicro: res.balanceMicro });
      state.billed += billed;
      const fetchedAt = now().toISOString();
      const rows = [];
      for (const p of res.prices) {
        const r = byId.get(p.id) || [...byId.values()].find((x) => x.id.split(":").pop() === String(p.id).split(":").pop());
        if (!r) continue;
        const c = closeFromQuote(p, now());
        if (!c) continue;
        rows.push({ symbol: r.symbol, listing_id: String(p.id), close: c.close, close_date: c.date, fetched_at: fetchedAt });
      }
      if (rows.length) await store.savePrices(rows);
      for (const x of rows) out.set(x.symbol, { close: x.close, date: x.close_date, fetchedAt, fresh: true });
      // Retried once (errors are free): an exchange-prefixed id that isn't
      // found, as a bare ticker (Narwhal accepts one when it names a single
      // US listing), and ids whose source was busy, as they were.
      if (retry) {
        const again = res.errors.filter((e) => byId.has(e.id)).flatMap((e) => {
          if (e.code === "not_found" && String(e.id).includes(":")) return [{ ...byId.get(e.id), id: String(e.id).split(":").pop() }];
          if (e.code === "upstream_busy") return [byId.get(e.id)];
          return [];
        });
        if (again.length) await runChunk(again, { retry: false });
      }
    };

    const started = now().getTime();
    for (let i = 0; i < chunks.length; i += CONCURRENCY) {
      // Past the time limit for one page load: stop; what's missing is
      // fetched the next time a page needs it.
      if (now().getTime() - started > DEADLINE_MS) { state.failed = true; break; }
      await Promise.all(chunks.slice(i, i + CONCURRENCY).map((c) => runChunk(c)));
      // Stop at the limit, or after two failed requests (saved prices are used).
      if (state.overBudget || state.failures >= 2) break;
    }
    return state;
  }

  async function get(requests, { ttlMs }) {
    const uniq = new Map();
    for (const r of requests) if (r?.symbol && !uniq.has(r.symbol)) uniq.set(r.symbol, r);
    const symbols = [...uniq.keys()];
    const saved = symbols.length ? await store.readPrices(symbols) : new Map();
    const out = new Map();
    const t = now().getTime();
    const missing = [];
    for (const s of symbols) {
      const row = saved.get(s);
      if (row) out.set(s, { close: row.close, date: row.close_date, fetchedAt: row.fetched_at, fresh: t - Date.parse(row.fetched_at) < ttlMs });
      if (!row || t - Date.parse(row.fetched_at) >= ttlMs) {
        missing.push({ symbol: s, id: row?.listing_id || listingId(s, uniq.get(s).exchange) });
      }
    }
    if (!missing.length) return { prices: out, overBudget: false, failed: false, billed: 0 };
    // Two loads of the same company at once share one fetch.
    const key = missing.map((m) => m.symbol).sort().join(",");
    if (!inflight.has(key)) inflight.set(key, fetchMissing(missing, new Map()).finally(() => inflight.delete(key)));
    const state = await inflight.get(key);
    const fresh = await store.readPrices(missing.map((m) => m.symbol));
    for (const [s, row] of fresh) {
      out.set(s, { close: row.close, date: row.close_date, fetchedAt: row.fetched_at, fresh: t - Date.parse(row.fetched_at) < ttlMs || Date.parse(row.fetched_at) >= t });
    }
    return { prices: out, overBudget: state.overBudget, failed: state.failed, billed: state.billed };
  }

  return { get };
}
