import test from "node:test";
import assert from "node:assert/strict";
import { parseNumberText, formatNumberText } from "./numberText.js";

test("number text keeps prefix, suffix, decimals and grouping while tweening", () => {
  const p = parseNumberText("$1,234.5B");
  assert.deepEqual([p.prefix, p.value, p.decimals, p.grouped, p.suffix], ["$", 1234.5, 1, true, "B"]);
  assert.equal(formatNumberText(p, 987.25), "$987.3B");
  assert.equal(formatNumberText(p, 12345.67), "$12,345.7B");
  const n = parseNumberText("−3.1% vs price");
  assert.equal(n.value, -3.1);
  assert.equal(formatNumberText(n, -0.04), "0.0% vs price");
  assert.equal(formatNumberText(n, -2.26), "−2.3% vs price");
  assert.equal(formatNumberText(parseNumberText("+12.0% vs price"), 5), "+5.0% vs price");
  assert.equal(parseNumberText("—"), null);
  assert.equal(parseNumberText(null), null);
});
