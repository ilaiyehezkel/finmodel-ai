// Picks a random sample of judged promises (kept, partly kept, missed) for
// hand checking on /admin/accuracy, spread across companies, categories and
// statuses. Uses the latest run of each company at the current tracker
// version (--all-versions to include older ones). No AI.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/sample-accuracy.mjs [--n=200] [--seed=1] [--name=sample-2026-12-15] [--save] [--all-versions]
//
// Without --save it only prints the pool and the sample. Saving needs the
// dataset migration (20261218000000_promise_dataset.sql) and the runs in
// tracker_runs (scripts/backfill-tracker-history.mjs).

import { adminClient } from "../lib/valuation/promiseStore.js";
import { loadRuns, historyAvailable } from "../lib/valuation/datasetStore.js";
import { judgmentRows } from "../lib/valuation/dataset.js";
import { judgedPool, stratifiedSample } from "../lib/valuation/accuracy.js";
import { TRACKER_VERSION } from "../lib/valuation/promises.js";

const args = process.argv.slice(2);
const opt = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const n = Number(opt("n", 200));
const seed = Number(opt("seed", 1));
const name = opt("name", `sample-${new Date().toISOString().slice(0, 10)}`);
const allVersions = args.includes("--all-versions");
const save = args.includes("--save");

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
const sample = stratifiedSample(pool, n, seed);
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
const { error } = await db.from("accuracy_samples").insert(rows);
if (error) { console.error(error.message); process.exit(1); }
console.log(`\nSaved ${rows.length} items as "${name}". Review them at /admin/accuracy?sample=${name}`);
