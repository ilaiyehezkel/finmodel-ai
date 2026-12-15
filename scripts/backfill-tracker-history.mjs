// Copies every company's saved tracker result (management_promises) into the
// append-only history tables, once the dataset migration
// (20261218000000_promise_dataset.sql) is applied. Safe to run again: a run
// already saved (same company, tracker version and time) is skipped. No AI.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/backfill-tracker-history.mjs

import { adminClient } from "../lib/valuation/promiseStore.js";
import { saveHistory, historyAvailable } from "../lib/valuation/datasetStore.js";

const db = adminClient();
if (!db) { console.error("No service-role client: check the Supabase variables."); process.exit(1); }
if (!(await historyAvailable(db))) { console.error("The dataset tables don't exist yet. Apply supabase/migrations/20261218000000_promise_dataset.sql first."); process.exit(1); }
const { data, error } = await db.from("management_promises").select("ticker, updated_at, result").order("ticker");
if (error) { console.error(error.message); process.exit(1); }
for (const r of data) {
  const s = await saveHistory(db, r.result, { computedAt: r.result.ranAt || r.updated_at });
  console.log(`${r.ticker}: tracker version ${r.result.version}, ${r.result.promises.length} promises — ${s.skipped ? "already saved" : `saved as run ${s.runId}`}`);
}
