// Picks a random sample of judged promises (kept, partly kept, missed) for
// hand checking on /admin/accuracy, spread across companies, categories and
// statuses. Uses the latest run of each company at the current tracker
// version (--all-versions to include older ones). No AI.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/sample-accuracy.mjs [--n=200] [--seed=1] [--name=sample-2026-12-15] [--save] [--all-versions] [--carry-from=sample-2026-12-15]
//
// Verdicts already given in earlier samples (all of them, or --carry-from)
// are kept: a promise with a verdict, matched by promise ID, goes into the new
// sample with that verdict (so it counts in the error rate) and isn't shown
// for review again. Only when its status and actual result are unchanged: a
// verdict on an earlier judgment doesn't carry to a different one.
//
// Without --save it only prints the pool and the sample. Saving needs the
// dataset migration (20261218000000_promise_dataset.sql) and the runs in
// tracker_runs (scripts/backfill-tracker-history.mjs).

import { adminClient } from "../lib/valuation/promiseStore.js";
import { loadRuns, historyAvailable } from "../lib/valuation/datasetStore.js";
import { judgmentRows } from "../lib/valuation/dataset.js";
import { judgedPool, stratifiedSample, carryVerdicts } from "../lib/valuation/accuracy.js";
import { TRACKER_VERSION } from "../lib/valuation/promises.js";

const args = process.argv.slice(2);
const opt = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const n = Number(opt("n", 200));
const seed = Number(opt("seed", 1));
const name = opt("name", `sample-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`);
const allVersions = args.includes("--all-versions");
const save = args.includes("--save");
const carryFrom = opt("carry-from", null);

const db = adminClient();
const { source, runs } = await loadRuns(db, { latestOnly: true });
console.log(`Source: ${source}`);
const all = [];
for (const run of runs) {
  const rows = judgmentRows(run.result, { id: run.id, computedAt: run.computedAt });
  const judged = judgedPool(rows);
  const used = allVersions || run.result.version === TRACKER_VERSION;
  console.log(`  ${run.result.ticker.padEnd(5)} tracker version ${run.result.version}: ${rows.length} promises, ${judged.length} judged${used ? "" : " (older version: left out)"}`);
  if (used) all.push(...rows);
}
const pool = judgedPool(all);
const tally = (xs, k) => Object.entries(xs.reduce((m, r) => ((m[r[k]] = (m[r[k]] || 0) + 1), m), {})).sort().map(([a, b]) => `${a} ${b}`).join(", ");
console.log(`\nPool: ${pool.length} judged promises from ${new Set(pool.map((r) => r.ticker)).size} companies`);
console.log(`  by status: ${tally(pool, "status")}`);
console.log(`  by category: ${tally(pool, "category")}`);
console.log(`  by confidence: ${tally(pool, "confidence")}`);
// Earlier verdicts, by promise ID.
let carried = new Map();
let changedSince = 0;
if (await historyAvailable(db)) {
  let q = db.from("accuracy_samples").select("id, sample_name, judgment_id");
  if (carryFrom) q = q.eq("sample_name", carryFrom);
  const { data: prev, error } = await q.limit(10000);
  if (error) throw new Error(error.message);
  if (prev.some((x) => x.sample_name === name)) { console.error(`A sample named "${name}" already exists; pick another --name.`); process.exit(1); }
  const reviews = new Map();
  for (let i = 0; i < prev.length; i += 200) {
    const { data, error: e } = await db.from("accuracy_reviews").select("sample_id, verdict, note, reviewer, reviewed_at").in("sample_id", prev.slice(i, i + 200).map((x) => x.id));
    if (e) throw new Error(e.message);
    for (const r of data) reviews.set(r.sample_id, r);
  }
  const reviewed = prev.filter((x) => reviews.has(x.id));
  const judged = new Map();
  for (let i = 0; i < reviewed.length; i += 200) {
    const { data, error: e } = await db.from("tracker_judgments").select("id, promise_id, status, actual_value").in("id", reviewed.slice(i, i + 200).map((x) => x.judgment_id));
    if (e) throw new Error(e.message);
    for (const j of data) judged.set(j.id, j);
  }
  const previous = reviewed.map((x) => { const j = judged.get(x.judgment_id); return j && { promise_id: j.promise_id, status: j.status, actual_value: j.actual_value, review: reviews.get(x.id) }; }).filter(Boolean);
  ({ carried, changed: changedSince } = carryVerdicts(previous, pool));
}
console.log(`\nEarlier verdicts kept: ${carried.size}${changedSince ? ` (${changedSince} more whose judgment has changed since; those go back for review)` : ""}`);
const fresh = stratifiedSample(pool.filter((r) => !carried.has(r.promise_id)), Math.max(0, n - carried.size), seed);
const sample = [...[...carried.values()].map((c) => c.row), ...fresh];
console.log(`\nSample "${name}" (seed ${seed}): ${sample.length}${sample.length < n ? ` (the whole pool; fewer than ${n} judged promises)` : ""}`);
console.log(`  by company: ${tally(sample, "ticker")}`);
console.log(`  by status: ${tally(sample, "status")}`);
console.log(`  by category: ${tally(sample, "category")}`);
console.log(`  by confidence: ${tally(sample, "confidence")}`);

if (!save) { console.log("\nNot saved (add --save)."); process.exit(0); }
if (!(await historyAvailable(db)) || sample.some((r) => r.run_id == null)) {
  console.error("\nCan't save: apply 20261218000000_promise_dataset.sql and run scripts/backfill-tracker-history.mjs first.");
  process.exit(1);
}
// The judgment rows' database ids for these runs and promises.
const ids = new Map();
for (const runId of new Set(sample.map((r) => r.run_id))) {
  const { data, error } = await db.from("tracker_judgments").select("id, promise_id").eq("run_id", runId);
  if (error) throw new Error(error.message);
  for (const j of data) ids.set(`${runId}|${j.promise_id}`, j.id);
}
const rows = sample.map((r, i) => ({ sample_name: name, judgment_id: ids.get(`${r.run_id}|${r.promise_id}`), position: i + 1, cik: r.cik, ticker: r.ticker, category: r.category, metric: r.metric, status: r.status, confidence: r.confidence }));
if (rows.some((r) => !r.judgment_id)) { console.error("Some judgments aren't in tracker_judgments; run the backfill first."); process.exit(1); }
const { data: inserted, error } = await db.from("accuracy_samples").insert(rows).select("id, judgment_id");
if (error) { console.error(error.message); process.exit(1); }
const sampleId = new Map(inserted.map((x) => [x.judgment_id, x.id]));
const copies = [...carried.values()].map(({ row, review }) => ({
  sample_id: sampleId.get(ids.get(`${row.run_id}|${row.promise_id}`)), verdict: review.verdict, note: review.note, reviewer: review.reviewer, reviewed_at: review.reviewed_at,
}));
if (copies.length) {
  const { error: e2 } = await db.from("accuracy_reviews").insert(copies);
  if (e2) { console.error(`Sample saved, but the earlier verdicts weren't copied: ${e2.message}`); process.exit(1); }
}
console.log(`\nSaved ${rows.length} items as "${name}" (${copies.length} with earlier verdicts, ${rows.length - copies.length} to review). Review them at /admin/accuracy?sample=${name}`);
