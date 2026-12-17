import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planNights, pickWithinBudget, trackerNeed, moatNeed, PREREAD_DEFAULTS } from "./preread.js";

test("pre-read stays under the nightly cap and plans the nights", () => {
  assert.equal(PREREAD_DEFAULTS.maxSpend, 1);
  assert.equal(PREREAD_DEFAULTS.limit, 100);
  assert.equal(pickWithinBudget(0.86, 0.14, 1), true);
  assert.equal(pickWithinBudget(0.87, 0.14, 1), false, "stops as soon as the next company would go over $1");
  assert.deepEqual(planNights(100, 0.2, 1), { total: 20, perNight: 5, nights: 20 });
  assert.equal(planNights(0, 0.2, 8).nights, 0);
});

test("the pre-read workflow is off until switched on, capped and time-limited", () => {
  const y = readFileSync(new URL("../../.github/workflows/preread.yml", import.meta.url), "utf8");
  assert.match(y, /if: vars\.PREREAD_ENABLED == 'true'/);
  assert.match(y, /timeout-minutes: \d+/);
  assert.match(y, /--limit=100\b/);
  assert.match(y, /--max-spend=1\b/);
  assert.match(y, /cancel-in-progress: false/);
  const script = readFileSync(new URL("../../scripts/preread.mjs", import.meta.url), "utf8");
  assert.match(script, /process\.env\.AI_BACKGROUND = "1"/);
  assert.match(script, /process\.env\.AI_RUN_CAP_USD = String\(MAX_SPEND\)/);
});

test("after a company is covered, only a new 10-K or 10-Q brings it back", () => {
  const saved = { lastFiled: "2026-10-28" };
  assert.equal(trackerNeed(null, []), "new");
  assert.equal(trackerNeed(saved, [{ form: "8-K", filed: "2026-12-01" }, { form: "DEF 14A", filed: "2026-12-02" }]), null);
  assert.equal(trackerNeed(saved, [{ form: "10-Q", filed: "2026-10-28" }]), null);
  assert.equal(trackerNeed(saved, [{ form: "8-K", filed: "2026-11-02" }, { form: "10-Q", filed: "2026-11-01" }]), "refresh");
  assert.equal(trackerNeed(saved, [{ form: "10-K", filed: "2027-02-20" }]), "refresh");
  assert.equal(moatNeed(null, { accession: "a" }), "new");
  assert.equal(moatNeed({ evidence: {}, evidence_10k: "a" }, { accession: "a" }), null);
  assert.equal(moatNeed({ evidence: {}, evidence_10k: "a" }, { accession: "b" }), "refresh");
  assert.equal(moatNeed({ evidence: {} }, null), null);
});
