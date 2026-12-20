// Second data source for checking SEC figures: financials.dev (free plan,
// 250 calls a day, 10 a minute). Server only; the key is read from the
// environment and never printed.
//
// Two calls per company, each saved (second_source_snapshots, migration
// 20261226000000_valuation_checks.sql) so it's made once:
//   ttm        GET /v2/companies/{ticker}/financials?period=ttm — the last twelve
//              months and the latest balance sheet. Saved per filing: the key
//              is FinModel's own period end + balance sheet date, so a new
//              10-Q or 10-K fetches again.
//   dividends  GET /v2/companies/{ticker}/dividends — ex-dates, declaration
//              dates and amounts. Saved per filing too, refetched after 3 days
//              (a dividend can be declared any day).
//
// Fails closed: without the key or the table (migration not applied), or past
// the daily cap, nothing is fetched and the check reports "not checked".
// financials.dev's terms: we may store copies to run the site, but may not
// pass the data on through our own API, feed or dataset, so only the
// comparison result ever leaves the server, never their figures.

import { createClient } from "@supabase/supabase-js";

export const FD_BASE = "https://api.financials.dev";
// Of the 250 free calls a day, leave 50 for scripts and manual checks.
export const DAILY_CALL_CAP = 200;
export const DIVIDENDS_TTL_MS = 3 * 24 * 3600 * 1000;
const TIMEOUT_MS = 6000;

const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// financials.dev looks tickers up with a dot for share classes (BRK.B).
export const fdTicker = (ticker) => String(ticker || "").toUpperCase().replace(/-/g, ".");

// The fields we compare, from the newest TTM row. Capex is negative there.
export function pickTtm(json) {
  const row = json?.data?.rows?.[0];
  if (!row) return null;
  const capex = num(row.capex);
  return {
    end: row.end ?? null,
    form: row.form ?? null,
    filed: row.filed ?? null,
    operating_cash_flow: num(row.operating_cash_flow),
    capex: capex === null ? null : Math.abs(capex),
    free_cash_flow: num(row.free_cash_flow),
    cash: num(row.cash),
    short_term_investments: num(row.short_term_investments),
    total_debt: num(row.total_debt),
    shares_outstanding: num(row.shares_outstanding),
    revenue: num(row.revenue),
    net_income: num(row.net_income),
  };
}

export function pickDividends(json) {
  const list = json?.data?.dividends;
  if (!Array.isArray(list)) return null;
  return list.slice(0, 12).map((d) => ({
    ex_date: d.ex_date ?? null,
    declaration_date: d.declaration_date ?? null,
    amount: num(d.amount),
    type: d.type ?? null,
    currency: d.currency ?? null,
  }));
}

// At most 10 calls in any 60 seconds (the free plan's limit): a call that
// would be the 11th waits for the oldest to leave the window.
export function createWindowLimiter({ max = 10, windowMs = 60000, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const stamps = [];
  let chain = Promise.resolve();
  return () => (chain = chain.then(async () => {
    while (stamps.length && now() - stamps[0] >= windowMs) stamps.shift();
    if (stamps.length >= max) {
      await sleep(windowMs - (now() - stamps[0]) + 50);
      stamps.shift();
    }
    stamps.push(now());
  }));
}

export function createFinancialsDevClient({ apiKey, fetchImpl = fetch, limiter = createWindowLimiter() } = {}) {
  if (!apiKey) return null;
  const get = async (path) => {
    await limiter();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${FD_BASE}${path}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: ctl.signal });
      const body = res.ok ? await res.json().catch(() => null) : null;
      return { status: res.status, body };
    } catch {
      return { status: 0, body: null };
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    ttm: (ticker) => get(`/v2/companies/${encodeURIComponent(fdTicker(ticker))}/financials?period=ttm&fields=all`),
    dividends: (ticker) => get(`/v2/companies/${encodeURIComponent(fdTicker(ticker))}/dividends`),
  };
}

// Saved answers in Supabase (service role).
export function createSnapshotStore(db) {
  return {
    async read(cik, kind, key) {
      const { data, error } = await db.from("second_source_snapshots").select("status, payload, fetched_at").eq("cik", cik).eq("kind", kind).eq("filing_key", key).maybeSingle();
      if (error) return { unavailable: true };
      return { row: data || null };
    },
    async save(row) {
      await db.from("second_source_snapshots").upsert(row, { onConflict: "cik,kind,filing_key" });
    },
    async callsToday(now = new Date()) {
      const day = new Date(now).toISOString().slice(0, 10);
      const { count, error } = await db.from("second_source_snapshots").select("cik", { count: "exact", head: true }).gte("fetched_at", `${day}T00:00:00Z`);
      return error ? null : count;
    },
  };
}

// { ttm, dividends, status } for one company. status: "ok", "partial",
// "not_checked" (no key, no table, cap reached, or financials.dev failed).
export function createSecondSource({ client, store, now = () => new Date() }) {
  async function one(c, kind, key, { ttlMs = null } = {}) {
    const saved = await store.read(c.cik, kind, key);
    if (saved.unavailable) return { state: "no_table" };
    const row = saved.row;
    const fresh = row && (ttlMs === null || now().getTime() - Date.parse(row.fetched_at) < ttlMs);
    if (fresh && row.status === 200) return { state: "ok", data: row.payload };
    // A saved failure (e.g. 404: financials.dev doesn't cover the company) isn't retried for this filing.
    if (fresh && row.status !== 200 && row.status !== 429 && row.status !== 0) return { state: "failed", status: row.status };
    if (!client) return { state: "no_key" };
    const used = await store.callsToday(now());
    if (used === null) return { state: "no_table" };
    if (used >= DAILY_CALL_CAP) return { state: "cap" };
    const res = await client[kind](c.ticker);
    const payload = res.status === 200 ? (kind === "ttm" ? pickTtm(res.body) : pickDividends(res.body)) : null;
    await store.save({ cik: c.cik, kind, filing_key: key, ticker: c.ticker, status: res.status, payload, fetched_at: now().toISOString() }).catch(() => {});
    if (res.status === 200 && payload) return { state: "ok", data: payload };
    return { state: res.status === 429 ? "cap" : "failed", status: res.status };
  }
  return {
    async get(c) {
      const key = `${c.m?.period_end ?? "?"}|${c.m?.balance_sheet_date ?? "?"}`;
      const ttm = await one(c, "ttm", key);
      const dividends = await one(c, "dividends", key, { ttlMs: DIVIDENDS_TTL_MS });
      return { ttm, dividends };
    },
  };
}

let shared;
// The shared second source for server routes, or null without the keys.
export function secondSourceService(env = process.env) {
  if (shared !== undefined) return shared;
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return (shared = null);
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  shared = createSecondSource({ client: createFinancialsDevClient({ apiKey: env.FINANCIALS_DEV_API_KEY }), store: createSnapshotStore(db) });
  return shared;
}
