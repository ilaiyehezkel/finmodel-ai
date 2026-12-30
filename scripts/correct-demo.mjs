// Applies the hand-checked corrections to the public demo's files and works
// out again everything that depends on them (lib/valuation/demoCorrections.js).
//
//   npm run demo:correct              write app/demo/snapshot/*.json
//   npm run demo:correct -- --print   only print the key figures
//
// Reads only files in app/demo/corrections: no network, no database, no AI.
// The inputs are the files as published in commit 549144f, so it can be run
// again after an entry changes. After the next data update and
// npm run demo:snapshot these corrections no longer apply.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { correctSnapshot } from "../lib/valuation/demoCorrections.js";
import { snapshotProblems } from "../lib/valuation/demoSnapshot.js";
import { headline } from "../lib/valuation/promises.js";
import { DEMO_COMPANIES } from "../lib/valuation/demoCompanies.js";

const read = (path) => JSON.parse(readFileSync(new URL(`../app/demo/${path}`, import.meta.url), "utf8"));
const out = DEMO_COMPANIES.map(({ ticker }) => {
  const growth = `corrections/inputs/${ticker}-growth.json`;
  const inputs = read(`corrections/inputs/${ticker}.json`);
  if (existsSync(new URL(`../app/demo/${growth}`, import.meta.url))) inputs.growth = read(growth);
  const data = correctSnapshot(inputs, read(`corrections/${ticker}.json`));
  const problems = snapshotProblems(data);
  if (problems.length) throw new Error(`${ticker}: ${problems.join("; ")}`);
  const r = data.dcf.result;
  const t = data.management.tracker;
  console.log(`${ticker}: DCF ${[r.low, r.base, r.high].map((v) => v.toFixed(2)).join(" / ")} (range ${r.fullLow?.toFixed(2)} to ${r.fullHigh?.toFixed(2)})`);
  console.log(`  ${headline(t.promises)} ${JSON.stringify(t.record.counts)}`);
  return data;
});
if (process.argv.includes("--print")) console.log("Nothing saved (--print).");
else {
  for (const s of out) writeFileSync(new URL(`../app/demo/snapshot/${s.ticker}.json`, import.meta.url), `${JSON.stringify(s, null, 1)}\n`);
  console.log(`Saved ${out.length} files in app/demo/snapshot.`);
}
