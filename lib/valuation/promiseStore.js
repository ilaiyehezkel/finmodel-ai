// Server-only: runs the management promise tracker for one company and
// caches the result until the company files something new.
//
// Steps (rules and prompts live in ./promises.js):
//   1. Read the company's filing list from the SEC and pick the last five
//      years of 10-K, 10-Q and earnings-release 8-K filings.
//   2. For each filing, keep short forward-looking and results passages.
//      Cached per filing in guidance_excerpts (service role only).
//   3. Haiku (task promise-filter) drops passages that aren't specific
//      promises; task promise-extract lists the promises (Haiku first,
//      Sonnet when over a fifth of its quotes fail validation). Cached per
//      filing, so a new filing costs only itself.
//   4. Every promise is validated in code (quotes word for word, numbers only
//      from quotes). Numeric promises on metrics we store are scored from
//      the financials table; the rest are checked against passages from
//      later filings (task promise-match, same escalation and validation;
//      results cached by their exact input).
//   3b. Proxy statements (DEF 14A): incentive pay goals and the results the
//      proxy reports (task promise-proxy), checked in code.
//   3c. Fewer than 8 measurable promises in five years: steps 1-3 again over
//      ten years; promises made before the five-year cutoff count half.
//      8-K Item 5.02 filings that name a new chief executive (read in code)
//      mark promises made under a previous CEO.
//   5. The result is stored in management_promises (service role only) with
//      the newest filing's accession number; a newer filing makes it stale.

import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { saveHistory } from "./datasetStore.js";
import { costOf } from "../claude.js";
import { aiCall, isAIUnavailable, isAIPaused } from "../ai/index.js";
import { TASKS, modelFor } from "../ai/config.js";
import {
  TRACKER_VERSION, correctedTracker, METRICS, OUTLOOK_ROW, submissionRows, submissionsUrl, submissionsPageUrl, needsOlderPages, trackerFilings,
  loadFilingText, filingPassages, resultPassages, archiveUrl, validatePromise, buildChains, latestReported, codeCheckable, scoreFromFinancials,
  tooEarly, evidenceCandidates, applyMatch, trackRecord, summaryLine, dcfGuidanceNotes, parseJsonReply, quoteInPassage,
  FILTER_SYSTEM, filterInput, EXTRACT_SYSTEM, extractInput, MATCH_SYSTEM, matchInput,
  explanationCandidates, applyExplanation, EXPLAIN_SYSTEM, explainInput,
  reconciliationBlocks, reconciliationExplanation, splitMultiYear, codeGuidance,
  isEventPromise, EVENT_SYSTEM, applyEvent, spreadExplanations, sizedExplanation, groupEvents, mergeByEvidence,
  MIN_MEASURABLE, EXTENDED_YEARS, TRACKER_YEARS, cutoffDate, isCeo8K, isInvestor8K, isEarnings8K, namesNewCeo, ceoAt, proxyPassages, PROXY_SYSTEM, proxyInput, proxyGoal,
  dataReason, groupCounts, filingText, ceoChange, splitRespectively, silentLaunch, restatedOnly, mergePrograms, programOutcome, eventUpdates, passageUnits,
} from "./promises.js";

// Models come from lib/ai/config.js (tasks promise-filter, promise-extract,
// promise-match, promise-explain).

const SEC_TIMEOUT_MS = 20000;
const AI_TIMEOUT_MS = 120000;     // one stalled AI call must not hang the run
const SEC_GAP_MS = 120;           // stay well under the SEC's 10 requests a second
const SUBMISSIONS_TTL_MS = 3 * 3600 * 1000;
// Per-filing cache keys: forward passages and extraction (v1, unchanged so
// cached extraction stays valid), results passages (r2).
const V = "v2";   // v2: growth and strategy goals, investor day and proxy filings
const RV = "r2";
// Earnings releases' GAAP to non-GAAP reconciliation tables (c1).
const CV = "c1";
// Proxy passages and goals (q1); CEO change 8-Ks (ceo1).
const QV = "q1";
const UV = "1";   // units stated where each forward passage sits
const CEOV = "ceo5";   // 5: the date the new CEO takes over
// AI matching answers, one per promise and its evidence (m1).
const MV = "m1";
const memory = new Map();

// ── Plumbing ────────────────────────────────────────────────────

export function adminClient(env = process.env) {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return null;
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Server fetches only ever go to the SEC: the URL is built in code from a
// CIK and accession number, and this check makes sure of it.
export const SEC_HOSTS = new Set(["www.sec.gov", "data.sec.gov", "efts.sec.gov"]);
export function assertHost(url, hosts) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !hosts.has(u.hostname)) throw new Error(`Refusing to fetch ${u.protocol}//${u.hostname}`);
}
export function secGetter(userAgent) {
  let next = 0;
  return async (url, as = "json") => {
    assertHost(url, SEC_HOSTS);
    const wait = Math.max(0, next - Date.now());
    next = Math.max(Date.now(), next) + SEC_GAP_MS;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), SEC_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers: { "User-Agent": userAgent, "Accept-Encoding": "gzip, deflate" }, signal: ctrl.signal });
      if (!res.ok) return null;
      return as === "json" ? await res.json() : await res.text();
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };
}

export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// Records every AI call's tokens and cost.
export function costMeter() {
  const calls = [];
  const failed = [];
  return {
    calls,
    failed,
    escalations: 0,
    fail(step) { failed.push(step); },
    add(step, model, usage) { calls.push({ step, model, input: usage.input_tokens || 0, output: usage.output_tokens || 0, usd: costOf(model, usage) }); },
    total() {
      const by = {};
      for (const c of calls) {
        const b = (by[c.step] ||= { step: c.step, model: c.model, calls: 0, input: 0, output: 0, usd: 0 });
        b.calls++; b.input += c.input; b.output += c.output; b.usd += c.usd;
      }
      return { usd: calls.reduce((a, c) => a + c.usd, 0), steps: Object.values(by), escalations: this.escalations };
    },
  };
}

const schema = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const nullable = (type, values) => ({ anyOf: [values ? { type, enum: values } : { type }, { type: "null" }] });

const FILTER_SCHEMA = schema({ keep: { type: "array", items: { type: "string" } } });
const PROXY_SCHEMA = schema({
  goals: {
    type: "array",
    items: schema({
      passage: { type: "string" }, quote: { type: "string" },
      metric: { type: "string", enum: Object.keys(METRICS) },
      target_text: nullable("string"), actual_text: nullable("string"),
      unit: nullable("string", ["usd", "usd_per_share", "percent", "count"]),
      year: { type: "integer" },
    }),
  },
});
const EXTRACT_SCHEMA = schema({
  promises: {
    type: "array",
    items: schema({
      passage: { type: "string" },
      quote: { type: "string" },
      metric: { type: "string", enum: Object.keys(METRICS) },
      measurable: { type: "boolean" },
      target_text: nullable("string"),
      comparison: nullable("string", ["range", "point", "at_least", "at_most"]),
      unit: nullable("string", ["usd", "usd_per_share", "percent", "count"]),
      basis: { type: "string", enum: ["reported", "adjusted"] },
      period: schema({ kind: { type: "string", enum: ["quarter", "year", "multi_year", "date", "none"] }, ends: nullable("string") }),
    }),
  },
});
const MATCH_SCHEMA = schema({
  results: {
    type: "array",
    items: schema({
      id: { type: "string" },
      evidence: { type: "array", items: schema({ ref: { type: "string" }, quote: { type: "string" } }) },
      actual_text: nullable("string"),
      verdict: { type: "string", enum: ["kept", "partly", "missed", "none"] },
    }),
  },
});

const EVENT_SCHEMA = schema({
  results: {
    type: "array",
    items: schema({
      id: { type: "string" },
      evidence: { type: "array", items: schema({ ref: { type: "string" }, quote: { type: "string" } }) },
      happened: { type: "string", enum: ["yes", "no", "unclear"] },
      date_text: nullable("string"),
      scale: { type: "string", enum: ["full", "pilot", "partial", "unclear"] },
      scale_text: nullable("string"),
      full_date_text: nullable("string"),
    }),
  },
});

const EXPLAIN_SCHEMA = schema({
  results: { type: "array", items: schema({ id: { type: "string" }, ref: nullable("string"), quote: nullable("string") }) },
});

// One AI call returning parsed JSON. `check(json)` → true when the answer
// passes our checks; escalating tasks retry once on Sonnet when it doesn't.
// Errors resolve to null (that step's output is missing and the run is
// marked incomplete), except a spending limit or a spent daily budget, which
// stop the run.
async function askJson(meter, step, task, { system, text, format, check, cache = false, db }) {
  try {
    const r = await aiCall(task, {
      system, messages: [{ role: "user", content: text }], format, cache, db, timeoutMs: AI_TIMEOUT_MS,
      validate: (t) => { const j = parseJsonReply(t); return !!j && (!check || check(j)); },
    });
    for (const c of r.calls) meter.add(step, c.model, c.usage);
    if (r.escalated) meter.escalations++;
    return parseJsonReply(r.text);
  } catch (err) {
    if (isAIUnavailable(err) || isAIPaused(err)) throw err;
    meter.fail?.(step);
    return null;
  }
}

// Escalation checks: more than a fifth of the quotes failing word-for-word
// validation means the answer isn't good enough.
const MAX_BAD_SHARE = 0.2;
const mostlyValid = (good, total) => total === 0 || (total - good) / total <= MAX_BAD_SHARE;

export function extractionPasses(json, filings) {
  if (!Array.isArray(json?.promises)) return false;
  const good = json.promises.filter((p) => validatePromise(p, filings)).length;
  return mostlyValid(good, json.promises.length);
}

export function quotesPass(json, batch, candidatesOf = (x) => x.cands) {
  if (!Array.isArray(json?.results)) return false;
  const refs = new Map(batch.flatMap((x) => candidatesOf(x)).map((c) => [c.ref, c.text]));
  let total = 0;
  let good = 0;
  for (const r of json.results) {
    const quotes = Array.isArray(r?.evidence) ? r.evidence : r?.quote ? [{ ref: r.ref, quote: r.quote }] : [];
    for (const e of quotes) {
      total++;
      const text = refs.get(String(e?.ref || ""));
      const q = String(e?.quote || "").trim().replace(/^["“]+|["”]+$/g, "");
      if (text && quoteInPassage(q, text)) good++;
    }
  }
  return mostlyValid(good, total);
}

// Thrown when AI calls failed: the result would be incomplete (promises
// missing or wrongly "can't verify"), so it is neither returned nor saved.
export class TrackerIncomplete extends Error {
  constructor(steps) {
    super(`AI calls failed (${[...new Set(steps)].join(", ")}); nothing was saved.`);
    this.name = "TrackerIncomplete";
    this.steps = steps;
  }
}

// The cache key of one promise's matching answer: the instructions, the
// promise and its evidence passages, and nothing else.
export const matchKey = (system, x) => `pm${MV}:${createHash("sha256").update(`${system}\n${matchInput([{ ...x, p: { ...x.p, key: "p1" } }])}`).digest("hex").slice(0, 40)}`;

// ── Cache tables ────────────────────────────────────────────────

export async function readExcerpts(db, cik, keys) {
  const out = new Map();
  const missing = [];
  for (const k of keys) {
    const hit = memory.get(`${cik}:${k}`);
    if (hit) out.set(k, hit); else missing.push(k);
  }
  if (db && missing.length) {
    for (let i = 0; i < missing.length; i += 100) {
      const { data } = await db.from("guidance_excerpts").select("source_key, source").eq("cik", cik).in("source_key", missing.slice(i, i + 100));
      for (const r of data || []) { out.set(r.source_key, r.source); memory.set(`${cik}:${r.source_key}`, r.source); }
    }
  }
  return out;
}

export async function writeExcerpts(db, cik, rows) {
  for (const r of rows) memory.set(`${cik}:${r.source_key}`, r.source);
  if (db && rows.length) await db.from("guidance_excerpts").upsert(rows.map((r) => ({ cik, ...r })), { onConflict: "cik,source_key" });
}

// The cached result for a company, or null. Never throws.
export async function readCachedResult(cik, { db = adminClient() } = {}) {
  const hit = memory.get(`result:${cik}`);
  if (hit) return hit;
  if (!db) return null;
  const { data, error } = await db.from("management_promises").select("result").eq("cik", cik).maybeSingle();
  if (error || !data?.result || data.result.version !== TRACKER_VERSION) return null;
  const result = correctedTracker(data.result);
  memory.set(`result:${cik}`, result);
  return result;
}

async function writeResult(db, result) {
  memory.set(`result:${result.cik}`, result);
  if (!db) return;
  // History first: every run is kept (tracker_runs and friends). A missing
  // table (migration not applied yet) is logged, never fatal.
  await saveHistory(db, result).catch((e) => console.warn(`tracker history not saved: ${e.message}`));
  await db.from("management_promises").upsert({
    cik: result.cik, ticker: result.ticker, latest_accession: result.latestAccession,
    result, cost_usd: result.cost?.usd ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: "cik" });
}

// ── SEC filing list ─────────────────────────────────────────────

// Every submission row back to `years` ago (cached a few hours).
async function submissionsSince(cik, { get, now, years }) {
  const k = `subs:${cik}:${years}`;
  const hit = memory.get(k);
  if (hit && Date.now() - hit.at < SUBMISSIONS_TTL_MS) return hit.value;
  const subs = await get(submissionsUrl(cik), "json");
  if (!subs) throw new Error("Couldn't read the company's filing list from the SEC.");
  const rows = submissionRows(subs.filings?.recent);
  for (const name of needsOlderPages(subs, { now, years })) {
    const page = await get(submissionsPageUrl(name), "json");
    rows.push(...submissionRows(page));
  }
  memory.set(k, { at: Date.now(), value: rows });
  return rows;
}

export async function trackerFilingList(cik, { get, now = new Date(), years = TRACKER_YEARS }) {
  return trackerFilings(await submissionsSince(cik, { get, now, years }), { now, years });
}

// 8-K Item 5.02 filings that name a new chief executive: [{ filed, url }].
// Read in code, cached per filing.
export async function ceoChanges(cik, { get, now = new Date(), years = EXTENDED_YEARS, db }) {
  const from = cutoffDate(now, years);
  const rows = (await submissionsSince(cik, { get, now, years })).filter((r) => isCeo8K(r) && r.filed >= from);
  const keys = rows.map((r) => `${CEOV}:${r.accession}`);
  const cached = await readExcerpts(db, cik, keys);
  const fresh = [];
  await pool(rows.filter((r, i) => !cached.has(keys[i])), 3, async (r) => {
    const base = archiveUrl(cik, r.accession);
    const main = await get(`${base}/${r.primaryDocument}`, "text");
    if (main == null) return;
    let change = ceoChange(filingText(main));
    if (!change) {
      // The announcement is sometimes only in the press release exhibit.
      const index = await get(`${base}/index.json`, "json");
      const ex = (index?.directory?.item || []).find((i) => /ex-?99/i.test(i.name) && /\.html?$/i.test(i.name));
      if (ex) change = ceoChange(filingText(await get(`${base}/${ex.name}`, "text")));
    }
    fresh.push({ source_key: `${CEOV}:${r.accession}`, kind: "promise-ceo", source: { ceo: !!change, effective: change?.effective || null, filed: r.filed, url: `${base}/${r.primaryDocument}` } });
  });
  await writeExcerpts(db, cik, fresh);
  for (const r of fresh) cached.set(r.source_key, r.source);
  // One entry per change: filings repeating the same start date are one.
  const out = new Map();
  for (const x of keys.map((k) => cached.get(k)).filter((c) => c?.ceo)) {
    const effective = x.effective || x.filed;
    const prev = out.get(effective);
    if (!prev || x.filed < prev.filed) out.set(effective, { effective, filed: x.filed, url: x.url });
  }
  return [...out.values()].sort((a, b) => (a.effective < b.effective ? -1 : 1));
}

// The newest filing the tracker reads; a cached result made before it is
// stale. Investor presentations and letters (frequent, mostly not read)
// don't count.
export async function latestTrackerAccession(cik, env = process.env) {
  if (!env.SEC_USER_AGENT) return null;
  try {
    const list = await trackerFilingList(cik, { get: secGetter(env.SEC_USER_AGENT) });
    return list.find((f) => !isInvestor8K(f))?.accession || null;
  } catch {
    return null;
  }
}

// Rough AI cost of a run before it starts, from the filings not yet read
// with the current prompts: filter and extraction per filing, the proxy read
// per proxy statement, and matching and one-time checks per company (from
// logged per-call costs, with room for retries on the stronger model).
// Measured from logged runs (ai_calls): filtering and extraction cost about
// $0.0005 a filing (TSLA: 65 filings, $0.028), proxies about the same, and
// matching plus explanations about $0.035 a company (TSLA $0.035, KO $0.034).
// Fresh runs: TSLA $0.065 (this formula: $0.067), AAPL ten years $0.045 ($0.060).
export const TRACKER_ESTIMATE = { perFiling: 0.0005, perProxy: 0.0005, perCompany: 0.035 };
export async function estimateTracker(company, { env = process.env, db = adminClient(env), now = new Date(), years = TRACKER_YEARS } = {}) {
  const get = secGetter(env.SEC_USER_AGENT);
  const list = await trackerFilingList(company.cik, { get, now, years });
  const keys = list.map((f) => `px${V}:${f.accession}`);
  const cached = await readExcerpts(db, company.cik, keys);
  const todo = list.filter((f, i) => !cached.has(keys[i]) && !isInvestor8K(f));
  const investor = list.filter((f, i) => !cached.has(keys[i]) && isInvestor8K(f)).length;
  const proxies = todo.filter((f) => f.form === "DEF 14A").length;
  // Most investor 8-Ks are not presentations or letters and cost nothing.
  const usd = (todo.length - proxies + investor * 0.2) * TRACKER_ESTIMATE.perFiling + proxies * TRACKER_ESTIMATE.perProxy + TRACKER_ESTIMATE.perCompany;
  return { usd, filings: list.length, toRead: todo.length, investor, proxies };
}

// ── Financial data ──────────────────────────────────────────────

const SRC_COL = {
  revenue: "revenue", revenue_growth: "revenue", gross_margin: "gross_profit", operating_margin: "operating_income",
  operating_income: "operating_income", net_income: "net_income", eps: "eps_diluted", eps_growth: "eps_diluted",
  capex: "capex", buybacks: "share_repurchases", total_debt: "total_debt", debt_reduction: "total_debt",
};

async function loadFinancials(reader, cik) {
  const { data, error } = await reader.from("financials").select("*").eq("cik", cik).in("period_type", ["FY", "Q"]).order("period_end", { ascending: false }).limit(200);
  if (error) throw error;
  const rows = data || [];
  const ids = [...new Set(rows.flatMap((r) => Object.values(SRC_COL).map((c) => r[`${c}_src`])).filter(Boolean))];
  const acc = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: fl } = await reader.from("filings").select("id, accession, filed").in("id", ids.slice(i, i + 200));
    for (const f of fl || []) acc.set(f.id, f);
  }
  const srcUrl = (row, metric) => {
    const a = acc.get(row[`${SRC_COL[metric]}_src`])?.accession;
    return a ? `${archiveUrl(cik, a)}/` : null;
  };
  // When the filing behind the figure was public (for point-in-time scores).
  const srcFiled = (row, metric) => acc.get(row[`${SRC_COL[metric]}_src`])?.filed || null;
  return { rows, srcUrl, srcFiled };
}

// ── The run ─────────────────────────────────────────────────────

const FILTER_BATCH = 60;            // sentences per filter call
const EXTRACT_CHARS = 6000;         // passage characters per extraction call (larger batches skip promises)
const MATCH_BATCH = 8;              // promises per matching call
const MAX_MATCHED = 120;

// Runs the tracker for one company. `company`: { cik, ticker, name,
// fiscal_year_end }. `reader`: a Supabase client that can read financials
// (defaults to the service role). Returns the result object; throws when the
// SEC filing list can't be read or an AI call failed.
//   legacyEvidence: check results against the old, smaller results passages
//     (for measuring coverage; never saved). save: false skips storing.
// `maxYears: 5` never extends the look-back to ten years.
// The progress line while filings are read: the newest annual report by
// name, or how many filings.
export function readingText(list) {
  if (!list.length) return "Using filings read before";
  const tenK = list.filter((f) => /^10-K/.test(f.form)).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0];
  const year = tenK ? String(tenK.reportDate || tenK.filed || "").slice(0, 4) : "";
  if (tenK && year) return list.length === 1 ? `Reading the fiscal ${year} annual report` : `Reading the fiscal ${year} annual report and ${list.length - 1} other filing${list.length === 2 ? "" : "s"}`;
  return `Reading ${list.length} new filing${list.length === 1 ? "" : "s"}`;
}

export async function runTracker(company, { env = process.env, db = adminClient(env), reader = db, now = new Date(), log = () => {}, progress = () => {}, legacyEvidence = false, save = !legacyEvidence, maxYears = EXTENDED_YEARS } = {}) {
  if (!env.SEC_USER_AGENT) throw new Error("SEC access is not configured.");
  if (!env.ANTHROPIC_API_KEY) throw new Error("AI access is not configured.");
  const cik = company.cik;
  const get = secGetter(env.SEC_USER_AGENT);
  const meter = costMeter();
  const started = Date.now();

  // Steps 1-3 over one list of filings: { filings, promises, proxyGoals }.
  const gather = async (list, years) => {
  log(`${list.length} filings in the last ${years} years`);

  // 1. Passages per filing (cached): forward-looking ones from the MD&A or
  // release, and results ones from the whole document.
  const pKeys = list.map((f) => `pp${V}:${f.accession}`);
  const rKeys = list.map((f) => `pr${RV}:${f.accession}`);
  // Reconciliation tables: earnings releases only.
  const cKeys = list.map((f) => (f.form === "8-K" ? `pc${CV}:${f.accession}` : null));
  // Proxy statements' incentive goal passages.
  const qKeys = list.map((f) => (f.form === "DEF 14A" ? `pq${QV}:${f.accession}` : null));
  // The units the filing states where each forward passage sits ("amounts in
  // millions"). Read from the SEC once for filings cached before this existed.
  const uKeys = list.map((f) => (f.form === "DEF 14A" ? null : `pu${UV}:${f.accession}`));
  const cachedP = await readExcerpts(db, cik, [...pKeys, ...rKeys, ...cKeys.filter(Boolean), ...qKeys.filter(Boolean), ...uKeys.filter(Boolean)]);
  const toLoad = list.filter((f, i) => !cachedP.has(pKeys[i]) || !cachedP.has(rKeys[i]) || (cKeys[i] && !cachedP.has(cKeys[i])) || (qKeys[i] && !cachedP.has(qKeys[i])) || (uKeys[i] && !cachedP.has(uKeys[i])));
  progress(readingText(toLoad));
  const loaded = await pool(toLoad, 4, (f) => loadFilingText(cik, f, { get }).catch(() => null));
  const newP = [];
  toLoad.forEach((f, i) => {
    const t = loaded[i];
    if (!t) return;
    const k = list.indexOf(f);
    if (!cachedP.has(pKeys[k])) newP.push({ source_key: pKeys[k], kind: "promise-src", source: { url: t.url, ...filingPassages(t.text) } });
    if (!cachedP.has(rKeys[k])) newP.push({ source_key: rKeys[k], kind: "promise-res", source: { results: resultPassages(t.full) } });
    if (cKeys[k] && !cachedP.has(cKeys[k])) newP.push({ source_key: cKeys[k], kind: "promise-rec", source: { blocks: reconciliationBlocks(t.full) } });
    if (qKeys[k] && !cachedP.has(qKeys[k])) newP.push({ source_key: qKeys[k], kind: "promise-proxy", source: { passages: proxyPassages(t.full) } });
    if (uKeys[k] && !cachedP.has(uKeys[k])) {
      // Against the cached passages when there are any, so they line up.
      const forward = cachedP.get(pKeys[k])?.forward || newP.find((r) => r.source_key === pKeys[k])?.source.forward || [];
      newP.push({ source_key: uKeys[k], kind: "promise-units", source: { forward: passageUnits(t.text, forward) } });
    }
  });
  await writeExcerpts(db, cik, newP);
  for (const r of newP) cachedP.set(r.source_key, r.source);
  log(`passages: ${list.length - toLoad.length} cached, ${loaded.filter(Boolean).length} read, ${toLoad.length - loaded.filter(Boolean).length} failed`);

  // Filings with passages, keyed F1 (newest) … Fn.
  const filings = {};
  list.forEach((f, i) => {
    const p = cachedP.get(pKeys[i]);
    const r = cachedP.get(rKeys[i]);
    if (!p) return;
    // Results: the whole-document results passages, plus the older MD&A ones.
    const results = legacyEvidence ? p.results || [] : [...new Set([...(r?.results || []), ...(p.results || [])])];
    filings[`F${i + 1}`] = { ...f, url: p.url, forward: p.forward || [], scales: uKeys[i] ? cachedP.get(uKeys[i])?.forward || [] : [], results, reconciliation: cKeys[i] ? cachedP.get(cKeys[i])?.blocks || [] : [], proxy: qKeys[i] ? cachedP.get(qKeys[i])?.passages || [] : [] };
  });
  const resultCount = Object.values(filings).reduce((a, f) => a + f.results.length, 0);
  log(`results passages: ${resultCount}${legacyEvidence ? " (old MD&A-only set)" : ""}`);

  // 2. Filter + extract per filing (cached).
  const xKeys = Object.fromEntries(Object.entries(filings).map(([fid, f]) => [fid, `px${V}:${f.accession}`]));
  progress("Finding the promises management made");
  const cachedX = await readExcerpts(db, cik, Object.values(xKeys));
  const todo = Object.entries(filings).filter(([fid, f]) => !cachedX.has(xKeys[fid]) && f.forward.length);
  const empty = Object.entries(filings).filter(([fid, f]) => !cachedX.has(xKeys[fid]) && !f.forward.length);
  const freshX = new Map(empty.map(([fid]) => [fid, { promises: [], kept: [] }]));

  if (todo.length) {
    // Filter: one id per forward passage, "<fid>.<n>". Rows of an outlook
    // table are guidance by construction and skip the filter.
    const kept = new Set();
    const all = todo.flatMap(([fid, f]) => f.forward.map((text, i) => ({ id: `${fid}.${i + 1}`, text })));
    for (const x of all) if (OUTLOOK_ROW.test(x.text)) kept.add(x.id);
    const items = all.filter((x) => !kept.has(x.id));
    const batches = [];
    for (let i = 0; i < items.length; i += FILTER_BATCH) batches.push(items.slice(i, i + FILTER_BATCH));
    const failedFilter = new Set();
    await pool(batches, 6, async (b) => {
      const r = await askJson(meter, "filter", "promise-filter", { system: FILTER_SYSTEM, text: filterInput(b), format: FILTER_SCHEMA, check: (j) => Array.isArray(j.keep), db });
      if (!r || !Array.isArray(r.keep)) { for (const x of b) failedFilter.add(x.id.split(".")[0]); return; }
      const ok = new Set(b.map((x) => x.id));
      for (const id of r.keep) if (ok.has(String(id))) kept.add(String(id));
    });
    // Extract: groups of filings within a character budget.
    const groups = [];
    let cur = [];
    let chars = 0;
    for (const [fid, f] of todo) {
      if (failedFilter.has(fid)) continue;
      const keptHere = f.forward.map((text, i) => ({ n: i + 1, text })).filter((x) => kept.has(`${fid}.${x.n}`));
      if (!keptHere.length) { freshX.set(fid, { promises: [], kept: [] }); continue; }
      const len = keptHere.reduce((a, x) => a + x.text.length, 0);
      if (cur.length && chars + len > EXTRACT_CHARS) { groups.push(cur); cur = []; chars = 0; }
      cur.push({ fid, f, kept: keptHere });
      chars += len;
    }
    if (cur.length) groups.push(cur);
    await pool(groups, 6, async (g) => {
      const r = await askJson(meter, "extract", "promise-extract", { system: EXTRACT_SYSTEM, text: extractInput(company, g), format: EXTRACT_SCHEMA, check: (j) => extractionPasses(j, filings), db });
      if (!r || !Array.isArray(r.promises)) return;
      for (const { fid, kept: k } of g) {
        freshX.set(fid, {
          kept: k.map((x) => x.n),
          promises: r.promises.filter((p) => String(p?.passage || "").split(".")[0] === fid).map((p) => ({ ...p, passage: String(p.passage).split(".")[1] })),
        });
      }
    });
  }
  const newX = [...freshX.entries()].map(([fid, v]) => ({ source_key: xKeys[fid], kind: "promise-x", source: v }));
  await writeExcerpts(db, cik, newX);
  for (const r of newX) cachedX.set(r.source_key, r.source);
  log(`extraction: ${Object.keys(filings).length - todo.length - empty.length} cached, ${todo.length} sent to the AI`);

  // 3. Validate every promise against its filing.
  // Standard guidance sentences are read in code from every forward passage
  // (whether or not the AI filter kept it); for those passages the code's
  // promises replace the AI's for the same metric.
  const raw = [];
  const fyeMonth = String(company.fiscal_year_end || "1231").padStart(4, "0").slice(0, 2);
  let fromCode = 0;
  for (const [fid, f] of Object.entries(filings)) {
    const coded = new Map();
    f.forward.forEach((text, i) => {
      const g = codeGuidance(text, fyeMonth);
      if (g.length) coded.set(String(i + 1), g);
    });
    const x = cachedX.get(xKeys[fid]);
    for (const p of x?.promises || []) {
      const c = coded.get(String(p.passage));
      if (c && c.some((g) => g.metric === p.metric)) continue;
      raw.push({ ...p, passage: `${fid}.${p.passage}` });
    }
    for (const [n, g] of coded) for (const p of g) { raw.push({ ...p, passage: `${fid}.${n}` }); fromCode += 1; }
  }
  // Guidance for several years ("each of the next two fiscal years") becomes
  // one promise per year.
  const valid = raw.map((p) => validatePromise(p, filings)).filter(Boolean).flatMap(splitMultiYear);
  // Launch, timing and production statements about the same product or
  // event in the same year: one promise, scored once.
  const companyWords = String(company.name || "").split(/[^A-Za-z0-9]+/).concat(company.ticker || []);
  const promises = mergePrograms(groupEvents(buildChains(valid).flatMap((p) => splitRespectively(p, companyWords)), { companyWords }));
  const grouped = promises.filter((p) => p.grouped);
  const chained = promises.filter((p) => p.chain);
  log(`promises: ${raw.length} extracted (${fromCode} read in code from standard guidance sentences), ${valid.length} passed validation, ${promises.length} after linking guidance into ${chained.length} chains and removing repeats; ${grouped.length} launch or timing promises said more than once (${grouped.reduce((a, p) => a + p.grouped, 0)} other statements folded in)`);

  // 3b. Proxy statements: incentive pay goals with the results they report.
  progress("Reading proxy statements for pay goals");
  const proxies = Object.entries(filings).filter(([, f]) => f.proxy?.length);
  const gKeys = Object.fromEntries(proxies.map(([fid, f]) => [fid, `pg${QV}:${f.accession}`]));
  const cachedG = await readExcerpts(db, cik, Object.values(gKeys));
  const freshG = [];
  await pool(proxies.filter(([fid]) => !cachedG.has(gKeys[fid])), 4, async ([fid, f]) => {
    const r = await askJson(meter, "proxy", "promise-proxy", { system: PROXY_SYSTEM, text: proxyInput(company, [{ fid: "P", f }]), format: PROXY_SCHEMA, check: (j) => Array.isArray(j.goals), db });
    if (!r || !Array.isArray(r.goals)) return;
    freshG.push({ source_key: gKeys[fid], kind: "promise-proxy-x", source: { goals: r.goals.map((g) => ({ ...g, passage: String(g.passage || "").split(".")[1] })) } });
  });
  await writeExcerpts(db, cik, freshG);
  for (const r of freshG) cachedG.set(r.source_key, r.source);
  const seenGoal = new Set();
  const proxyGoals = proxies.flatMap(([fid]) => (cachedG.get(gKeys[fid])?.goals || []).map((g) => proxyGoal({ ...g, passage: `${fid}.${g.passage}` }, filings, fyeMonth)))
    .filter((g) => g && !seenGoal.has(`${g.metric}|${g.deadline.ends}|${g.target.lo}`) && seenGoal.add(`${g.metric}|${g.deadline.ends}|${g.target.lo}`));
  log(`proxy statements: ${proxies.length} with incentive goal passages, ${freshG.length} sent to the AI, ${proxyGoals.length} goals with a reported result`);
  return { list, filings, promises, proxyGoals };
  };

  // Five years; ten when there are too few measurable promises, with the
  // older ones counting less.
  let years = TRACKER_YEARS;
  let list = await trackerFilingList(cik, { get, now, years });
  let { filings, promises, proxyGoals } = await gather(list, years);
  const measurable = (ps) => ps.filter((p) => p.target || (isEventPromise(p) && p.deadline)).length;
  const recentMeasurable = measurable(promises) + proxyGoals.length;
  if (recentMeasurable < MIN_MEASURABLE && maxYears > TRACKER_YEARS) {
    log(`only ${recentMeasurable} measurable promises in five years: reading ten`);
    years = EXTENDED_YEARS;
    list = await trackerFilingList(cik, { get, now, years });
    ({ filings, promises, proxyGoals } = await gather(list, years));
  }
  const fiveYearsAgo = cutoffDate(now, TRACKER_YEARS);
  // A failure here only loses the CEO marks; it doesn't stop the run.
  const ceos = await ceoChanges(cik, { get, now, years: Math.max(years, EXTENDED_YEARS), db }).catch((err) => { log(`CEO changes couldn't be read: ${err.message}`); return []; });
  // The latest CEO who has taken over by now: promises made before that
  // date were made under the previous CEO.
  const today = now.toISOString().slice(0, 10);
  const latestCeo = ceos.filter((c) => c.effective <= today).reduce((m, c) => (!m || c.effective > m.effective ? c : m), null);
  log(`CEO changes found in 8-K Item 5.02 filings: ${ceos.map((c) => `took over ${c.effective} (announced ${c.filed})`).join(", ") || "none"}`);
  const mark = (p) => ({
    ...p,
    ...(p.dateMade < fiveYearsAgo ? { older: true } : {}),
    ...(latestCeo && p.dateMade < latestCeo.effective ? { previousCeo: { until: latestCeo.effective, url: latestCeo.url } } : {}),
  });
  promises = promises.map(mark);
  proxyGoals = proxyGoals.map(mark);

  // 4. Score.
  const { rows, srcUrl, srcFiled } = await loadFinancials(reader, cik);
  const asOf = latestReported(rows, list);
  progress("Checking each promise against later filings");
  const scored = [...proxyGoals];
  const toMatch = [];
  for (const p of promises) {
    if (codeCheckable(p)) {
      // No SEC figure stored for that period (older quarters): check later filings instead.
      const s = scoreFromFinancials(p, rows, { asOf, srcUrl, srcFiled });
      if (s.status === "cant-verify") toMatch.push(p); else scored.push(s);
    } else if (tooEarly(p, asOf)) scored.push({ ...p, status: "too-early", evidence: [] });
    else toMatch.push(p);
  }
  // Newest promises first when there are more than we match in one run.
  toMatch.sort((a, b) => (a.dateMade < b.dateMade ? 1 : -1));
  const withCands = [];
  toMatch.forEach((p, i) => {
    const cands = i < MAX_MATCHED ? evidenceCandidates(p, filings) : [];
    if (cands.length) withCands.push({ p, cands });
    else scored.push({ ...p, status: "cant-verify", evidence: [] });
  });
  log(`matching: ${toMatch.length} to check against later filings${toMatch.length > MAX_MATCHED ? ` (the oldest ${toMatch.length - MAX_MATCHED} skipped: limit ${MAX_MATCHED} a run)` : ""}; ${withCands.length} with candidate passages`);
  // Launches, timing and production: the AI reports facts, code decides.
  const events = withCands.filter((x) => isEventPromise(x.p));
  const others = withCands.filter((x) => !isEventPromise(x.p));
  // Keys are numbered within each batch, so a batch's input (and its cached
  // answer) doesn't change when other promises come or go.
  const keyed = (list) => list.map((x, i) => ({ ...x, p: { ...x.p, key: `p${(i % MATCH_BATCH) + 1}` } }));
  // Each promise's answer is cached on its own (the promise, its evidence
  // passages and the instructions), so other promises coming or going can
  // never change it. Only promises without a cached answer go to the AI, in
  // batches.
  const matchEach = async (list, system, format, apply) => {
    const keyOf = (x) => matchKey(system, x);
    const keys = list.map(keyOf);
    const cachedM = await readExcerpts(db, cik, keys);
    const todoM = list.map((x, i) => ({ ...x, k: keys[i] })).filter((x) => !cachedM.has(x.k));
    const batches = [];
    for (let i = 0; i < todoM.length; i += MATCH_BATCH) batches.push(keyed(todoM.slice(i, i + MATCH_BATCH)));
    const fresh = [];
    await pool(batches, 6, async (b) => {
      const r = await askJson(meter, "match", "promise-match", { system, text: matchInput(b), format, check: (j) => quotesPass(j, b), db });
      const byId = new Map((r?.results || []).map((x) => [String(x?.id || ""), x]));
      for (const x of b) {
        const reply = byId.get(x.p.key);
        // No answer for this one: not cached, so the next run asks again.
        if (reply) { const { id, ...rest } = reply; fresh.push({ source_key: x.k, kind: "promise-match", source: { reply: rest } }); cachedM.set(x.k, { reply: rest }); }
      }
    });
    await writeExcerpts(db, cik, fresh);
    list.forEach((x, i) => {
      const hit = cachedM.get(keys[i]);
      scored.push(apply(x.p, hit ? { ...hit.reply, id: "p1" } : undefined, x.cands));
    });
    return { asked: todoM.length, cached: list.length - todoM.length };
  };
  const ev = await matchEach(events, EVENT_SYSTEM, EVENT_SCHEMA, (p, reply, cands) => applyEvent(p, reply, filings, cands, { asOf }));
  const ot = await matchEach(others, MATCH_SYSTEM, MATCH_SCHEMA, (p, reply, cands) => applyMatch(p, reply, filings, cands));
  log(`matching answers: ${ev.cached + ot.cached} cached per promise, ${ev.asked + ot.asked} asked`);

  // A named launch no later filing mentions again, while they report other
  // launches: Missed.
  let silent = 0;
  scored.forEach((p, i) => { const s2 = silentLaunch(p, filings, asOf); if (s2) { scored[i] = s2; silent += 1; } });
  if (silent) log(`launches never mentioned again after their date: ${silent} (missed)`);
  let restated = 0;
  scored.forEach((p, i) => { const r = restatedOnly(p); if (r) { scored[i] = r; restated += 1; } });
  if (restated) log(`results resting only on the goal said again: ${restated} (can't verify)`);
  let unfinished = 0;
  scored.forEach((p, i) => { const r = programOutcome(p); if (r) { scored[i] = r; unfinished += 1; } });
  if (unfinished) log(`multi-year programs without a filing saying they were completed: ${unfinished} (can't verify)`);

  // Launch statements resting on the same evidence: one promise.
  const before = scored.length;
  scored.splice(0, scored.length, ...mergeByEvidence(scored));
  if (scored.length < before) log(`launch or timing statements merged by shared evidence: ${before - scored.length}`);

  // 5. One-time explanations for Missed and Partly kept results, from the
  // filing that reported the figure (quotes validated word for word).
  // First, GAAP results that missed while their non-GAAP version was kept:
  // the release's own reconciliation table names the item (no AI). Then
  // every other Missed and Partly kept result with a candidate passage.
  let reconciled = 0;
  scored.forEach((p, i) => {
    const r = reconciliationExplanation(p, scored, filings);
    if (r) { scored[i] = { ...p, oneTime: r }; reconciled += 1; }
  });
  const toExplain = [];
  let noPassage = 0;
  scored.forEach((p, i) => {
    if (!["missed", "partly"].includes(p.status) || p.oneTime) return;
    const cands = explanationCandidates(p, filings);
    if (cands.length) toExplain.push({ i, p: { ...p, key: `e${toExplain.length + 1}` }, cands });
    else noPassage += 1;
  });
  const eBatches = [];
  for (let i = 0; i < toExplain.length; i += MATCH_BATCH) eBatches.push(toExplain.slice(i, i + MATCH_BATCH));
  await pool(eBatches, 6, async (b) => {
    const r = await askJson(meter, "explain", "promise-explain", { system: EXPLAIN_SYSTEM, text: explainInput(b), format: EXPLAIN_SCHEMA, cache: true, db });
    const byId = new Map((r?.results || []).map((x) => [String(x?.id || ""), x]));
    for (const { i, p, cands } of b) scored[i] = applyExplanation(scored[i], byId.get(p.key), filings, cands);
  });
  // The AI's pick had no size (or none): look for a sized sentence in code.
  let sizedByCode = 0;
  scored.forEach((p, i) => {
    if (p.oneTime || !["missed", "partly"].includes(p.status)) return;
    const pick = sizedExplanation(p, explanationCandidates(p, filings, { max: Infinity }), filings);
    if (pick) {
      const cands = explanationCandidates(p, filings, { max: Infinity });
      scored[i] = applyExplanation(p, pick, filings, cands);
      delete scored[i].oneTimeNotCredited;
      sizedByCode += 1;
    }
  });
  const spread = spreadExplanations(scored, filings);
  scored.splice(0, scored.length, ...spread.promises);
  const explained = scored.filter((p) => p.oneTime).length;
  const notCredited = scored.filter((p) => p.oneTimeNotCredited).length;
  log(`one-time check: ${reconciled} from reconciliation tables; ${toExplain.length} sent to the AI; ${noPassage} with no passage mentioning a one-time item; ${explained} credited (${sizedByCode} from a sized sentence found in code, ${spread.added} by a sentence that sizes several figures), ${notCredited} found but not credited (no size given for the figure, or it would move the result away from guidance)`);

  scored.sort((a, b) => (a.dateMade < b.dateMade ? 1 : a.dateMade > b.dateMade ? -1 : 0));
  // Later filings saying an event is late, cancelled or not done yet (code
  // only), for the point-in-time scores.
  let withUpdates = 0;
  const nameWords = String(company.name || "").split(/[^A-Za-z0-9]+/).concat(company.ticker || []);
  scored.forEach((p, i) => { const u = eventUpdates(p, filings, { companyWords: nameWords }); if (u.length) { scored[i] = { ...p, updates: u }; withUpdates += 1; } });
  if (withUpdates) log(`events with a later filing saying they're late, cancelled or not done yet: ${withUpdates}`);
  const record = trackRecord(scored);
  const fl = Object.values(filings);
  const releases = fl.filter(isEarnings8K);
  const withPromises = new Set(scored.map((p) => p.filing?.accession));
  const result = correctedTracker({
    version: TRACKER_VERSION,
    cik, ticker: company.ticker, name: company.name,
    latestAccession: list.find((f) => !isInvestor8K(f))?.accession || null,
    asOf,
    filingsRead: fl.length,
    firstFiled: fl.length ? fl[fl.length - 1].filed : null,
    lastFiled: fl.length ? fl[0].filed : null,
    years,
    summary: summaryLine(record, fl.length, years),
    record,
    groups: groupCounts(scored),
    dataReason: dataReason(company.name, scored, { releases: releases.length, releasesWithPromises: releases.filter((f) => withPromises.has(f.accession)).length, years }),
    ceoChanges: ceos,
    dcf: dcfGuidanceNotes(record),
    promises: scored,
    cost: meter.total(),
    models: { filter: modelFor(TASKS["promise-filter"].tier), extract: modelFor(TASKS["promise-extract"].tier), escalateTo: modelFor("sonnet") },
    seconds: Math.round((Date.now() - started) / 1000),
    ranAt: new Date().toISOString(),
  });
  if (meter.failed.length) throw new TrackerIncomplete(meter.failed);
  if (save) await writeResult(db, result);
  return result;
}
