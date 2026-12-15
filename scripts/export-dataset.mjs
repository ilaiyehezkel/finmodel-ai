// Exports the promise tracker dataset to CSV and Parquet: scores, as-of
// scores, promises, results (judgments) and guidance chains. Admin only: it
// needs the service-role key, which only the server and the owner have, and
// writes to a local folder that git ignores (exports/). No AI.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/export-dataset.mjs [--out=exports/2026-12-15]
//
// Reads the append-only history tables (every run, every tracker version).
// Before the dataset migration is applied, it builds the same rows from each
// company's latest saved result instead (and says so). Columns: docs/dataset.md.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parquetWriteFile } from "hyparquet-writer";
import { adminClient } from "../lib/valuation/promiseStore.js";
import { historyAvailable, loadRuns, filedLookup } from "../lib/valuation/datasetStore.js";
import { judgmentRows, chainRows, asOfRows, runRow, DATASET_SCHEMA_VERSION } from "../lib/valuation/dataset.js";
import { COLUMNS, toCsv, parquetColumns } from "../lib/valuation/exportFormat.js";

const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6) || path.join("exports", new Date().toISOString().slice(0, 10));
if (!path.resolve(out).startsWith(path.resolve("exports"))) { console.error("Write exports under exports/ (ignored by git), never into the app or public folders."); process.exit(1); }
const db = adminClient();
if (!db) { console.error("Needs the service-role key (admin only)."); process.exit(1); }

async function all(table, order) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select("*").order(order).order("id").range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

let tables;
let source;
if (await historyAvailable(db)) {
  source = "history tables (every run)";
  const runs = await all("tracker_runs", "computed_at");
  const judgments = await all("tracker_judgments", "run_id");
  tables = {
    scores: runs.map(({ id, result, inserted_at, ...r }) => ({ run_id: id, ...r })),
    asof_scores: await all("tracker_asof_scores", "run_id"),
    promises: judgments,
    results: judgments,
    guidance_chains: await all("tracker_chain_steps", "run_id"),
  };
} else {
  const loaded = await loadRuns(db, { latestOnly: true });
  source = loaded.source;
  tables = { scores: [], asof_scores: [], promises: [], results: [], guidance_chains: [] };
  for (const run of loaded.runs) {
    const ctx = { id: null, computedAt: run.computedAt, filedOf: await filedLookup(db, [run.result]) };
    tables.scores.push({ run_id: null, ...runRow(run.result, ctx) });
    tables.asof_scores.push(...asOfRows(run.result, ctx));
    const j = judgmentRows(run.result, ctx);
    tables.promises.push(...j);
    tables.results.push(...j);
    tables.guidance_chains.push(...chainRows(run.result, ctx));
  }
}

mkdirSync(out, { recursive: true });
for (const [name, rows] of Object.entries(tables)) {
  writeFileSync(path.join(out, `${name}.csv`), toCsv(name, rows));
  parquetWriteFile({ filename: path.join(out, `${name}.parquet`), columnData: parquetColumns(name, rows) });
  console.log(`${name.padEnd(16)} ${String(rows.length).padStart(6)} rows, ${Object.keys(COLUMNS[name]).length} columns`);
}
writeFileSync(path.join(out, "README.txt"), `FinModel promise tracker dataset\nSchema version ${DATASET_SCHEMA_VERSION}. Exported ${new Date().toISOString()} from ${source}.\nColumns: docs/dataset.md in the repository.\n`);
console.log(`\nSource: ${source}\nWritten to ${out}/ (CSV and Parquet).`);
