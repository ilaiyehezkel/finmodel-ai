import { test } from "node:test";
import assert from "node:assert/strict";
import { dataChecks, FFO_CASH_MESSAGE } from "./checks.js";

test("FFO far above operating cash flow: 'Check this result' on every result, with the figures", () => {
  const c = { m: {}, ttm: {}, traits: { ffoAboveCashFlow: { ffoTtm: 1.0802e9, cashFlowTtm: 354.5e6, ffo3y: 1.2089e9, cashFlow3y: 1.1377e9, over: "ttm" } } };
  const f = dataChecks(c).find((x) => x.code === "ffo_above_cash_flow");
  assert.ok(f);
  assert.equal(f.severity, "note");
  assert.equal(f.methods, null);
  assert.equal(FFO_CASH_MESSAGE, "Check this result: this company's reported profits are far above the cash its business brought in, which can mean a one-time gain is included.");
  assert.equal(f.message, `${FFO_CASH_MESSAGE} Funds from operations against operating cash flow: over the last 12 months, $1.08B of funds from operations against $354.5M of operating cash flow. The dividend checks use operating cash flow instead.`);
  assert.equal(dataChecks({ m: {}, ttm: {}, traits: {} }).some((x) => x.code === "ffo_above_cash_flow"), false);
});
