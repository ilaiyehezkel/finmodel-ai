// The promise tracker as a dataset: flat rows for promises, judgments,
// guidance chains and scores, point-in-time ("as of") scores that only use
// what was public on each date, and confidence labels. Pure functions: no
// database, no network, no AI. See docs/dataset.md for every column.

import { trackScore, codeCheckable, promiseGroup, METRICS, SILENT_LAUNCH, shiftDays } from "./promises.js";

// Bumped when the exported columns change (not the tracker's own rules,
// which are TRACKER_VERSION).
export const DATASET_SCHEMA_VERSION = 1;

export const CONFIDENCE = { code: "checked in code", ai: "AI judged" };
const RESOLVED = new Set(["kept", "partly", "missed"]);

// "checked in code": a number compared in code with SEC financial data or
// with a figure inside an exact quote from a later filing, a deadline that
// hasn't passed, or a fixed rule. "AI judged": the AI read later filings
// and decided (launches, qualitative goals, vague targets).
export function confidenceOf(p) {
  if (p.actual?.source === "sec-data" || (codeCheckable(p) && p.evidence?.some((e) => e.kind === "sec-data"))) return { confidence: CONFIDENCE.code, basis: "sec-data" };
  if (codeCheckable(p) && p.status === "cant-verify" && !p.evidence?.length) return { confidence: CONFIDENCE.code, basis: "sec-data-missing" };
  if (p.actual?.source === "filing" && p.actual.value != null) return { confidence: CONFIDENCE.code, basis: "number-in-exact-quote" };
  if (p.status === "too-early") return { confidence: CONFIDENCE.code, basis: "deadline-not-passed" };
  if (p.silent) return { confidence: CONFIDENCE.code, basis: "rule-never-mentioned-again" };
  return { confidence: CONFIDENCE.ai, basis: "ai-read-later-filings" };
}

// "https://www.sec.gov/Archives/edgar/data/21344/000162828026010047/" →
// "0001628280-26-010047".
export function accessionFromUrl(url) {
  const m = String(url || "").match(/\/data\/\d+\/(\d{10})(\d{2})(\d{6})(?:\/|$)/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// When a result became public: the latest filing among the evidence it rests
// on. `filedOf(accession)` gives a filing's date for SEC-data evidence saved
// without one. Returns { date, estimated } or null (not resolved, or no
// date can be placed).
const FILING_LAG_DAYS = 90; // the longest 10-K deadline: a safe upper bound
export function resultPublic(p, { filedOf = () => null } = {}) {
  if (!RESOLVED.has(p.status)) return null;
  if (p.silent && p.deadline?.date) return { date: shiftDays(p.deadline.date, SILENT_LAUNCH.windowDays), estimated: false };
  let date = null;
  let estimated = false;
  for (const e of p.evidence || []) {
    let d = e.filed || null;
    if (!d && e.kind === "sec-data") d = filedOf(accessionFromUrl(e.url));
    if (!d && e.kind === "sec-data" && p.deadline?.date) { d = shiftDays(p.deadline.date, FILING_LAG_DAYS); estimated = true; }
    if (d && (!date || d > date)) date = d;
  }
  return date ? { date, estimated } : null;
}

export const chainId = (cik, p) => (p.chain?.length ? `${cik}:${p.metric}:${p.deadline?.kind || "none"}:${p.deadline?.ends || "none"}:${p.adjusted ? "adjusted" : "reported"}` : null);

const num = (x) => (x == null || Number.isNaN(Number(x)) ? null : Number(x));
const first = (xs) => (xs && xs.length ? xs[0] : null);

// One row per promise and run: what was promised, when it was public, and
// the judgment.
export function judgmentRows(result, run) {
  return (result.promises || []).map((p) => {
    const c = confidenceOf(p);
    const pub = resultPublic(p, { filedOf: run.filedOf });
    const ev = (p.evidence || []).filter((e) => e.quote || e.kind === "sec-data");
    return {
      run_id: run.id ?? null,
      promise_id: p.id,
      chain_id: chainId(result.cik, p),
      cik: result.cik,
      ticker: result.ticker,
      tracker_version: result.version,
      computed_at: run.computedAt,
      category: promiseGroup(p),
      metric: p.metric,
      metric_label: METRICS[p.metric]?.label || p.metric,
      item: p.item || null,
      source_form: p.filing?.form || null,
      source_label: p.filing?.label || null,
      accession: p.filing?.accession || null,
      filing_url: p.filing?.url || null,
      date_made: p.dateMade,
      quote: p.quote,
      target_text: p.target?.text ?? null,
      target_low: num(p.target?.lo),
      target_high: num(p.target?.hi),
      unit: p.target?.unit ?? null,
      comparison: p.target?.kind ?? null,
      adjusted: !!p.adjusted,
      deadline_kind: p.deadline?.kind ?? null,
      deadline_period_end: p.deadline?.ends ?? null,
      deadline_date: p.deadline?.date ?? null,
      status: p.status,
      confidence: c.confidence,
      confidence_basis: c.basis,
      actual_value: num(p.actual?.value),
      actual_text: p.actual?.text ?? null,
      actual_source: p.actual?.source ?? null,
      result_public_date: pub?.date ?? null,
      result_date_estimated: pub ? pub.estimated : null,
      evidence_quote: first(ev)?.quote ?? first(ev)?.label ?? null,
      evidence_url: first(ev)?.url ?? null,
      evidence_filed: first(ev)?.filed ?? null,
      evidence_count: ev.length,
      one_time_item: !!p.oneTime,
      note: p.note ?? null,
      older_than_5y: !!p.older,
      previous_ceo: !!p.previousCeo,
      times_said: 1 + (p.repeats?.length || 0),
      evidence: ev.map(({ kind, quote, label, url, filed, accession }) => ({ kind, quote: quote ?? null, label: label ?? null, url: url ?? null, filed: filed ?? null, accession: accession ?? null })),
    };
  });
}

// One row per step of a guidance chain (original, raised, lowered…).
export function chainRows(result, run) {
  const out = [];
  for (const p of result.promises || []) {
    const id = chainId(result.cik, p);
    if (!id) continue;
    p.chain.forEach((s, i) => out.push({
      run_id: run.id ?? null,
      chain_id: id,
      promise_id: p.id,
      cik: result.cik,
      ticker: result.ticker,
      tracker_version: result.version,
      computed_at: run.computedAt,
      metric: p.metric,
      deadline_period_end: p.deadline?.ends ?? null,
      step: i + 1,
      date_given: s.date,
      accession: s.accession ?? null,
      filing_url: s.url ?? null,
      change: s.change ?? null,
      times_reaffirmed: s.reaffirmed ?? 0,
      target_text: s.target?.text ?? null,
      target_low: num(s.target?.lo),
      target_high: num(s.target?.hi),
      unit: s.target?.unit ?? null,
      adjusted: !!s.adjusted,
      quote: s.quote ?? null,
    }));
  }
  return out;
}

// ── As-of scores ────────────────────────────────────────────────

export function quarterEnds(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4));
  for (; ; y++) {
    for (const md of ["03-31", "06-30", "09-30", "12-31"]) {
      const d = `${y}-${md}`;
      if (d < from) continue;
      if (d > to) return out;
      out.push(d);
    }
  }
}

// The promises as they stood on `asOf`, using only filings public by then:
// a promise counts once the filing that made it was public, and its result
// once the filing reporting it was public. Before that the promise is
// "too-early" (deadline not passed) or "awaiting-result". Older-than-five-
// years is measured from `asOf`; the look-back is the run's (5 or 10
// years).
export function promisesAsOf(result, asOf, { filedOf } = {}) {
  const lookback = shiftDays(asOf, -365 * (result.years === 10 ? 10 : 5) - 3);
  const fiveYears = shiftDays(asOf, -365 * 5 - 1);
  const out = [];
  for (const p of result.promises || []) {
    if (!p.dateMade || p.dateMade > asOf || p.dateMade < lookback) continue;
    const pub = resultPublic(p, { filedOf });
    const known = RESOLVED.has(p.status) && pub && pub.date <= asOf;
    const status = known ? p.status : p.deadline?.date && p.deadline.date > asOf ? "too-early" : "awaiting-result";
    // Guidance given after asOf isn't known yet: the chain stops there.
    const chain = p.chain?.filter((s) => !s.date || s.date <= asOf);
    const oneTime = p.oneTime && (!p.oneTime.filed || p.oneTime.filed <= asOf) ? p.oneTime : undefined;
    const { older, ...rest } = p;
    out.push({ ...rest, status, chain, oneTime, ...(p.dateMade < fiveYears ? { older: true } : {}) });
  }
  return out;
}

export function asOfScore(result, asOf, opts = {}) {
  const ps = promisesAsOf(result, asOf, opts);
  const s = trackScore(ps, { asOf });
  return {
    as_of: asOf,
    score: s.score,
    band: s.band,
    resolved: s.resolved,
    kept: s.counts.kept,
    partly: s.counts.partly,
    missed: s.counts.missed,
    promises_known: ps.length,
    awaiting_result: ps.filter((p) => p.status === "awaiting-result").length,
  };
}

// Every quarter end from the first filing read (or `from`) to the run date.
export function asOfRows(result, run, { from, to } = {}) {
  const start = from || result.firstFiled || shiftDays(run.computedAt.slice(0, 10), -3650);
  const end = to || run.computedAt.slice(0, 10);
  return quarterEnds(start, end).map((d) => ({
    run_id: run.id ?? null,
    cik: result.cik,
    ticker: result.ticker,
    tracker_version: result.version,
    computed_at: run.computedAt,
    coverage_start: result.firstFiled ?? null,
    ...asOfScore(result, d, { filedOf: run.filedOf }),
  }));
}

export function runRow(result, run) {
  const rec = trackScore(result.promises || [], { asOf: result.asOf });
  return {
    cik: result.cik,
    ticker: result.ticker,
    tracker_version: result.version,
    computed_at: run.computedAt,
    latest_accession: result.latestAccession ?? null,
    coverage_start: result.firstFiled ?? null,
    coverage_end: result.lastFiled ?? null,
    years: result.years ?? null,
    filings_read: result.filingsRead ?? null,
    score: rec.score ?? null,
    band: rec.band ?? null,
    resolved: rec.resolved ?? null,
    kept: rec.counts.kept,
    partly: rec.counts.partly,
    missed: rec.counts.missed,
    promises: (result.promises || []).length,
    cost_usd: result.cost?.usd ?? null,
  };
}
