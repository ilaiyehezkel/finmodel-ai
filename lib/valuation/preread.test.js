import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planNights, pickWithinBudget, PREREAD_DEFAULTS } from "./preread.js";

test("pre-read stays under the nightly cap and plans the nights", () => {
  assert.equal(PREREAD_DEFAULTS.maxSpend, 8);
  assert.equal(pickWithinBudget(7.9, 0.09, 8), true);
  assert.equal(pickWithinBudget(7.95, 0.09, 8), false);
  assert.deepEqual(planNights(500, 0.2, 8), { total: 100, perNight: 40, nights: 13 });
  assert.equal(planNights(0, 0.2, 8).nights, 0);
});

test("the pre-read workflow is off until switched on, capped and time-limited", () => {
  const y = readFileSync(new URL("../../.github/workflows/preread.yml", import.meta.url), "utf8");
  assert.match(y, /if: vars\.PREREAD_ENABLED == 'true'/);
  assert.match(y, /timeout-minutes: \d+/);
  assert.match(y, /--max-spend=8\b/);
  assert.match(y, /cancel-in-progress: false/);
  const script = readFileSync(new URL("../../scripts/preread.mjs", import.meta.url), "utf8");
  assert.match(script, /process\.env\.AI_BACKGROUND = "1"/);
  assert.match(script, /process\.env\.AI_RUN_CAP_USD = String\(MAX_SPEND\)/);
});
