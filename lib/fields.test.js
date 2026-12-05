import test from "node:test";
import assert from "node:assert/strict";
import { resolveFields, sameFields } from "./fields.js";

const last = { companyName: "Acme", wacc: "12", growth: ["60", "45", "30"], netDebt: "0" };

test("an emptied numeric field keeps its last valid value (not 0)", () => {
  const r = resolveFields({ ...last, wacc: "" }, last);
  assert.equal(r.wacc, "12");
  const spaces = resolveFields({ ...last, wacc: "   " }, last);
  assert.equal(spaces.wacc, "12");
});

test("half-typed numbers keep the last valid value", () => {
  for (const partial of ["-", ".", "-.", "1e", "abc", "12abc"]) {
    assert.equal(resolveFields({ ...last, wacc: partial }, last).wacc, "12", partial);
  }
});

test("valid numbers, including an explicit 0, are used as typed", () => {
  for (const v of ["0", "10.5", "-3", "1e6", " 7 "]) {
    assert.equal(resolveFields({ ...last, wacc: v }, last).wacc, v, v);
  }
  assert.equal(resolveFields({ ...last, netDebt: "0" }, last).netDebt, "0");
});

test("works inside arrays (e.g. revenue growth by year)", () => {
  const r = resolveFields({ ...last, growth: ["60", "", "25"] }, last);
  assert.deepEqual(r.growth, ["60", "45", "25"]);
});

test("works inside lists of objects (founders, rounds, SAFEs)", () => {
  const prev = { founders: [{ name: "Ana", shares: "2000000" }, { name: "Ben", shares: "1000000" }] };
  const now = { founders: [{ name: "Ana", shares: "" }, { name: "", shares: "1500000" }] };
  assert.deepEqual(resolveFields(now, prev).founders, [
    { name: "Ana", shares: "2000000" },
    { name: "Ben", shares: "1500000" },
  ]);
});

test("an emptied text field keeps its last value; other text is fine", () => {
  assert.equal(resolveFields({ ...last, companyName: "" }, last).companyName, "Acme");
  assert.equal(resolveFields({ ...last, companyName: "Acme 2" }, last).companyName, "Acme 2");
});

test("new rows with no previous value are left as they are", () => {
  const r = resolveFields({ growth: ["60", "45", "30", ""] }, { growth: ["60", "45", "30"] });
  assert.deepEqual(r.growth, ["60", "45", "30", ""]);
  assert.deepEqual(resolveFields({ wacc: "" }, undefined), { wacc: "" });
});

test("resolving twice in a row keeps the last valid value across many edits", () => {
  let lastValid = last;
  for (const typed of ["1", "", "-", "", "15"]) {
    lastValid = resolveFields({ ...last, wacc: typed }, lastValid);
  }
  assert.equal(lastValid.wacc, "15");
  lastValid = resolveFields({ ...last, wacc: "" }, lastValid);
  assert.equal(lastValid.wacc, "15");
});

test("sameFields compares by value", () => {
  assert.equal(sameFields(last, { ...last }), true);
  assert.equal(sameFields(last, { ...last, wacc: "" }), false);
});
