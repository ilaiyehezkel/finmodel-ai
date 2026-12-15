// Saving and reading the tracker dataset (service role only). Every run is
// appended: tracker_runs, tracker_judgments, tracker_chain_steps and
// tracker_asof_scores never get updated or deleted (the database grants only
// SELECT and INSERT on them). See docs/dataset.md.

import { runRow, judgmentRows, chainRows, asOfRows, accessionFromUrl } from "./dataset.js";

const CHUNK = 500;
async function insertAll(db, table, rows) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await db.from(table).insert(rows.slice(i, i + CHUNK));
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

// Filing dates for SEC-data evidence saved without one, from the filings
// table: accession → filed.
export async function filedLookup(db, results) {
  const accs = new Set();
  for (const r of results) for (const p of r.promises || []) for (const e of p.evidence || []) {
    if (e.kind === "sec-data" && !e.filed) { const a = accessionFromUrl(e.url); if (a) accs.add(a); }
  }
  const map = new Map();
  const list = [...accs];
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await db.from("filings").select("accession, filed").in("accession", list.slice(i, i + 200));
    if (error) throw new Error(`filings: ${error.message}`);
    for (const f of data || []) map.set(f.accession, f.filed);
  }
  return (a) => (a ? map.get(a) || null : null);
}

// Appends one run. `computedAt` defaults to the run's own time. A run with
// the same company, version and time already saved is skipped (re-saving
// the same result never duplicates it).
export async function saveHistory(db, result, { computedAt = result.ranAt || new Date().toISOString(), filedOf } = {}) {
  const { data: existing, error: e0 } = await db.from("tracker_runs").select("id").eq("cik", result.cik).eq("tracker_version", result.version).eq("computed_at", computedAt).maybeSingle();
  if (e0) throw new Error(`tracker_runs: ${e0.message}`);
  if (existing) return { runId: existing.id, skipped: true };
  const lookup = filedOf || (await filedLookup(db, [result]));
  const base = { computedAt, filedOf: lookup };
  const { data: run, error } = await db.from("tracker_runs").insert({ ...runRow(result, base), result }).select("id").single();
  if (error) throw new Error(`tracker_runs: ${error.message}`);
  const ctx = { ...base, id: run.id };
  await insertAll(db, "tracker_judgments", judgmentRows(result, ctx));
  await insertAll(db, "tracker_chain_steps", chainRows(result, ctx));
  // Columns added by later migrations: until they're applied, keep the
  // history without them rather than lose the rows.
  let asof = asOfRows(result, ctx);
  for (let tries = 0; ; tries++) {
    try {
      await insertAll(db, "tracker_asof_scores", asof);
      break;
    } catch (e) {
      const col = ["missed_overdue", "overdue_unconfirmed"].find((c) => e.message.includes(c));
      if (!col || tries > 2) throw e;
      console.warn(`tracker_asof_scores.${col} missing: apply the dataset migrations (see docs/dataset.md)`);
      asof = asof.map(({ [col]: _drop, ...r }) => r);
    }
  }
  return { runId: run.id, skipped: false };
}

// True when the dataset tables exist (the migration has been applied).
export async function historyAvailable(db) {
  // A plain select: a HEAD request doesn't report a missing table.
  const { error } = await db.from("tracker_runs").select("id").limit(1);
  return !error;
}

// Every saved run's result (all versions, all times), oldest first; or,
// before the migration is applied, the latest result per company from
// management_promises.
export async function loadRuns(db, { latestOnly = false } = {}) {
  if (await historyAvailable(db)) {
    const out = [];
    for (let from = 0; ; from += 200) {
      const { data, error } = await db.from("tracker_runs").select("id, cik, computed_at, tracker_version, result").order("computed_at").range(from, from + 199);
      if (error) throw new Error(`tracker_runs: ${error.message}`);
      if (!data?.length) break;
      out.push(...data.map((r) => ({ id: r.id, computedAt: r.computed_at, result: r.result })));
      if (data.length < 200) break;
    }
    if (!latestOnly) return { source: "history", runs: out };
    const latest = new Map();
    for (const r of out) latest.set(r.result.cik, r);
    return { source: "history", runs: [...latest.values()] };
  }
  const { data, error } = await db.from("management_promises").select("cik, updated_at, result");
  if (error) throw new Error(`management_promises: ${error.message}`);
  return { source: "latest-only (dataset migration not applied)", runs: (data || []).map((r) => ({ id: null, computedAt: r.result.ranAt || r.updated_at, result: r.result })) };
}
