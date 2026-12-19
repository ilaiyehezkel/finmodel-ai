// TEST ONLY: compare two free price sources (financials.dev, Narwhal API)
// against the Finnhub close we store. Nothing here is shown to users,
// nothing is saved to the database, and no AI is called.
//
//   node --env-file=.env.local scripts/price-source-test.mjs --dry-run
//   node --env-file=.env.local scripts/price-source-test.mjs --report=docs/price-source-test.md
//
// Keys (read from the environment, never printed): FINANCIALS_DEV_API_KEY,
// NARWHAL_API_KEY. Finnhub isn't called except for tickers we don't store
// (GOOG), with FINNHUB_API_KEY.
//
// Sample: 200 companies ranked by market value: 50 from the top 100, 50
// ranked 101-500, 50 ranked 501-1,500, 50 smaller, always including BRK.B,
// GOOGL, GOOG, an ADR and a BDC. Picked with a fixed seed so reruns match.
//
// financials.dev: GET /v2/companies/{ticker}/prices?start&end (daily bars),
//   1 call per company; the last bar's close and date. Free plan: 250 calls
//   a day, 10 a minute.
// Narwhal: GET /v1/equities/prices?ids=… (batch, up to 50 ids), billed one
//   call per id that returns a price ($2 per 1,000; $10 free a month). It
//   returns the latest price and its time, not a dated close.

import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (k) => {
  const a = args.find((x) => x === `--${k}` || x.startsWith(`--${k}=`));
  return a == null ? null : a.includes("=") ? a.split("=").slice(1).join("=") : true;
};
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Sample ───────────────────────────────────────────────────────

const GROUPS = [["Top 100", 1, 100], ["Ranked 101-500", 101, 500], ["Ranked 501-1,500", 501, 1500], ["Smaller (1,501+)", 1501, Infinity]];
const MUST = ["BRK-B", "GOOGL", "GOOG"];

// Deterministic shuffle (mulberry32).
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (list, n, r) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };

async function loadCompanies(db) {
  const page = async (table, cols) => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select(cols).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  };
  const [cos, metrics, prices] = await Promise.all([
    page("companies", "cik,ticker,name,exchange,sic,ads_ratio"),
    page("company_metrics", "cik,market_cap"),
    page("prices", "cik,price,price_time"),
  ]);
  const cap = new Map(metrics.map((m) => [m.cik, m.market_cap]));
  const px = new Map(prices.map((p) => [p.cik, p]));
  return cos.map((c) => ({ ...c, marketCap: cap.get(c.cik) ?? null, finnhub: px.get(c.cik) ?? null }))
    .sort((a, b) => (b.marketCap ?? -1) - (a.marketCap ?? -1))
    .map((c, i) => ({ ...c, rank: i + 1 }));
}

export function sample(companies, seed = 20261219) {
  const r = rng(seed);
  const groupOf = (rank) => GROUPS.find(([, lo, hi]) => rank >= lo && rank <= hi)[0];
  const forced = MUST.map((t) => companies.find((c) => c.ticker === t)).filter(Boolean);
  const adr = companies.find((c) => c.ads_ratio && c.rank > 100);
  // BDCs: by industry code when tagged, else well-known BDC tickers.
  const BDCS = ["ARCC", "MAIN", "OBDC", "FSK", "BXSL", "HTGC", "GBDC"];
  const bdc = companies.find((c) => String(c.sic) === "6726" && c.rank > 100) || BDCS.map((t) => companies.find((c) => c.ticker === t)).find(Boolean);
  if (bdc) bdc.isBdc = true;
  const fixed = [...forced, adr, bdc].filter(Boolean).map((c) => ({ ...c, why: c.ads_ratio ? "ADR" : c.isBdc ? "BDC" : "share class" }));
  const out = [];
  for (const [g, lo, hi] of GROUPS) {
    const mine = fixed.filter((c) => c.rank >= lo && c.rank <= hi);
    const pool = companies.filter((c) => c.rank >= lo && c.rank <= hi && !mine.includes(c) && !fixed.some((f) => f.cik === c.cik));
    out.push(...mine.map((c) => ({ ...c, group: g })), ...pick(pool, 50 - mine.length, r).map((c) => ({ ...c, group: g })));
  }
  return out;
}

// ── Sources ──────────────────────────────────────────────────────

const etDate = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const dotted = (t) => t.replace(/-/g, ".");

// financials.dev: one call per company; spaced for the 10-a-minute limit.
// A 503 (shared free capacity) isn't counted and is retried after
// Retry-After; a 404 after lookup is counted.
async function financialsDev(list, { start, end }) {
  const key = process.env.FINANCIALS_DEV_API_KEY;
  if (!key) throw new Error("FINANCIALS_DEV_API_KEY isn't set.");
  const out = new Map();
  let calls = 0;
  let last = 0;
  const get = async (id) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = last + 6500 - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const res = await fetch(`https://api.financials.dev/v2/companies/${encodeURIComponent(id)}/prices?start=${start}&end=${end}`, { headers: { Authorization: `Bearer ${key}` } });
      if (res.status === 503 || res.status === 429 && res.headers.get("retry-after")) {
        if (res.status === 429) { const b = await res.json().catch(() => ({})); if (/quota/i.test(JSON.stringify(b))) throw new Error("financials.dev daily quota reached"); }
        await sleep(1000 * Number(res.headers.get("retry-after") || 30));
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new Error(`financials.dev refused the key (${res.status})`);
      calls++;
      if (!res.ok) return { status: res.status };
      return { status: 200, body: await res.json() };
    }
    return { status: 503 };
  };
  for (const c of list) {
    const ids = /-/.test(c.ticker) ? [dotted(c.ticker), c.ticker] : [c.ticker];
    let r = null;
    let used = null;
    for (const id of ids) { r = await get(id); used = id; if (r.status === 200) break; }
    const bars = r?.body?.data?.bars || [];
    const b = bars[bars.length - 1];
    out.set(c.ticker, b ? { price: Number(b.close), date: b.date, id: used } : { error: r?.status === 200 ? "no bars" : `HTTP ${r?.status}`, id: used });
    process.stdout.write(".");
  }
  process.stdout.write("\n");
  return { out, calls };
}

// Narwhal: batch of up to 50 ids; billed one call per id that returns a
// price. Ids that don't resolve as bare tickers are retried with the
// exchange prefix (unresolved ids are free).
async function narwhal(list) {
  const key = process.env.NARWHAL_API_KEY;
  if (!key) throw new Error("NARWHAL_API_KEY isn't set.");
  const out = new Map();
  let requests = 0;
  let billed = 0;
  const batch = async (ids) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(`https://api.narwhalapi.com/v1/equities/prices?ids=${ids.map(encodeURIComponent).join(",")}`, { headers: { Authorization: `Bearer ${key}` } });
      requests++;
      if (res.status === 429) { await sleep(1000 * Number(res.headers.get("retry-after") || 20)); continue; }
      if (res.status === 402) throw new Error("Narwhal: out of credit");
      if (res.status === 401 || res.status === 403) throw new Error(`Narwhal refused the key (${res.status})`);
      if (!res.ok) return { prices: [], errors: ids.map((id) => ({ id, code: `HTTP ${res.status}` })) };
      const j = await res.json();
      billed += (j.prices || []).length;
      return j;
    }
    return { prices: [], errors: ids.map((id) => ({ id, code: "rate limited" })) };
  };
  const idOf = new Map(list.map((c) => [dotted(c.ticker), c]));
  const take = (j, map) => {
    for (const p of j.prices || []) {
      const c = map.get(p.id) || map.get(String(p.id).split(":").pop());
      if (c) out.set(c.ticker, { price: Number(p.price), previousClose: Number(p.previous_close), date: p.timestamp ? etDate(p.timestamp) : null, timestamp: p.timestamp, session: p.market_session, stale: p.stale, id: p.id });
    }
    return (j.errors || []).map((e) => ({ ...e, c: map.get(e.id) })).filter((e) => e.c);
  };
  const ids = [...idOf.keys()];
  const failed = [];
  for (let i = 0; i < ids.length; i += 50) { failed.push(...take(await batch(ids.slice(i, i + 50)), idOf)); await sleep(1500); }
  // Retry unresolved ids with the exchange prefix.
  const mic = (c) => (/nasdaq/i.test(c.exchange) ? "XNAS" : /nyse/i.test(c.exchange) ? "XNYS" : null);
  const retry = new Map(failed.filter((e) => e.code === "not_found" && mic(e.c)).map((e) => [`${mic(e.c)}:${dotted(e.c.ticker)}`, e.c]));
  const rids = [...retry.keys()];
  for (let i = 0; i < rids.length; i += 50) { take(await batch(rids.slice(i, i + 50)), retry); await sleep(1500); }
  for (const e of failed) if (!out.has(e.c.ticker)) out.set(e.c.ticker, { error: e.code });
  return { out, requests, billed };
}

// Finnhub for tickers we don't store (GOOG): one quote each.
async function finnhubQuote(ticker) {
  const key = process.env.FINNHUB_API_KEY;
  if (!key) return null;
  const res = await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(dotted(ticker))}`, { headers: { "X-Finnhub-Token": key } });
  if (!res.ok) return null;
  const q = await res.json();
  return q?.c > 0 && q?.t > 0 ? { price: q.c, price_time: new Date(q.t * 1000).toISOString() } : null;
}

// ── Stats ────────────────────────────────────────────────────────

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
// Trading days between two dates (weekends skipped; holidays not).
export function tradingDaysBetween(a, b) {
  if (!a || !b) return null;
  let n = 0;
  const d = new Date(`${a}T12:00:00Z`);
  const end = new Date(`${b}T12:00:00Z`);
  const step = d <= end ? 1 : -1;
  while (d.toISOString().slice(0, 10) !== end.toISOString().slice(0, 10)) {
    d.setUTCDate(d.getUTCDate() + step);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n += step;
  }
  return n;
}

const pct = (v, d = 2) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);

function summarize(rows, source) {
  const res = rows.map((r) => {
    const s = r[source];
    if (!s || s.error || !(s.price > 0)) return { ...r, covered: false, why: s?.error || "no price" };
    const fd = r.finnhub ? etDate(r.finnhub.price_time) : null;
    const lag = fd ? tradingDaysBetween(s.date, fd) : null; // > 0: older than Finnhub's day
    const age = lag == null ? "unknown" : lag <= 0 ? "same day" : lag === 1 ? "1 day older" : "older";
    const diff = r.finnhub && lag === 0 ? Math.abs(s.price - r.finnhub.price) / r.finnhub.price : null;
    return { ...r, covered: true, age, diff, srcPrice: s.price, srcDate: s.date };
  });
  return res;
}

function groupTable(res, groups) {
  const L = ["| Group | Covered | Same day | 1 day older | Older | Compared | Median diff | Worst diff |", "|---|---|---|---|---|---|---|---|"];
  for (const g of groups) {
    const t = g === "All" ? res : res.filter((r) => r.group === g);
    const cov = t.filter((r) => r.covered);
    const n = (a) => cov.filter((r) => r.age === a).length;
    const d = t.map((r) => r.diff).filter((v) => v != null).sort((a, b) => a - b);
    L.push(`| ${g} | ${pct(cov.length / t.length, 0)} (${cov.length}/${t.length}) | ${n("same day")} | ${n("1 day older")} | ${n("older")} | ${d.length} | ${pct(quantile(d, 0.5), 3)} | ${pct(d[d.length - 1] ?? null, 2)} |`);
  }
  return L;
}

// ── Main ─────────────────────────────────────────────────────────

async function main() {
  const { adminClient } = await import("../lib/valuation/promiseStore.js");
  const db = adminClient(process.env);
  if (!db) throw new Error("Supabase isn't configured.");
  const companies = await loadCompanies(db);
  const rows = sample(companies);
  // GOOG isn't in our database (we list GOOGL): add it to the top group.
  const goog = !rows.some((r) => r.ticker === "GOOG") ? { ticker: "GOOG", name: "Alphabet Inc. (Class C)", exchange: "Nasdaq", rank: null, group: "Top 100", why: "share class, not in our database", finnhub: null } : null;
  if (goog) { const i = rows.findIndex((r) => r.group === "Top 100" && !r.why); rows.splice(i, 1, goog); }
  log(`Sample: ${rows.length} companies. ${GROUPS.map(([g]) => `${g}: ${rows.filter((r) => r.group === g).length}`).join(", ")}`);
  log(`Fixed picks: ${rows.filter((r) => r.why).map((r) => `${r.ticker} (${r.why})`).join(", ")}`);
  const fdays = [...new Set(rows.map((r) => r.finnhub && etDate(r.finnhub.price_time)).filter(Boolean))];
  log(`Finnhub close dates in the sample: ${fdays.join(", ")}`);
  log(`Planned: financials.dev ${rows.length} calls (+1 for each share class tried twice), Narwhal ${Math.ceil(rows.length / 50)} batch requests billed per price returned (≈ $${(rows.length * 0.002).toFixed(2)})`);
  if (opt("dry-run")) return;

  if (goog) goog.finnhub = await finnhubQuote("GOOG");
  const end = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);

  log("Narwhal…");
  const nw = await narwhal(rows);
  log(`Narwhal: ${nw.requests} requests, ${nw.billed} prices billed`);
  log("financials.dev (10 calls a minute, about 22 minutes)…");
  const fd = await financialsDev(rows, { start, end });
  log(`financials.dev: ${fd.calls} counted calls`);

  for (const r of rows) { r.fdev = fd.out.get(r.ticker); r.narwhal = nw.out.get(r.ticker); }
  const groups = [...GROUPS.map(([g]) => g), "All"];
  const res = { fdev: summarize(rows, "fdev"), narwhal: summarize(rows, "narwhal") };

  const L = [];
  L.push("# Price source test: financials.dev and Narwhal API vs Finnhub", "");
  L.push("Test only. Nothing here is shown to users, nothing is saved, Finnhub stays the price source, and no AI was called.", "");
  L.push(`Run on ${new Date().toISOString().slice(0, 10)}. Finnhub close compared: the one stored in \`prices\` (${fdays.join(", ")}). A difference is only measured when the source's price is from the same trading day.`, "");
  L.push(`Sample: ${rows.length} companies by market value, 50 per group, with fixed picks ${rows.filter((r) => r.why).map((r) => `${r.ticker} (${r.why})`).join(", ")}.`, "");
  for (const [src, label, note] of [
    ["fdev", "financials.dev", "Daily bars (`/v2/companies/{ticker}/prices`): the last bar's close and date."],
    ["narwhal", "Narwhal API", "Batch latest price (`/v1/equities/prices`, 50 per request): the latest price and its time."],
  ]) {
    L.push(`## ${label}`, "", note, "", ...groupTable(res[src], groups), "");
    const sessions = {};
    if (src === "narwhal") { for (const r of rows) if (r.narwhal?.session) sessions[r.narwhal.session] = (sessions[r.narwhal.session] || 0) + 1; L.push(`Market session reported with the price: ${Object.entries(sessions).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.`, ""); }
    const worst = res[src].filter((r) => r.diff != null).sort((a, b) => b.diff - a.diff).slice(0, 10);
    L.push("10 largest differences:", "", "| Ticker | Group | Source | Date | Finnhub | Diff |", "|---|---|---|---|---|---|");
    for (const r of worst) L.push(`| ${r.ticker} | ${r.group} | ${r.srcPrice} | ${r.srcDate} | ${r.finnhub.price} | ${pct(r.diff, 2)} |`);
    const miss = res[src].filter((r) => !r.covered);
    L.push("", `Not covered (${miss.length}): ${miss.map((r) => `${r.ticker} (${r.why})`).join(", ") || "none"}.`, "");
    const fixed = rows.filter((r) => r.why).map((r) => res[src].find((x) => x.ticker === r.ticker));
    L.push("Fixed picks:", "", ...fixed.map((r) => `- ${r.ticker} (${r.why}): ${r.covered ? `${r.srcPrice} on ${r.srcDate}, ${r.age}${r.diff != null ? `, diff ${pct(r.diff, 2)}` : ""}` : `not covered (${r.why})`}`), "");
  }
  L.push("## Calls used", "");
  L.push(`- financials.dev: ${fd.calls} counted calls of the 250 free a day.`);
  L.push(`- Narwhal: ${nw.requests} batch requests, ${nw.billed} prices billed, about $${(nw.billed * 0.002).toFixed(2)} of the $10 free a month.`);
  L.push("", FINDINGS);
  const report = L.join("\n") + "\n";
  if (opt("report")) { writeFileSync(opt("report"), report); log(`Report written to ${opt("report")}`); }
  else log(report);
  writeFileSync(`${process.env.OUT_JSON || "/dev/null"}`, JSON.stringify({ rows: rows.map(({ cik, ticker, group, rank, finnhub, fdev, narwhal: n }) => ({ cik, ticker, group, rank, finnhub, fdev, narwhal: n })) }, null, 1));
}

// Written after the 2026-12-19 run (calls checked by hand: GOOG twice).
const FINDINGS = "## Share classes: financials.dev can't price GOOG\n\nfinancials.dev looks a ticker up as a company and returns that company's main listing. Asked for GOOG (Alphabet Class C), it returned the GOOGL bar (`listing.id: XNAS:GOOGL`, close 282.49) without any error; the GOOG close was 278.61. An exchange-prefixed id (`XNAS:GOOG`) is refused with 400. So for any company with two listed classes, only the main one can be priced, and asking for the other gives a wrong price silently. Narwhal takes listing ids (`XNAS:GOOG`, `XNYS:BRK.B`) and priced GOOG correctly. Our database stores one ticker per company, and the other 199 sample companies matched exactly, but the risk stays for any company where our ticker isn't the main class.\n\nThe other differences above 0.02% are penny stocks where the source rounds to 3 decimals and Finnhub to 4 (GYGY 0.23 vs 0.2325). They aren't real disagreements.\n\n## How many companies a day each free plan could cover\n\nModel: fetch a price the first time someone opens a company that day, save it, and reuse it for the rest of the day. Each newly opened company costs one call; repeat views cost nothing.\n\n| | financials.dev Free | Narwhal free credit |\n|---|---|---|\n| Allowance | 250 calls a day, 10 a minute | $10 a month = 5,000 prices, 50 requests a minute |\n| Distinct companies a day | up to 250 | about 160 (5,000 ÷ 31), more on some days if others are quiet |\n| Bursts | an 11th new company in one minute has to wait; free capacity is shared, so calls can get 503 at busy times | 50 a minute |\n| Refreshing all 4,075 every night | not possible (16 days of quota) | not possible ($8.15 a night, about $180 a month) |\n\nThis test used 200 financials.dev calls (plus 3 to check the GOOG result) and 200 Narwhal prices ($0.40).\n\n## What we'd have to do to show their prices publicly\n\n**financials.dev** (terms effective 2026-12-10):\n- Showing prices on our site is allowed on every plan, Free included, commercial use included.\n- No attribution is required. We may not present the data as coming officially from an exchange or as licensed from a particular provider.\n- We may store copies to run the site. No time limit is stated.\n- We may not resell it or pass it on through our own API, feed, bulk export or dataset. A user's own report (PDF, CSV) is fine.\n- Their terms say they hold no exchange licence and the original sources keep their rights; some uses (they name investment products) may need our own licences.\n\n**Narwhal API** (terms updated 2026-11-30):\n- Showing prices on our site is allowed, commercial use included.\n- On any day the account holds no paid credit (free credit only), every page that shows their data needs a visible link reading \"Data by Narwhal API\" to https://narwhalapi.com. With paid credit, no attribution is needed.\n- We may store a copy to run the site. No time limit is stated.\n- We may not resell it, run our own feed, API, export or dataset from it, or build a competing data product. Our backend may serve only our own site and must not let others fetch the data from it.\n- Their terms say source conditions apply on top and are listed on /methodology; that page sets none for stock prices and doesn't name the price provider. The stocks docs say prices are live for every account.\n\n## Recommendation\n\nNeither as a replacement for the nightly Finnhub refresh: neither free plan covers 4,075 companies a day.\n\nIf we add a price fetched when a company is opened, **Narwhal**:\n- It matched Finnhub exactly on every one of the 200 companies apart from penny-stock rounding, including GOOG, BRK.B, an ADR and a BDC.\n- It names listings exactly, so share classes are right; financials.dev silently returns the wrong class for GOOG.\n- Its batch endpoint (50 per request) suits a nightly refresh if we ever pay: about $180 a month at $2 per 1,000 prices. financials.dev Starter ($19 a month, 100,000 calls) would be cheaper for that, but only with a fix for share classes.\n- The cost on the free credit: the \"Data by Narwhal API\" link on every page that shows a price, and about 160 new companies a day.\n";

await main();
