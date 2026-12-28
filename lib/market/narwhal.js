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

import { closeTime, nyDate, previousTradingDay } from "./tradingDays.js";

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
// After a request that timed out (it may have been billed), nothing is sent
// for this long: each such request keeps its cost counted against the cap.
export const PAUSE_AFTER_TIMEOUT_MS = 5 * 60 * 1000;
// A ticker Narwhal answered without a usable close, or doesn't have, isn't
// asked for again for this long, so reopening a page doesn't pay again.
export const NO_CLOSE_RETRY_MS = 30 * 60 * 1000;

// Free credit renews at 00:00 UTC on the first of each month.
export const usageMonth = (now = new Date()) => new Date(now).toISOString().slice(0, 7);

const MIC = { nasdaq: "XNAS", nyse: "XNYS" };

// Our ticker (BRK-B) on its exchange → Narwhal listing id (XNYS:BRK.B).
export function listingId(symbol, exchange) {
  const t = String(symbol).toUpperCase().replace(/[-/]/g, ".");
  const mic = MIC[String(exchange || "").toLowerCase()];
  return mic ? `${mic}:${t}` : t;
}

// Ids to try, in order. Narwhal answers a bare ticker when it names one US
// listing. It doesn't cover the Texas Stock Exchange (not among the 42
// exchanges in its docs, checked 2026-12-23), so a company listed there
// (Energy Transfer, Sunoco, Dillard's) is asked for by its bare ticker, then
// under the exchange it moved from. An id that isn't found is free, and a US
// ticker names one company on every US exchange.
export function listingIds(symbol, exchange, savedId = null) {
  const t = listingId(symbol, null);
  const first = listingId(symbol, exchange);
  const ids = first === t ? [t, `${MIC.nyse}:${t}`, `${MIC.nasdaq}:${t}`] : [first, t];
  return [...new Set(savedId ? [savedId, ...ids] : ids)];
}

// The previous trading day's close from a batch price item, or null when it
// can't be told apart from a live or extended-hours price.
//   • Market closed and the price is from an earlier day: that day's close.
//     (Narwhal's closed-market price matched the official close for all 200
//     companies in docs/price-source-test.md.)
//   • A session today (pre, open, post, or closed after today's session):
//     previous_close, dated the trading day before today.
//   • Before today's first trade (often the whole pre-market), the price is
//     the last trading day's close only when it's stamped exactly at that
//     day's closing time. Stamped later, it could be an after-hours price: null.
export function closeFromQuote(q, now = new Date()) {
  if (!q) return null;
  const price = Number(q.price);
  const prev = q.previous_close == null ? null : Number(q.previous_close);
  const today = nyDate(now);
  const day = q.timestamp ? nyDate(q.timestamp) : null;
  if (!day) return null;
  if (day < today) {
    if (q.market_session === "closed" && price > 0) return { close: price, date: day };
    const time = new Date(q.timestamp).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });
    if (price > 0 && day === previousTradingDay(today) && time === closeTime(day)) return { close: price, date: day };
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

// A key can only travel in a header as plain characters. One copied from a
// page that hides it (with dots in it) can't be sent at all, so every price
// request fails before it leaves the server (found 2026-12-28).
export const keyLooksBroken = (key) => !!key && !/^[\x21-\x7e]+$/.test(key);

// Why a request failed, for the server log: the status and Narwhal's own
// message, never the key.
const why = (body) => String(body?.error?.message ?? body?.message ?? body?.error ?? "").slice(0, 200);

export function createNarwhalClient({ apiKey, fetchImpl = fetch, sleep = realSleep, now = () => Date.now(), log = (m) => console.error(m) } = {}) {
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
        log(`Narwhal prices: status 429 ${why(body).split(apiKey).join("[key]")}`);
        const waitMs = Math.max(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000, window.resetAt - now() + 100);
        return { status: 429, prices: [], errors: [], costMicro: 0, balanceMicro: null, waitMs };
      }
      if (!res.ok) log(`Narwhal prices: status ${res.status} ${why(body).split(apiKey).join("[key]")}`);
      if (!res.ok) return { status: res.status, prices: [], errors: [], costMicro: 0, balanceMicro: null };
      return {
        status: res.status,
        prices: Array.isArray(body.prices) ? body.prices : [],
        errors: Array.isArray(body.errors) ? body.errors : [],
        costMicro: header("x-narwhal-cost"),
        balanceMicro: header("x-narwhal-balance"),
      };
    } catch {
      log(keyLooksBroken(apiKey) ? "Narwhal prices: the saved key has characters that can't be sent. Set NARWHAL_API_KEY again." : `Narwhal prices: ${ctrl?.signal.aborted ? "timed out" : "no answer"}`);
      // Timed out after sending: Narwhal may have answered and billed it.
      return { status: 0, prices: [], errors: [], costMicro: 0, balanceMicro: null, maybeBilled: !!ctrl?.signal.aborted };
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
  // Closes bought by this server, so one that couldn't be saved isn't bought
  // again on the next open.
  const bought = new Map();
  const noClose = new Map(); // symbol → don't ask again before (ms)
  let pausedUntil = 0;

  async function fetchMissing(list) {
    const month = usageMonth(now());
    const state = { overBudget: false, failed: false, failures: 0, billed: 0 };
    const chunks = [];
    for (let i = 0; i < list.length; i += BATCH_SIZE) chunks.push(list.slice(i, i + BATCH_SIZE));

    const runChunk = async (chunk, { busyRetry = true } = {}) => {
      if (state.overBudget) return;
      const reserved = chunk.length * PRICE_COST_MICRO;
      const ok = await store.reserve(month, reserved);
      if (ok !== true) {
        // false: the cap or the balance floor; null: the ledger couldn't be read.
        if (ok === false) state.overBudget = true;
        else { state.failed = true; state.failures = 2; }
        return;
      }
      const byId = new Map(chunk.map((r) => [r.ids[0], r]));
      let res = await client.batch([...byId.keys()]);
      // 404: none of the ids was found (free). Each is tried another way below.
      if (res.status === 404) res = { status: 200, prices: [], errors: [...byId.keys()].map((id) => ({ id, code: "not_found" })), costMicro: 0, balanceMicro: res.balanceMicro ?? null };
      if (res.status !== 200) {
        // A request that timed out may have been billed: its cost stays counted.
        await store.settle(month, { refundMicro: res.maybeBilled ? 0 : reserved, balanceMicro: res.balanceMicro, stop: res.status === 402 });
        if (res.maybeBilled) { pausedUntil = now().getTime() + PAUSE_AFTER_TIMEOUT_MS; state.failed = true; state.failures = 2; return; }
        if (res.status === 402) state.overBudget = true;
        else { state.failed = true; state.failures++; }
        return;
      }
      const billed = res.prices.length;
      const cost = res.costMicro ?? billed * PRICE_COST_MICRO;
      // Billed more than reserved (a price change at Narwhal): counted too,
      // and stopped for the month when that passes the cap.
      const over = cost > reserved ? await store.reserve(month, cost - reserved) : true;
      await store.settle(month, { refundMicro: Math.max(0, reserved - cost), prices: billed, balanceMicro: res.balanceMicro, stop: over === false });
      state.billed += billed;
      const fetchedAt = now().toISOString();
      const rows = [];
      for (const p of res.prices) {
        const r = byId.get(p.id) || [...byId.values()].find((x) => x.ids[0].split(":").pop() === String(p.id).split(":").pop());
        if (!r) continue;
        const c = p.currency && p.currency !== "USD" ? null : closeFromQuote(p, now());
        if (!c) { noClose.set(r.symbol, now().getTime() + NO_CLOSE_RETRY_MS); continue; }
        rows.push({ symbol: r.symbol, listing_id: String(p.id), close: c.close, close_date: c.date, fetched_at: fetchedAt });
      }
      for (const x of rows) bought.set(x.symbol, x);
      if (rows.length) await store.savePrices(rows);
      // Tried again (errors are free): an id that isn't found, under the
      // next id for that ticker (listingIds), and once, ids whose source was
      // busy, as they were.
      const again = res.errors.filter((e) => byId.has(e.id)).flatMap((e) => {
        const r = byId.get(e.id);
        if (e.code === "upstream_busy") return busyRetry ? [r] : [];
        if (e.code === "not_found" && r.ids.length > 1) return [{ ...r, ids: r.ids.slice(1) }];
        noClose.set(r.symbol, now().getTime() + NO_CLOSE_RETRY_MS);
        return [];
      });
      if (again.length) await runChunk(again, { busyRetry: false });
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
    // Saved prices that can't be read aren't bought again: nothing is fetched.
    let saved;
    try {
      saved = symbols.length ? await store.readPrices(symbols) : new Map();
    } catch {
      saved = null;
    }
    const out = new Map();
    const t = now().getTime();
    const missing = [];
    const newest = (s) => {
      const a = saved?.get(s);
      const b = bought.get(s);
      return a && b ? (Date.parse(b.fetched_at) > Date.parse(a.fetched_at) ? b : a) : a || b || null;
    };
    const show = (s, row) => out.set(s, { close: row.close, date: row.close_date, fetchedAt: row.fetched_at, fresh: t - Date.parse(row.fetched_at) < ttlMs });
    for (const s of symbols) {
      const row = newest(s);
      if (row) show(s, row);
      if ((!row || t - Date.parse(row.fetched_at) >= ttlMs) && !(noClose.get(s) > t)) {
        missing.push({ symbol: s, ids: listingIds(s, uniq.get(s).exchange, row?.listing_id) });
      }
    }
    if (saved === null || (missing.length && pausedUntil > t)) return { prices: out, overBudget: false, failed: true, billed: 0 };
    if (!missing.length) return { prices: out, overBudget: false, failed: false, billed: 0 };
    // Two loads of the same company at once share one fetch.
    const key = missing.map((m) => m.symbol).sort().join(",");
    if (!inflight.has(key)) inflight.set(key, fetchMissing(missing).finally(() => inflight.delete(key)));
    const state = await inflight.get(key);
    for (const m of missing) if (bought.has(m.symbol)) show(m.symbol, newest(m.symbol));
    return { prices: out, overBudget: state.overBudget, failed: state.failed, billed: state.billed };
  }

  return { get, now };
}
