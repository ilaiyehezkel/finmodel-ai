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
import { manualGroupFor } from "./peers.js";
import { moatExtras, moatNumbers, withPeers, marginPeers, MOAT_NUMBERS_VERSION, MIN_MARGIN_PEERS } from "./moat.js";
import {
  EVIDENCE_VERSION, FILTER_BATCH, EXTRACT_BATCH, MAX_KEPT, FILTER_SYSTEM, FILTER_SCHEMA, filterInput, EXTRACT_SYSTEM, EXTRACT_SCHEMA, extractInput,
  tenKSections, candidateSentences, textIndex, validItems, itemsPass, combineEvidence, VERIFY_SYSTEM, VERIFY_SCHEMA, verifyInput, applyVerify,
} from "./moatEvidence.js";
import { SUMMARY_VERSION, SUMMARY_SYSTEM, SUMMARY_SCHEMA, summaryInput, summaryPasses, validSummary, SUMMARY_ESTIMATE } from "./moatSummary.js";
import { segmentRevenue, parseLabels } from "./segments.js";

export { adminClient };
export const EXTRAS_KEY = (accn) => `mx${MOAT_NUMBERS_VERSION}:${accn || "none"}`;
const companyFactsUrl = (cik) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, "0")}.json`;
const AI_TIMEOUT_MS = 120000;
const VERIFY_BATCH = 30;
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

// Margin medians over the company's peer group: the hand-picked group it
// belongs to (lib/valuation/peerGroups.js, shared with valuation), else its
// industry, else its sector when the industry has fewer than 3 companies
// with over $1B of revenue. The peers counted are listed.
const PEER_COLS = "ticker, name, company_metrics(revenue_ttm, gross_margin, operating_margin)";
const flatPeers = (res) => (res.data || []).map((r) => {
  const m = Array.isArray(r.company_metrics) ? r.company_metrics[0] : r.company_metrics;
  return { ticker: r.ticker, name: r.name, revenue_ttm: m?.revenue_ttm ?? null, gross_margin: m?.gross_margin ?? null, operating_margin: m?.operating_margin ?? null };
});

export async function peerMedians(reader, co) {
  const manual = manualGroupFor(co);
  const candidates = [];
  if (manual) candidates.push({ level: "group", name: manual.name, load: () => reader.from("companies").select(PEER_COLS).in("ticker", manual.tickers) });
  candidates.push({ level: "industry", name: co.industry, load: () => reader.from("companies").select(PEER_COLS).eq("industry", co.industry).limit(3000) });
  candidates.push({ level: "sector", name: co.sector, load: () => reader.from("companies").select(PEER_COLS).eq("sector", co.sector).limit(5000) });
  for (const [i, c] of candidates.entries()) {
    const rows = flatPeers(await c.load());
    const gross = marginPeers(rows, co.ticker, "gross_margin");
    const operating = marginPeers(rows, co.ticker, "operating_margin");
    const n = Math.max(gross?.n || 0, operating?.n || 0);
    // A hand-picked group is used however small; an industry needs 3.
    if (c.level === "group" ? n > 0 : n >= MIN_MARGIN_PEERS || i === candidates.length - 1) {
      return { group: { level: c.level, name: c.name }, gross, operating };
    }
  }
  return { group: null, gross: null, operating: null };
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
    .map((r) => ({ ...r, cik, url: `${archiveUrl(cik, r.accession)}/${r.primaryDocument}`, fiscalYear: Number(String(r.reportDate || r.filed).slice(0, 4)) }));
}

// The 10-K's text, with the annual report exhibit (Exhibit 13) appended when
// the company files its annual report that way (Wells Fargo and others).
// The filing's index-headers page gives each document's official type.
export function exhibit13Name(headers) {
  const t = String(headers || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  for (const doc of t.split(/<DOCUMENT>/i).slice(1)) {
    const type = doc.match(/<TYPE>\s*([^\s<]+)/i)?.[1];
    const name = doc.match(/<FILENAME>\s*([^\s<]+)/i)?.[1];
    if (/^EX-13(\.\d+)?$/i.test(type || "") && /\.html?$/i.test(name || "")) return name;
  }
  return null;
}

async function loadText(f, get) {
  const k = `text:${f.accession}`;
  if (memory.has(k)) return memory.get(k);
  const html = await get(f.url, "text");
  if (html == null) return null;
  memory.set(`html:${f.accession}`, html);
  // Inline XBRL's hidden header holds only data labels, not text.
  const noHeader = (h) => String(h).replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, " ");
  let full = filingText(noHeader(html));
  const headers = await get(`${archiveUrl(f.cik, f.accession)}/${f.accession}-index-headers.html`, "text");
  const ex = exhibit13Name(headers);
  if (ex && ex !== f.primaryDocument) {
    const exHtml = await get(`${archiveUrl(f.cik, f.accession)}/${ex}`, "text");
    if (exHtml) { full = `${full}\n${filingText(noHeader(exHtml))}`; f.exhibit = ex; }
  }
  memory.set(k, full);
  return full;
}

// Revenue by segment and product line from the latest 10-K's XBRL tags,
// with the company's own names from its label file. null if not tagged.
export async function segmentsFor(f, get) {
  const k = `seg:${f.accession}`;
  if (memory.has(k)) return memory.get(k);
  const html = memory.get(`html:${f.accession}`) ?? await get(f.url, "text");
  let labels = new Map();
  const idx = await get(`${archiveUrl(f.cik, f.accession)}/index.json`);
  const lab = (idx?.directory?.item || []).map((i) => i.name).find((n) => /_lab\.xml$/i.test(n));
  if (lab) labels = parseLabels(await get(`${archiveUrl(f.cik, f.accession)}/${lab}`, "text"));
  const out = segmentRevenue(html, labels);
  memory.set(k, out);
  return out;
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
    per.push({ accession: f.accession, cached: false, sentences: s.length, usd: haiku + sonnet, items: kept });
    usd += haiku + sonnet;
  });
  // The summary: one Sonnet call over the evidence items (about 450
  // characters each). Thinking can add to the output, so it's counted twice.
  const items = filings.reduce((t, f, i) => t + (cached.get(cacheKey(filings, i))?.items?.length ?? per[i].items ?? 0), 0);
  const summaryUsd = ((SUMMARY_ESTIMATE.systemTokens + (Math.min(items, 140) * 450) / SUMMARY_ESTIMATE.charsPerToken) * 2 + SUMMARY_ESTIMATE.outTokens * 2 * 10) / 1e6;
  return { usd: usd + summaryUsd, filings: per, summaryUsd };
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
  const extracted = (await pool(eb, 3, async (b) => {
    const j = await ask(meter, "moat-extract", { system: EXTRACT_SYSTEM, text: extractInput(b, label), format: EXTRACT_SCHEMA, check: (x) => itemsPass(x, b), db });
    return validItems(j, b);
  })).flat();
  // Each quote checked on its own: does it show this kind of advantage?
  const vb = [];
  for (let i = 0; i < extracted.length; i += VERIFY_BATCH) vb.push(extracted.slice(i, i + VERIFY_BATCH));
  const items = (await pool(vb, 4, async (b) => {
    const j = await ask(meter, "moat-verify", { system: VERIFY_SYSTEM, text: verifyInput(b), format: VERIFY_SCHEMA, check: (x) => Array.isArray(x.results), db });
    return applyVerify(b, j);
  })).flat();
  return { items, sentencesRead: sentences.length, kept: chosen.length, extracted: extracted.length, droppedByCheck: extracted.length - items.length };
}

// Reads the filings and stores the combined evidence. Returns the result.
export async function runEvidence(company, { env = process.env, db = adminClient(env), log = () => {}, save = true, progress = () => {} } = {}) {
  if (!env.SEC_USER_AGENT) throw new Error("SEC access is not configured.");
  const started = Date.now();
  const meter = costMeter();
  progress("Finding the latest three annual reports");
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
      progress(`Reading the fiscal ${filings[i].fiscalYear} annual report`);
      r = { ...(await readFiling(filings[i], sentences[i], { meter, db })), tableRows: sentences[i].tableRows ?? 0 };
      fresh.push({ source_key: keys[i], kind: "moat", source: r });
    }
    log(`${filings[i].form} fiscal ${filings[i].fiscalYear}${filings[i].exhibit ? ` + annual report exhibit ${filings[i].exhibit}` : ""}: ${r.sentencesRead} sentences screened (${r.tableRows ?? 0} table rows dropped), ${r.kept} kept, ${r.extracted ?? r.items.length} quotes, ${r.droppedByCheck ?? 0} dropped by the check, ${r.items.length} pieces of evidence${cached.has(keys[i]) ? " (cached)" : ""}`);
    per.push({ ...filings[i], ...r });
  }
  if (meter.failed.length) throw new EvidenceIncomplete(meter.failed);
  progress("Checking every quote against the filings");
  await writeExcerpts(db, company.cik, fresh);
  const inFiling = texts.map((t) => (t == null ? () => false : textIndex(t)));
  const items = combineEvidence(per, { inFiling });
  const segments = await segmentsFor(filings[0], secGetter(env.SEC_USER_AGENT)).catch(() => null);
  progress("Writing a short summary from the quotes");
  const summary = await summarize(company, items, { meter, db, segments });
  if (meter.failed.length) throw new EvidenceIncomplete(meter.failed);
  const cost = meter.total();
  const result = {
    version: EVIDENCE_VERSION, ticker: company.ticker, tenK: { accession: filings[0].accession, filed: filings[0].filed, fiscalYear: filings[0].fiscalYear },
    filings: per.map((f) => ({ accession: f.accession, filed: f.filed, fiscalYear: f.fiscalYear, url: f.url, exhibit: f.exhibit || null, sentencesRead: f.sentencesRead, tableRows: f.tableRows ?? 0, kept: f.kept, extracted: f.extracted ?? null, droppedByCheck: f.droppedByCheck ?? 0, items: f.items.length })),
    items, summary, segments, ranAt: new Date().toISOString(), cost, seconds: Math.round((Date.now() - started) / 1000),
  };
  if (save) await saveEvidence(db, company, result);
  return result;
}

// The top of the Moat page from the checked quotes (lib/valuation/moatSummary.js).
async function summarize(company, items, { meter, db, segments = null }) {
  if (!items.length) return validSummary({ advantages: [], threats: [], generic: [] }, [], segments);
  const j = await ask(meter, "moat-summary", { system: SUMMARY_SYSTEM, text: summaryInput(items, company.name || company.ticker, segments), format: SUMMARY_SCHEMA, check: (x) => summaryPasses(x, items, segments), db });
  return j ? validSummary(j, items, segments) : null;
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
  // Evidence read before the summary existed (or an older summary): the
  // refresh reuses the stored filing reads and only writes the summary.
  if (row.evidence.summary?.version !== SUMMARY_VERSION) return true;
  return !!row.evidence_stale || !!(tenK && row.evidence_10k && tenK.accession !== row.evidence_10k);
}
