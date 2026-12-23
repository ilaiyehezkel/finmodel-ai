import test from "node:test";
import assert from "node:assert/strict";
import { readSplit, pendingSplit, splitCompany, splitMetrics, splitPeriod, factsAfterSplit, splitText } from "./recentSplits.js";
import { SPLITS_AFTER_FILING } from "./splitsAfterFiling.js";
import { insurerSecurities } from "./statedSecurities.js";
import { ownershipLines, unitShare } from "./partnerships.js";

const doc = (text, filed = "2026-11-19") => [{ filed, url: "u", text, items: ["5.03"] }];
const read = (text, over = {}) => readSplit(doc(text), { after: "2026-10-30", today: "2026-12-21", ...over });

test("a split is read from the company's own words, with its date", () => {
  const s = read("On November 19, 2026, the Company filed an amendment to effect an 8-for-1 forward stock split of its common stock. Trading on a split-adjusted basis will begin on November 20, 2026.");
  assert.equal(s.ratio, 8);
  assert.equal(s.effective, "2026-11-20");
  assert.ok(s.confirmed);
  const r = read("The Company effected a One-for-Six and One-Half (1-for-6.5) reverse stock split. The reverse stock split became effective on December 7, 2026.", {});
  assert.ok(Math.abs(r.ratio - 1 / 6.5) < 1e-9);
});

test("a range that was only approved is not a ratio, and a future split isn't applied", () => {
  const s = read("Stockholders approved a reverse stock split at a ratio ranging from 1-for-5 to 1-for-50. The certificate of amendment to effect the reverse stock split became effective on December 1, 2026.");
  assert.ok(s === null || s.ratio === null);
  assert.equal(read("The 2-for-1 stock split will become effective on January 12, 2027."), null);
});

const list = [{ cik: 1, ratio: 8, effective: "2026-11-20", confirmed: true, before: [100] }];
const co = { cik: 1, last_10q_filed: "2026-10-30", shares_as_of: "2026-10-26", shares_outstanding: 100 };
test("applied only between the split and the next filing, on the price's date, to the count the notice names", () => {
  assert.equal(pendingSplit(co, list, { asOf: "2026-12-18" }).ratio, 8);
  assert.equal(pendingSplit(co, list, { asOf: "2026-11-19" }), null);
  assert.equal(pendingSplit({ ...co, last_10q_filed: "2027-01-30" }, list, { asOf: "2027-02-01" }), null);
  assert.equal(pendingSplit({ ...co, shares_as_of: "2026-11-20" }, list, { asOf: "2026-12-18" }), null);
  assert.equal(pendingSplit({ ...co, shares_outstanding: 800 }, list, { asOf: "2026-12-18" }).confirmed, false);
});

test("counts are multiplied and per-share figures divided, everywhere", () => {
  assert.equal(splitCompany({ shares_outstanding: 10, shares_10k: 9, share_classes: [{ shares: 10 }] }, 8).share_classes[0].shares, 80);
  const m = splitMetrics({ eps_ttm: 16, dividends_per_share_ttm: 8, net_income_ttm: 160, market_cap_detail: [{ shares: 10 }] }, 8);
  assert.deepEqual([m.eps_ttm, m.dividends_per_share_ttm, m.net_income_ttm, m.market_cap_detail[0].shares], [2, 1, 160, 80]);
  assert.deepEqual(splitPeriod({ shares_diluted: 10, eps_diluted: 16, revenue: 5 }, 8), { shares_diluted: 80, eps_diluted: 2, revenue: 5 });
  const cf = { facts: { x: { a: { units: { shares: [{ val: 10, filed: "2026-10-30" }, { val: 80, filed: "2026-12-01" }], "USD/shares": [{ val: 16, filed: "2026-10-30" }], USD: [{ val: 5, filed: "2026-10-30" }] } } } } };
  const u = factsAfterSplit(cf, list[0]).facts.x.a.units;
  assert.deepEqual([u.shares[0].val, u.shares[1].val, u["USD/shares"][0].val, u.USD[0].val], [80, 80, 2, 5]);
});

test("the checked list: Sandisk is 8-for-1, every confirmed entry has a ratio and an SEC source", () => {
  assert.equal(SPLITS_AFTER_FILING.find((s) => s.ticker === "SNDK").ratio, 8);
  for (const s of SPLITS_AFTER_FILING) {
    assert.match(s.url, /^https:\/\/www\.sec\.gov\/Archives\//);
    assert.equal(s.confirmed, s.ratio > 0);
  }
  assert.equal(splitText(1 / 35), "1-for-35 reverse split");
});

test("health insurers count only bonds due within a year, on whatever line", () => {
  assert.deepEqual(insurerSecurities({ short: 18174, long: 606, notes: { withinYear: 1381 } }), { short: 1381, long: 0, sharesOut: 0, how: ["a health insurer: only bonds due within a year"] });
  assert.equal(insurerSecurities({ short: 300, long: 5000, notes: {} }).long, 0);
});

test("partnership lines: capital, outside owners, preferred units; the units' share of profit", () => {
  const row = (tag, label, v) => ({ tag, label, values: [v] });
  const o = ownershipLines([row("us-gaap_PartnersCapital", "Total partners' equity", 879), row("us-gaap_MinorityInterest", "Noncontrolling interests", 50), row("us-gaap_X", "Series A cumulative convertible preferred units", 44), row("us-gaap_GeneralPartnersCapitalAccount", "General partner's interest", -3042)], 0);
  assert.deepEqual(o, { capital: 879, minority: 50, preferred: 44, generalPartner: true });
  const y = { start: "2025-01-01", end: "2025-12-31", filed: "2026-02-20" };
  const cf = { facts: { "us-gaap": { NetIncomeLoss: { units: { USD: [{ ...y, val: 2987 }] } }, NetIncomeLossPerOutstandingLimitedPartnershipUnitBasicNetOfTax: { units: { "USD/shares": [{ ...y, val: 5.17 }] } }, WeightedAverageLimitedPartnershipUnitsOutstanding: { units: { shares: [{ ...y, val: 484 }] } } } } };
  assert.ok(Math.abs(unitShare(cf, o).value - 0.838) < 0.001);
});
