// The corrected public demo: the saved files are what the corrections and the
// frozen inputs give, and the key figures stay the ones checked by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { correctSnapshot } from "./demoCorrections.js";

const read = (p) => JSON.parse(readFileSync(new URL(`../../app/demo/${p}`, import.meta.url), "utf8"));
const rebuilt = (t) => {
  const inputs = read(`corrections/inputs/${t}.json`);
  if (existsSync(new URL(`../../app/demo/corrections/inputs/${t}-growth.json`, import.meta.url))) inputs.growth = read(`corrections/inputs/${t}-growth.json`);
  return JSON.parse(JSON.stringify(correctSnapshot(inputs, read(`corrections/${t}.json`))));
};
const cents = (v) => Math.round(v * 100) / 100;

for (const t of ["MA", "COST", "MSFT"]) {
  test(`${t}: the saved demo file is what npm run demo:correct gives, with no promise score`, () => {
    const saved = read(`snapshot/${t}.json`);
    assert.deepEqual(saved, rebuilt(t));
    assert.ok(!saved.management.tiles.some((x) => x.id === "score"));
  });
}

test("the key figures checked by hand", () => {
  const dcf = (t) => { const r = read(`snapshot/${t}.json`).dcf.result; return [r.low, r.base, r.high].map(cents); };
  assert.deepEqual(dcf("MA"), [408.84, 499.19, 650.1]);
  assert.deepEqual(dcf("COST"), [358.96, 460.64, 602.8]);
  assert.deepEqual(dcf("MSFT"), [305.03, 371.58, 473.79]);
  // Each company's dividend owed and, for Costco, the tariff refunds are the
  // corrections file's own entries.
  assert.equal(read("corrections/COST.json").figures.tariffRefunds.value, 463e6);
  assert.equal(read("corrections/MSFT.json").figures.dividendsPayable.value, 7279e6);
  assert.equal(read("corrections/MA.json").figures.dividendsPayable.value, 758e6);
});

test("Mastercard: no single company's growth of the group under review is on the page or in its data", () => {
  const growth = read("corrections/inputs/MA-growth.json");
  const rows = read("corrections/inputs/MA.json").peers.rows;
  assert.ok(rows.every((r) => r.revenue_growth === null));
  assert.equal(growth.companies.length, 16);
  const note = read("snapshot/MA.json").dcf.result.inputs.find((i) => /^Sales growth, years/.test(i.label)).note;
  const names = note.split("The payment companies: ")[1];
  assert.ok(names && !names.includes("%"));
});
