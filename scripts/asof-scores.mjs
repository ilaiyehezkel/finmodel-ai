// Prints point-in-time ("as of") track record scores: for each quarter end,
// the score using only filings that were public on that date. Uses saved
// tracker results and cached data only: no AI, no cost.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/asof-scores.mjs TSLA KO [--since=2022-01-01]

import { adminClient } from "../lib/valuation/promiseStore.js";
import { loadRuns, filedLookup } from "../lib/valuation/datasetStore.js";
import { asOfRows } from "../lib/valuation/dataset.js";

const args = process.argv.slice(2);
const tickers = args.filter((a) => !a.startsWith("--")).map((t) => t.toUpperCase());
const since = args.find((a) => a.startsWith("--since="))?.slice(8) || "2022-01-01";
const db = adminClient();
const { source, runs } = await loadRuns(db, { latestOnly: true });
console.log(`Source: ${source}\n`);
for (const t of tickers) {
  const run = runs.find((r) => r.result.ticker === t);
  if (!run) { console.log(`${t}: no saved result\n`); continue; }
  const r = run.result;
  const filedOf = await filedLookup(db, [r]);
  const rows = asOfRows(r, { id: run.id, computedAt: run.computedAt, filedOf }, { from: since });
  console.log(`${t} — tracker version ${r.version}, computed ${String(run.computedAt).slice(0, 10)}, filings from ${r.firstFiled} (${r.years} years)`);
  console.log("  as of        score  band              kept  partly  missed (flagged late)  overdue, unconfirmed  promises  awaiting");
  for (const x of rows) {
    console.log(`  ${x.as_of}   ${x.score == null ? "  —" : String(x.score).padStart(3)}    ${(x.band || "not enough data").padEnd(16)} ${String(x.kept).padStart(5)}  ${String(x.partly).padStart(6)}  ${String(x.missed).padStart(6)} (${x.missed_overdue})${" ".repeat(Math.max(1, 14 - String(x.missed_overdue).length))}${String(x.overdue_unconfirmed).padStart(7)}${" ".repeat(14)}${String(x.promises_known).padStart(8)}  ${String(x.awaiting_result).padStart(8)}`);
  }
  console.log("");
}
