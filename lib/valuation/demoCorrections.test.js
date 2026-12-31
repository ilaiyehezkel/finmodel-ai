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

test("Costco: no count of changed forecasts, and no grade for the operating margin", () => {
  const s = read("snapshot/COST.json");
  assert.equal(s.management.tracker.record.revisions, null);
  const t = s.moat.tiles.find((x) => x.id === "operating");
  assert.equal(t.grade, null);
  // The figures in the reason are the page's own return figures.
  const { returns, margins } = s.moat.numbers;
  const sales = new Map(margins.years.map((m) => [m.end, m.revenue]));
  const turnover = returns.years.slice(-3).map((y) => sales.get(y.end) / y.investedCapital).sort((a, b) => a - b)[1];
  const last = returns.years.at(-1);
  assert.ok(t.detail.includes(`about $${turnover.toFixed(1)} of sales a year`));
  assert.ok(t.detail.includes(`earned ${(last.roic * 100).toFixed(1)}% on that money in fiscal ${last.fiscalYear}`));
});

test("Microsoft: the deals follow one rule, counted from the first date given", () => {
  const deals = read("snapshot/MSFT.json").management.tracker.promises.filter((p) => p.metric === "deal");
  assert.equal(deals.length, 4);
  for (const p of deals) {
    const late = (Date.parse(p.facts.fullDate) - Date.parse(p.deadline.date)) / 86400000;
    assert.equal(p.status, late <= 0 ? "kept" : late <= 92 ? "partly" : "missed", p.about);
  }
});

test("every demo company says when it was corrected", () => {
  for (const t of ["MA", "COST", "MSFT"]) assert.equal(read(`snapshot/${t}.json`).dates.correctedDate, "2026-12-31");
});

test("Costco: no history calls a total worked out here raised or lowered, or puts a figure in its words", async () => {
  const { chainText } = await import("./promises.js");
  const chains = read("snapshot/COST.json").management.tracker.promises.filter((p) => p.chain?.length > 1);
  for (const p of chains.filter((x) => x.metric === "store_count")) {
    assert.doesNotMatch(chainText(p), /raised|lowered|narrowed|widened|repeated/);
    for (const s of p.chain.slice(1)) {
      // "N more to open (M already open, T in all)": both counts are in the
      // company's sentence or add up to the total.
      const [, more, open, all] = s.said.match(/^(\d+) more to open \((\d+) already open, (\d+) in all\)$/) || s.said.match(/^(\d+) to \d+ more to open \((\d+) already open, (\d+) to \d+ in all\)$/);
      assert.equal(Number(more) + Number(open), Number(all), s.said);
      assert.equal(Number(all), s.target.lo, s.said);
    }
  }
  const similar = chains.find((p) => p.chain[0].said);
  assert.match(chainText(similar), /forecast “a similar amount” \(it had spent \$4\.71B in fiscal 2024\)\. Dec 2024: about \$5B\./);
});

test("Mastercard: the sentence on changed forecasts says where we looked", () => {
  assert.equal(read("snapshot/MA.json").management.tracker.record.revisions.text, "We found no change to their 3 forecasts in Mastercard's SEC filings.");
});
