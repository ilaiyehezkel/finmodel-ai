// Server-only: the Moat page's numbers and filing evidence for one company.
//
//   Numbers (code only): fiscal years from the financials table, plus a few
//   figures not stored there (pretax income, R&D, lease liabilities,
//   acquisitions, goodwill) from the SEC company facts, cached per 10-K in
//   guidance_excerpts. Stored in moat_results with the 10-K they come from;
//   the nightly pipeline recomputes them when a new 10-K arrives.
//   Evidence (AI, rules in ./moatEvidence.js): the latest three 10-Ks.
//   Per-filing results are cached in guidance_excerpts; the combined result
//   is stored in moat_results. A new 10-K marks it for a refresh
//   (evidence_stale), done the next time someone opens the page.
// Only the server (secret key) reads or writes moat_results.

import { adminClient, secGetter, pool, readExcerpts, writeExcerpts, costMeter } from "./promiseStore.js";
import { submissionRows, submissionsUrl, submissionsPageUrl, archiveUrl, filingText, parseJsonReply } from "./promises.js";
import { aiCall, isAIUnavailable, isAIPaused } from "../ai/index.js";
import { discountRates } from "./discountRates.js";
import { resolveBenchmark } from "../market/sectors.js";
import { moatExtras, moatNumbers, withPeers, MOAT_NUMBERS_VERSION } from "./moat.js";
import {
  EVIDENCE_VERSION, FILTER_BATCH, EXTRACT_BATCH, MAX_KEPT, FILTER_SYSTEM, FILTER_SCHEMA, filterInput, EXTRACT_SYSTEM, EXTRACT_SCHEMA, extractInput,
  tenKSections, candidateSentences, textIndex, validItems, itemsPass, combineEvidence,
} from "./moatEvidence.js";

export { adminClient };
export const EXTRAS_KEY = (accn) => `mx${MOAT_NUMBERS_VERSION}:${accn || "none"}`;
const companyFactsUrl = (cik) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, "0")}.json`;
const AI_TIMEOUT_MS = 120000;
const memory = new Map();

// ── Latest 10-K ─────────────────────────────────────────────────

// From the filings table (kept current by the nightly pipeline).
export async function latestTenK(db, cik) {
  if (!db) return null;
  const { data } = await db.from("filings").select("accession, filed, report_date").eq("cik", cik).eq("form", "10-K").order("filed", { ascending: false }).limit(1);
  const r = data?.[0];
  return r ? { accession: r.accession, filed: r.filed, reportDate: r.report_date } : null;
}

export async function readMoatRow(db, cik) {
  if (!db) return null;
  const { data, error } = await db.from("moat_results").select("numbers, numbers_10k, evidence, evidence_10k, evidence_stale, updated_at").eq("cik", cik).maybeSingle();
  if (error) return null;
  return data;
}

// ── Numbers ─────────────────────────────────────────────────────

const FY_COLS = "period_end, fiscal_year, revenue, gross_profit, operating_income, net_income, income_tax, total_equity, total_debt, cash, short_term_investments, capex";

async function peerMedians(reader, co) {
  const { data } = await reader.from("sector_stats").select("level, group_name, metric, median, n")
    .or(`and(level.eq.industry,group_name.eq."${co.industry}"),and(level.eq.sector,group_name.eq."${co.sector}")`);
  const pick = (metric) => {
    const b = resolveBenchmark(data || [], co, metric);
    return b ? { median: b.median, group: b.group_name, level: b.level, n: b.n } : null;
  };
  return { gross: pick("gross_margin"), operating: pick("operating_margin") };
}

// Pretax income, R&D, leases, acquisitions and goodwill by period, cached
// per 10-K. `cf`: company facts already in hand (the pipeline).
export async function extrasFor(cik, tenK, { db, get, cf = null }) {
  const key = EXTRAS_KEY(tenK?.accession);
  if (!cf) {
    const hit = (await readExcerpts(db, cik, [key])).get(key);
    if (hit) return hit;
    cf = get ? await get(companyFactsUrl(cik)) : null;
    if (!cf) return {};
  }
  const extras = moatExtras(cf);
  await writeExcerpts(db, cik, [{ source_key: key, kind: "moat", source: extras }]);
  return extras;
}

export function computeNumbers(co, { fy, extras, metrics, tenK }) {
  const rates = discountRates({ ...co, m: metrics || {} });
  return moatNumbers({ fy, extras, rates, isFinancial: !!co.is_financial, ticker: co.ticker, tenK: tenK ? { accession: tenK.accession, filed: tenK.filed } : null });
}

// markStale: a new 10-K arrived (the pipeline), so stored evidence is read
// again the next time someone opens the page.
export async function saveNumbers(db, co, numbers, { markStale = false } = {}) {
  if (!db) return;
  const { error } = await db.from("moat_results").upsert({
    cik: co.cik, ticker: co.ticker, numbers, numbers_10k: numbers.tenK?.accession ?? null, numbers_updated_at: new Date().toISOString(),
    ...(markStale ? { evidence_stale: true } : {}),
  }, { onConflict: "cik" });
  if (error) throw new Error(`save moat numbers: ${error.message}`);
}

// The numbers for the page: stored ones when they match the latest 10-K,
// otherwise computed now (and stored). Peer medians added on read.
export async function loadNumbers(co, { reader, db = adminClient(), env = process.env, row = undefined, tenK = undefined } = {}) {
  tenK = tenK === undefined ? await latestTenK(db, co.cik) : tenK;
  row = row === undefined ? await readMoatRow(db, co.cik) : row;
  let numbers = row?.numbers;
  if (!numbers || numbers.version !== MOAT_NUMBERS_VERSION || (tenK && row.numbers_10k !== tenK.accession)) {
    const [{ data: fy, error }, { data: metrics }] = await Promise.all([
      reader.from("financials").select(FY_COLS).eq("cik", co.cik).eq("period_type", "FY").order("period_end", { ascending: false }).limit(11),
      reader.from("company_metrics").select("*").eq("cik", co.cik).maybeSingle(),
    ]);
    if (error) throw error;
    const extras = await extrasFor(co.cik, tenK, { db, get: env.SEC_USER_AGENT ? secGetter(env.SEC_USER_AGENT) : null });
    numbers = computeNumbers(co, { fy: (fy || []).reverse(), extras, metrics, tenK });
    // Saving is a cache: the page still works if it fails.
    try { await saveNumbers(db, co, numbers); } catch { /* computed again next time */ }
  }
  return withPeers(numbers, await peerMedians(reader, co));
}

// ── Evidence ────────────────────────────────────────────────────

// The latest three 10-Ks, newest first.
// Frequent filers (large banks) need the older pages of the filing list.
export async function tenKList(cik, get) {
  const subs = await get(submissionsUrl(cik));
  if (!subs) throw new Error("Couldn't read the company's filing list from the SEC.");
  let rows = submissionRows(subs.filings?.recent).filter((r) => r.form === "10-K");
  const since = `${new Date().getUTCFullYear() - 4}-01-01`;
  for (const page of (subs.filings?.files || []).slice(0, 25)) {
    if (rows.length >= 3 || (page.filingTo && page.filingTo < since)) break;
    rows = rows.concat(submissionRows(await get(submissionsPageUrl(page.name))).filter((r) => r.form === "10-K"));
  }
  return rows.sort((a, b) => (a.filed < b.filed ? 1 : -1)).slice(0, 3)
    .map((r) => ({ ...r, url: `${archiveUrl(cik, r.accession)}/${r.primaryDocument}`, fiscalYear: Number(String(r.reportDate || r.filed).slice(0, 4)) }));
}

async function loadText(f, get) {
  const k = `text:${f.accession}`;
  if (memory.has(k)) return memory.get(k);
  const html = await get(f.url, "text");
  if (html == null) return null;
  const full = filingText(html);
  memory.set(k, full);
  return full;
}

// Sentences each filing would send to the AI: all of the latest 10-K's
// candidates, and the older ones' that aren't in the latest.
async function prepare(company, { env }) {
  const get = secGetter(env.SEC_USER_AGENT);
  const filings = await tenKList(company.cik, get);
  if (!filings.length) return { filings: [], texts: [], sentences: [] };
  const texts = await pool(filings, 3, (f) => loadText(f, get));
  if (texts[0] == null) throw new Error("Couldn't read the latest 10-K from the SEC.");
  const inLatest = textIndex(texts[0]);
  const sentences = filings.map((f, i) => (texts[i] == null ? [] : candidateSentences(tenKSections(texts[i]), { prefix: "S", skip: i === 0 ? null : inLatest })));
  return { filings, texts, sentences };
}

const cacheKey = (filings, i) => `mev${EVIDENCE_VERSION}:${filings[i].accession}${i ? `:vs:${filings[0].accession}` : ""}`;

// Estimated AI cost in US dollars of reading the filings not yet cached.
// Haiku reads every candidate sentence; Sonnet reads the share it keeps.
export const ESTIMATE = { charsPerToken: 3.8, keptShare: 0.12, batchOverheadTokens: { filter: 700, extract: 1100 }, outTokens: { filterBatch: 150, perKept: 90 } };
export async function estimateEvidence(company, { env = process.env, db = adminClient(env) } = {}) {
  const { filings, sentences } = await prepare(company, { env });
  const cached = await readExcerpts(db, company.cik, filings.map((_, i) => cacheKey(filings, i)));
  let usd = 0;
  const per = [];
  filings.forEach((f, i) => {
    if (cached.has(cacheKey(filings, i))) { per.push({ accession: f.accession, cached: true, sentences: sentences[i].length, usd: 0 }); return; }
    const s = sentences[i];
    const chars = s.reduce((a, x) => a + x.text.length + 8, 0);
    const batches = Math.ceil(s.length / FILTER_BATCH);
    const kept = Math.min(MAX_KEPT, Math.ceil(s.length * ESTIMATE.keptShare));
    const keptChars = chars * (kept / Math.max(1, s.length));
    const eb = Math.ceil(kept / EXTRACT_BATCH);
    const haiku = ((chars / ESTIMATE.charsPerToken + batches * ESTIMATE.batchOverheadTokens.filter) * 0.1 + batches * ESTIMATE.outTokens.filterBatch * 0.5) / 1e6;
    const sonnet = ((keptChars / ESTIMATE.charsPerToken + eb * ESTIMATE.batchOverheadTokens.extract) * 2 + kept * ESTIMATE.outTokens.perKept * 10) / 1e6;
    per.push({ accession: f.accession, cached: false, sentences: s.length, usd: haiku + sonnet });
    usd += haiku + sonnet;
  });
  return { usd, filings: per };
}

export class EvidenceIncomplete extends Error {
  constructor(steps) { super(`AI calls failed (${[...new Set(steps)].join(", ")}); nothing was saved.`); this.name = "EvidenceIncomplete"; }
}

async function ask(meter, task, { system, text, format, check, db }) {
  try {
    const r = await aiCall(task, { system, messages: [{ role: "user", content: text }], format, cache: true, db, timeoutMs: AI_TIMEOUT_MS, validate: (t) => { const j = parseJsonReply(t); return !!j && (!check || check(j)); } });
    for (const c of r.calls) meter.add(task, c.model, c.usage);
    return parseJsonReply(r.text);
  } catch (err) {
    if (isAIUnavailable(err) || isAIPaused(err)) throw err;
    meter.fail(task);
    return null;
  }
}

async function readFiling(f, sentences, { meter, db }) {
  const batches = [];
  for (let i = 0; i < sentences.length; i += FILTER_BATCH) batches.push(sentences.slice(i, i + FILTER_BATCH));
  const kept = new Set();
  await pool(batches, 4, async (b) => {
    const j = await ask(meter, "moat-filter", { system: FILTER_SYSTEM, text: filterInput(b), format: FILTER_SCHEMA, check: (x) => Array.isArray(x.keep), db });
    for (const ref of j?.keep || []) kept.add(String(ref));
  });
  const chosen = sentences.filter((s) => kept.has(s.ref)).slice(0, MAX_KEPT);
  const label = `${f.form} for fiscal ${f.fiscalYear}, filed ${f.filed}`;
  const eb = [];
  for (let i = 0; i < chosen.length; i += EXTRACT_BATCH) eb.push(chosen.slice(i, i + EXTRACT_BATCH));
  const items = (await pool(eb, 3, async (b) => {
    const j = await ask(meter, "moat-extract", { system: EXTRACT_SYSTEM, text: extractInput(b, label), format: EXTRACT_SCHEMA, check: (x) => itemsPass(x, b), db });
    return validItems(j, b);
  })).flat();
  return { items, sentencesRead: sentences.length, kept: chosen.length };
}

// Reads the filings and stores the combined evidence. Returns the result.
export async function runEvidence(company, { env = process.env, db = adminClient(env), log = () => {}, save = true } = {}) {
  if (!env.SEC_USER_AGENT) throw new Error("SEC access is not configured.");
  const started = Date.now();
  const meter = costMeter();
  const { filings, texts, sentences } = await prepare(company, { env });
  if (!filings.length) {
    const empty = { version: EVIDENCE_VERSION, ticker: company.ticker, tenK: null, filings: [], items: [], ranAt: new Date().toISOString() };
    if (save) await saveEvidence(db, company, empty);
    return empty;
  }
  const keys = filings.map((_, i) => cacheKey(filings, i));
  const cached = await readExcerpts(db, company.cik, keys);
  const fresh = [];
  const per = [];
  for (let i = 0; i < filings.length; i++) {
    let r = cached.get(keys[i]);
    if (!r) {
      r = await readFiling(filings[i], sentences[i], { meter, db });
      fresh.push({ source_key: keys[i], kind: "moat", source: r });
    }
    log(`${filings[i].form} fiscal ${filings[i].fiscalYear}: ${r.sentencesRead} sentences screened, ${r.kept} kept, ${r.items.length} pieces of evidence${cached.has(keys[i]) ? " (cached)" : ""}`);
    per.push({ ...filings[i], ...r });
  }
  if (meter.failed.length) throw new EvidenceIncomplete(meter.failed);
  await writeExcerpts(db, company.cik, fresh);
  const inFiling = texts.map((t) => (t == null ? () => false : textIndex(t)));
  const items = combineEvidence(per, { inFiling });
  const cost = meter.total();
  const result = {
    version: EVIDENCE_VERSION, ticker: company.ticker, tenK: { accession: filings[0].accession, filed: filings[0].filed, fiscalYear: filings[0].fiscalYear },
    filings: per.map((f) => ({ accession: f.accession, filed: f.filed, fiscalYear: f.fiscalYear, url: f.url, sentencesRead: f.sentencesRead, kept: f.kept, items: f.items.length })),
    items, ranAt: new Date().toISOString(), cost, seconds: Math.round((Date.now() - started) / 1000),
  };
  if (save) await saveEvidence(db, company, result);
  return result;
}

async function saveEvidence(db, co, result) {
  if (!db) return;
  await db.from("moat_results").upsert({
    cik: co.cik, ticker: co.ticker, evidence: result, evidence_10k: result.tenK?.accession ?? null, evidence_stale: false,
    cost_usd: result.cost?.usd ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: "cik" });
}

// Whether stored evidence should be read again: the pipeline flagged a new
// 10-K, or the latest 10-K isn't the one it was made from.
export function evidenceStale(row, tenK) {
  if (!row?.evidence) return false;
  if (row.evidence.version !== EVIDENCE_VERSION) return true;
  return !!row.evidence_stale || !!(tenK && row.evidence_10k && tenK.accession !== row.evidence_10k);
}
