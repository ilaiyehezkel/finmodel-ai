// Server-only: loads guidance and news excerpts for one company, with a
// cache per company per filing (and per day for news).
//
// Cache layers:
//   1. memory, per server instance
//   2. the guidance_excerpts table, only when SUPABASE_SECRET_KEY is set on
//      the server. Users can't read or write that table; only this module
//      (with the secret key) does, so nobody can plant fake "guidance".
// Missing keys just mean fewer sources: without SEC_USER_AGENT there are no
// filing excerpts, without FINNHUB_API_KEY (or { news: true }) no headlines. Every network call
// has a timeout, so a slow source never blocks the assumptions.

import { createClient } from "@supabase/supabase-js";
import { latestFilings, earningsExcerpt, periodicExcerpt, newsExcerpts, submissionsUrl } from "./guidance.js";

const TIMEOUT_MS = 8000;
const SUBMISSIONS_TTL_MS = 6 * 3600 * 1000;
const memory = new Map();
const FAILED = Symbol("failed");

// Resolves FAILED on timeout or error, so failures are never cached.
function withTimeout(promise, ms = TIMEOUT_MS) {
  return Promise.race([
    Promise.resolve(promise).catch(() => FAILED),
    new Promise((resolve) => setTimeout(() => resolve(FAILED), ms)),
  ]);
}

function makeGet(headers, hosts) {
  return async (url, as = "json") => {
    // Only the SEC (or Finnhub, for its key): headers carry the user agent or token.
    const u = new URL(url);
    if (u.protocol !== "https:" || !hosts.includes(u.hostname)) return FAILED;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers, signal: ctrl.signal });
      if (!res.ok) return null;
      return as === "json" ? res.json() : res.text();
    } finally {
      clearTimeout(t);
    }
  };
}

function adminClient(env) {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return null;
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Reads cached sources by key; loads and stores the missing ones.
async function cached(db, cik, items) {
  const out = new Map();
  const want = items.filter((i) => i);
  for (const i of want) if (memory.has(`${cik}:${i.key}`)) out.set(i.key, memory.get(`${cik}:${i.key}`));
  const missing = want.filter((i) => !out.has(i.key));
  if (db && missing.length) {
    const { data } = await db.from("guidance_excerpts").select("source_key, source").eq("cik", cik).in("source_key", missing.map((i) => i.key));
    for (const r of data || []) {
      out.set(r.source_key, r.source);
      memory.set(`${cik}:${r.source_key}`, r.source);
    }
  }
  const toLoad = want.filter((i) => !out.has(i.key));
  const loaded = await Promise.all(toLoad.map((i) => withTimeout(i.load())));
  const rows = [];
  toLoad.forEach((i, n) => {
    if (loaded[n] === FAILED) return;
    // Empty results are cached too, so a filing without guidance isn't re-read.
    const source = loaded[n] ?? { empty: true };
    out.set(i.key, source);
    memory.set(`${cik}:${i.key}`, source);
    rows.push({ cik, source_key: i.key, kind: i.kind, source });
  });
  if (db && rows.length) await db.from("guidance_excerpts").upsert(rows, { onConflict: "cik,source_key" });
  return want.map((i) => out.get(i.key)).filter((s) => s && !s.empty && Array.isArray(s.passages) && s.passages.length);
}

async function latestFilingsFor(cik, get) {
  const k = `subs:${cik}`;
  const hit = memory.get(k);
  if (hit && Date.now() - hit.at < SUBMISSIONS_TTL_MS) return hit.value;
  const subs = await withTimeout(get(submissionsUrl(cik), "json"));
  if (subs === FAILED || !subs) return { earnings: null, periodic: null };
  const value = latestFilings(subs);
  memory.set(k, { at: Date.now(), value });
  return value;
}

// [{ key, kind, title, url, filed, passages }] for the company, newest
// earnings release first, then the 10-K/10-Q, then headlines.
// Finnhub headlines only with { news: true }. Finnhub is for admin use only,
// so public pages (the assumptions route) never ask for them.
export async function loadGuidanceSources(c, env = process.env, { news = false } = {}) {
  const db = adminClient(env);
  const tasks = [];
  if (env.SEC_USER_AGENT) {
    const get = makeGet({ "User-Agent": env.SEC_USER_AGENT, "Accept-Encoding": "gzip, deflate" }, ["www.sec.gov", "data.sec.gov", "efts.sec.gov"]);
    tasks.push((async () => {
      const { earnings, periodic } = await latestFilingsFor(c.cik, get);
      // A timeout or error isn't cached, so the next request tries again.
      return cached(db, c.cik, [
        earnings && { key: earnings.accession, kind: "earnings", load: () => earningsExcerpt(c.cik, earnings, { get }) },
        periodic && { key: periodic.accession, kind: periodic.form, load: () => periodicExcerpt(c.cik, periodic, { get }) },
      ]);
    })());
  }
  if (news && env.FINNHUB_API_KEY) {
    const get = makeGet({ "X-Finnhub-Token": env.FINNHUB_API_KEY }, ["finnhub.io"]);
    const day = new Date().toISOString().slice(0, 10);
    tasks.push((async () => {
      const [bundle] = await cached(db, c.cik, [{
        key: `news:${day}`, kind: "news",
        load: async () => {
          const items = await newsExcerpts(c.ticker, { get, name: c.name });
          return items.length ? { kind: "news-bundle", passages: ["bundle"], items } : null;
        },
      }]);
      return bundle?.items || [];
    })());
  }
  const settled = await Promise.allSettled(tasks);
  return settled.flatMap((s) => (s.status === "fulfilled" && Array.isArray(s.value) ? s.value : []));
}
