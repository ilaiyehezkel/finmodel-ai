// Nightly pre-read: runs the management promise tracker and reads moat
// evidence for the largest companies by market cap, so users find results
// ready instead of waiting on AI.
//
//   node --env-file=.env.local scripts/preread.mjs [--limit=100] [--max-spend=1]
//        [--minutes=300] [--dry-run] [--sample=12]
//
// Largest first. A company not yet covered is read in full. Once covered,
// it's refreshed only when it files a new 10-K or 10-Q (the tracker) or a
// new 10-K (moat evidence); 8-Ks, proxies and FinModel's own updates don't
// bring it back. New reads and refreshes share the nightly cap: before each
// company its estimated cost is checked against what's left of --max-spend,
// and the night stops as soon as the next company would go over it. The
// run's hard cap (AI_RUN_CAP_USD) stops any call that would go over it.
// Background spend counts toward the $30 daily hard ceiling, not the users'
// $10 budget. Every other company works as usual: read the first time
// someone opens it, then saved.
//
// --dry-run: no AI. Checks which of the companies need a run, estimates the
// cost of a sample of them from their filings, and prints the total and how
// many nights it takes at --max-spend a night.

import { withoutHeld } from "../lib/market/held.js";
import { appendFileSync } from "node:fs";
import { adminClient, secGetter, trackerFilingList, estimateTracker, runTracker } from "../lib/valuation/promiseStore.js";
import { latestTenK, readMoatRow, estimateEvidence, runEvidence } from "../lib/valuation/moatStore.js";
import { PROMISES_RECHECK } from "../lib/valuation/promisesRecheck.js";
import { planNights, pickWithinBudget, trackerNeed, moatNeed, PREREAD_DEFAULTS } from "../lib/valuation/preread.js";

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? Number(a.split("=")[1]) : d; };
const LIMIT = opt("limit", PREREAD_DEFAULTS.limit);
const MAX_SPEND = opt("max-spend", PREREAD_DEFAULTS.maxSpend);
const MINUTES = opt("minutes", PREREAD_DEFAULTS.minutes);
const SAMPLE = opt("sample", 12);
const DRY = args.includes("--dry-run");

// Background work: its own hard cap, logged as pre-read spend.
process.env.AI_BACKGROUND = "1";
process.env.AI_RUN_CAP_USD = String(MAX_SPEND);

const db = adminClient();
if (!db) throw new Error("Supabase isn't configured.");
if (!process.env.SEC_USER_AGENT) throw new Error("SEC_USER_AGENT isn't set.");
const started = Date.now();
const log = (...a) => console.log(...a);
const usd = (v) => `$${v.toFixed(2)}`;

// The largest companies by market cap, with what the runs need.
async function topCompanies(n) {
  const { data: m, error } = await db.from("company_metrics").select("cik, market_cap").not("market_cap", "is", null).order("market_cap", { ascending: false }).limit(n);
  if (error) throw error;
  const ciks = m.map((r) => r.cik);
  const out = [];
  for (let i = 0; i < ciks.length; i += 200) {
    const { data, error: e } = await db.from("companies").select("cik, ticker, name, industry, sector, is_financial, fiscal_year_end").in("cik", ciks.slice(i, i + 200));
    if (e) throw e;
    out.push(...await withoutHeld(db, data));
  }
  const rank = new Map(ciks.map((c, i) => [c, i]));
  return out.sort((a, b) => rank.get(a.cik) - rank.get(b.cik));
}

// What one company needs: { tracker: bool, moat: bool }.
// What one company needs: { tracker, moat } each "new", "refresh" or null.
// A saved result of any version counts as covered.
async function needs(co) {
  const [{ data: saved }, tenK, row] = await Promise.all([
    db.from("management_promises").select("lastFiled:result->>lastFiled").eq("cik", co.cik).maybeSingle(),
    latestTenK(db, co.cik), readMoatRow(db, co.cik),
  ]);
  // Only covered companies need the filing list (to spot a new 10-K or 10-Q).
  // No tracker runs while its results are hidden to be rechecked.
  if (PROMISES_RECHECK) return { tracker: null, moat: moatNeed(row, tenK) };
  const filings = saved ? await trackerFilingList(co.cik, { get: secGetter(process.env.SEC_USER_AGENT) }) : [];
  return { tracker: trackerNeed(saved, filings), moat: moatNeed(row, tenK) };
}

// The SEC briefly refuses requests after sustained volume. Before each
// company: check it answers, waiting up to ~10 minutes, so a run never reads
// filings while refused (a run with missing filings would be saved as current).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAUSE_MS = 3000;
async function secReady(cik) {
  const get = secGetter(process.env.SEC_USER_AGENT);
  for (const wait of [0, 30_000, 60_000, 120_000, 180_000, 240_000]) {
    if (wait) { log(`  SEC not answering; waiting ${wait / 1000}s`); await sleep(wait); }
    if (await get(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, "0")}.json`)) return true;
  }
  return false;
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const companies = await topCompanies(LIMIT);
log(`${companies.length} largest companies by market cap; checking which need a run…`);
// One company at a time throughout: each SEC reader keeps its own pace
// (under the SEC's 10 requests a second), so parallel readers would add up.
const checked = await pool(companies, 1, async (co) => ({ co, ...(await needs(co).catch(() => ({ tracker: false, moat: false, error: true }))) }));
const todo = checked.filter((c) => c.tracker || c.moat);
const count = (k, v) => todo.filter((c) => c[k] === v).length;
log(`Need a run: ${todo.length} — tracker ${count("tracker", "new")} new, ${count("tracker", "refresh")} after a new 10-K or 10-Q; moat evidence ${count("moat", "new")} new, ${count("moat", "refresh")} after a new 10-K. Current: ${checked.length - todo.length - checked.filter((c) => c.error).length}; check failed (skipped tonight): ${checked.filter((c) => c.error).length}`);

// Cost of one company's run, from its filings (no AI). One at a time and
// retried once: the SEC limits how fast filings can be fetched. If it still
// fails, the measured average for a fresh run is used.
const retry = async (f, fallback) => { try { return await f(); } catch { await new Promise((r) => setTimeout(r, 2000)); try { return await f(); } catch (err) { if (process.env.PREREAD_DEBUG) console.log(`  estimate failed: ${err?.message}`); return fallback; } } };
async function estimate(c) {
  const t = c.tracker ? await retry(async () => (await estimateTracker(c.co, { db })).usd, PREREAD_DEFAULTS.fallback.tracker) : 0;
  const m = c.moat ? await retry(async () => (await estimateEvidence(c.co, { db })).usd, PREREAD_DEFAULTS.fallback.moat) : 0;
  return t + m;
}

if (DRY) {
  const step = Math.max(1, Math.floor(todo.length / Math.max(1, SAMPLE)));
  const sample = todo.filter((_, i) => i % step === 0).slice(0, SAMPLE);
  const costs = await pool(sample, 1, async (c) => { await sleep(PAUSE_MS); await secReady(c.co.cik); const v = await estimate(c); log(`  ${c.co.ticker}: ${c.tracker ? "tracker " : ""}${c.moat ? "moat " : ""}≈ ${usd(v)}`); return v; });
  const avg = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : 0;
  const plan = planNights(todo.length, avg, MAX_SPEND);
  log(`\nAverage per company (sample of ${costs.length}): ${usd(avg)}`);
  log(`Estimated total: ${usd(plan.total)} for ${todo.length} companies; at ${usd(MAX_SPEND)} a night: about ${plan.perNight} companies a night, ${plan.nights} night${plan.nights === 1 ? "" : "s"}.`);
  process.exit(0);
}

let spent = 0;
let done = 0;
let stopped = null;
const failures = [];
const queue = [...todo];
await pool([0], 1, async () => {
  while (queue.length && !stopped) {
    if ((Date.now() - started) / 60000 > MINUTES) { stopped = `time limit (${MINUTES} minutes)`; break; }
    const c = queue.shift();
    await sleep(PAUSE_MS);
    if (!(await secReady(c.co.cik))) { stopped = "the SEC stopped answering"; break; }
    const est = await estimate(c);
    if (!pickWithinBudget(spent, est, MAX_SPEND)) { stopped = `budget: ${usd(spent)} spent, next (${c.co.ticker}) estimated ${usd(est)} of ${usd(MAX_SPEND)}`; break; }
    spent += est; // reserved; corrected to the actual cost below
    let actual = 0;
    try {
      if (!(await secReady(c.co.cik))) { stopped = "the SEC stopped answering"; spent -= est; break; }
      if (c.tracker) actual += (await runTracker(c.co, { db })).cost?.usd ?? 0;
      if (c.moat) actual += (await runEvidence(c.co, { db })).cost?.usd ?? 0;
      done++;
      log(`${c.co.ticker}: ${c.tracker ? "tracker " : ""}${c.moat ? "moat " : ""}done, ${usd(actual)} (estimated ${usd(est)})`);
    } catch (err) {
      failures.push(`${c.co.ticker}: ${String(err?.message || err).slice(0, 120)}`);
      log(`${c.co.ticker}: failed — ${String(err?.message || err).slice(0, 120)}`);
      if (err?.name === "AIRunCap" || err?.code === "ai_unavailable" || /run cap|hard ceiling/i.test(String(err?.message))) stopped = `AI stopped: ${err.message}`;
    }
    spent += actual - est;
  }
});

const summary = [
  `Pre-read ${new Date().toISOString().slice(0, 10)}: ${done} of ${todo.length} companies that needed a run (top ${companies.length} by market cap).`,
  `Spent about ${usd(spent)} of ${usd(MAX_SPEND)} in ${Math.round((Date.now() - started) / 60000)} minutes.`,
  stopped ? `Stopped: ${stopped}. The rest go next night.` : "Every company that needed a run was done.",
  ...(failures.length ? [`Failed (${failures.length}):`, ...failures.map((f) => `- ${f}`)] : []),
].join("\n");
log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
