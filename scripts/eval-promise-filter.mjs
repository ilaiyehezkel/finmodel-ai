// Checks that a model is good enough to filter passages for the promise
// tracker: it must keep every labeled promise and drop most boilerplate.
//
//   node --env-file=.env.local scripts/eval-promise-filter.mjs [model ...]
//
// Default: the tracker filter model (MODELS.haiku). Passes when recall on promises is
// 100% (a dropped promise is lost for good) and at least 80% of the
// non-promises are dropped (they only cost extraction tokens). Prints the
// result and cost per model. Counts toward the monthly AI cap. Never prints any key.

import { costOf } from "../lib/claude.js";
import { aiDirect } from "../lib/ai/index.js";
import { FILTER_SYSTEM, filterInput } from "../lib/valuation/promises.js";
import { MODELS } from "../lib/ai/config.js";

const PROMISES = [
  "Forecasting third-quarter 2025 revenue of $12.6 billion to $13.6 billion; expecting third-quarter EPS attributable to Intel of $(0.24) and non-GAAP EPS attributable to Intel of $0.00.",
  "Business Outlook: Q3 2024 GAAP Non-GAAP | Gross Margin 34.5% 38.0%",
  "We expect fourth quarter 2025 total revenue to be in the range of $56-59 billion.",
  "We currently expect 2025 capital expenditures, including principal payments on finance leases, to be in the range of $70-72 billion.",
  "In 2025, the company is targeting gross capital expenditures between $20 billion and $23 billion and net capital spending between $12 billion and $14 billion.",
  "For 2026, the Company expects to deliver organic revenue growth of 5% to 6% and comparable EPS growth of 7% to 8%.",
  "We plan to begin volume production of Cybercab in 2026.",
  "We expect to open approximately 120 new restaurants in fiscal 2026.",
  "The transaction is expected to close in the first half of 2027, subject to regulatory approvals and other customary closing conditions.",
  "The company expects to generate $1 billion in savings in non-variable cost of sales in 2025.",
  "We remain committed to reducing our net debt to below 2.5 times EBITDA by the end of fiscal 2026.",
  "We intend to repurchase at least $10 billion of our common stock during 2026.",
];
const NOISE = [
  "Actual results may differ materially from those expressed in forward-looking statements due to risks and uncertainties.",
  "We may from time to time repurchase shares in the open market or in privately negotiated transactions.",
  "We believe our existing cash and cash equivalents will be sufficient to meet our liquidity needs for at least the next 12 months.",
  "Revenue increased 12% year over year, driven by higher volumes in our Americas segment.",
  "We continue to monitor the macroeconomic environment and its potential impact on demand.",
  "The adoption of ASU 2023-07 is not expected to have a material impact on our consolidated financial statements.",
  "Gross margin was 46.2% compared to 45.9% in the prior-year quarter.",
  "We could be adversely affected by changes in tax laws in the jurisdictions in which we operate.",
  "We will continue to invest in innovation to drive long-term growth.",
  "Operating expenses decreased 3% due to lower headcount and restructuring benefits.",
];

const items = [...PROMISES.map((t, i) => ({ id: `P${i + 1}`, text: t })), ...NOISE.map((t, i) => ({ id: `N${i + 1}`, text: t }))]
  .sort((a, b) => a.text.localeCompare(b.text));
const models = process.argv.slice(2).length ? process.argv.slice(2) : [MODELS.haiku];
let allPass = true;

for (const model of models) {
  const body = {
    model, max_tokens: 1000, system: FILTER_SYSTEM,
    messages: [{ role: "user", content: filterInput(items) }],
    output_config: { format: { type: "json_schema", schema: { type: "object", properties: { keep: { type: "array", items: { type: "string" } } }, required: ["keep"], additionalProperties: false } } },
  };
  if (model.includes("haiku")) body.thinking = { type: "disabled" };
  const r = await aiDirect("eval", body);
  const keep = new Set(JSON.parse(r.text).keep);
  const kept = PROMISES.filter((_, i) => keep.has(`P${i + 1}`)).length;
  const dropped = NOISE.filter((_, i) => !keep.has(`N${i + 1}`)).length;
  const pass = kept === PROMISES.length && dropped / NOISE.length >= 0.8;
  allPass &&= pass;
  console.log(`${model}: kept ${kept}/${PROMISES.length} promises, dropped ${dropped}/${NOISE.length} non-promises · $${costOf(r.model, r.usage).toFixed(5)} · ${pass ? "PASS" : "FAIL"}`);
  const missed = PROMISES.filter((_, i) => !keep.has(`P${i + 1}`));
  for (const m of missed) console.log(`  dropped promise: ${m}`);
  const leaked = NOISE.filter((_, i) => keep.has(`N${i + 1}`));
  for (const m of leaked) console.log(`  kept non-promise: ${m}`);
}
process.exitCode = allPass ? 0 : 1;
