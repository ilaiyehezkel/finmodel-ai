import test from "node:test";
import assert from "node:assert/strict";
import { readSplit, pendingSplit, splitCompany, splitMetrics, splitPeriod, factsAfterSplit, splitText, splitDocuments, companySplitDocuments, findSplit, shareDividendInText, readShareDividend, shareDividendPending, knownSplits, splitsToRecheck } from "./recentSplits.js";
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

// ── The SEC search failing ──
const hit = (id, cik) => ({ _id: id, _source: { ciks: [String(cik)], file_date: "2026-12-01", items: [] } });
test("one failed search page is read again, and never stops the others", async () => {
  let failed = false;
  const r = await splitDocuments(async (url) => {
    if (!failed && url.includes("reverse")) { failed = true; throw new Error("HTTP 500"); }
    return { hits: { hits: url.includes("reverse") ? [hit("a:1", 7)] : [hit("b:1", 8)] } };
  }, { today: "2026-12-23", days: 40 });
  assert.equal(r.missed, 0);
  assert.ok(r.docs.get(7) && r.docs.get(8));
});
test("pages that keep failing are counted, and a dead search is given up on quickly", async () => {
  const one = await splitDocuments(async (url) => { if (url.includes("reverse")) throw new Error("HTTP 500"); return { hits: { hits: [hit("b:1", 8)] } }; }, { today: "2026-12-23", days: 40 });
  assert.equal(one.missed, 1);
  assert.ok(one.docs.get(8));
  let calls = 0;
  const dead = await splitDocuments(async () => { calls++; throw new Error("HTTP 500"); }, { today: "2026-12-23" });
  assert.ok(dead.missed > 5 && calls <= 5);
});
test("one company's own search asks for that company, and throws when it isn't answered", async () => {
  let url;
  assert.equal((await companySplitDocuments(async (u) => { url = u; return { hits: { hits: [hit("a:1", 7)] } }; }, 7, { today: "2026-12-23" })).length, 1);
  assert.match(url, /ciks=0000000007/);
  await assert.rejects(companySplitDocuments(async () => null, 7, { today: "2026-12-23" }));
});

// ── New share classes ──
const META = "the Board declared a one-time stock dividend of one share of the Company’s non-voting Class C common stock for each share of the Company's outstanding Class A common stock and Class B common stock (the Stock Dividend), contingent upon the effectiveness of the Restated Charter.";
test("new shares given to shareholders are read, with the payment date only when one is set", () => {
  assert.deepEqual(shareDividendInText(META), { class: "C", perShare: 1, effective: null });
  assert.equal(shareDividendInText(`${META} The Stock Dividend will be paid on May 14, 2027 to holders of record on May 7, 2027.`).effective, "2027-05-14");
  assert.equal(shareDividendInText("The board declared a 50% stock dividend payable on December 15, 2026.").perShare, 0.5);
});
test("rights plans, spin-offs, small stock dividends and cash dividends don't count", () => {
  for (const t of [
    "declared a dividend of one preferred share purchase right for each outstanding share of common stock",
    "a dividend of one share of Class A common stock of SpinCo Holdings for each share of Parent common stock",
    "declared a 5% stock dividend payable on December 15, 2026",
    "declared a cash dividend of $0.50 per share of Class A common stock payable on December 15, 2026",
  ]) assert.equal(shareDividendInText(t), null, t);
});
test("a later filing sets the date; listing the new class counts as the date", () => {
  const first = { filed: "2026-10-21", url: "a", text: META };
  assert.equal(readShareDividend([first]).effective, null);
  assert.equal(readShareDividend([first, { filed: "2027-05-01", url: "b", text: `${META} The Stock Dividend will be paid on May 14, 2027.` }]).effective, "2027-05-14");
  // Meta's contract gives a made-up date, and it registered bonds on the same form.
  assert.equal(readShareDividend([{ ...first, text: `${META} (e.g., if the Initial Class C Common Stock Dividend is paid on January 10, 2027, the first release shall occur then).` }]).effective, null);
  const form = (filed, what) => ({ filed, text: `Title of each class to be so registered Name of each exchange ${what} The Nasdaq Stock Market LLC` });
  assert.equal(readShareDividend([first], { registered: [form("2026-11-12", "4.300% Senior Notes due 2031")] }).effective, null);
  assert.equal(readShareDividend([first], { registered: [form("2027-05-10", "Class C Common Stock, par value $0.000006")] }).effective, "2027-05-10");
  // A later notice that doesn't repeat the terms still sets the date.
  const known = readShareDividend([first]);
  assert.equal(readShareDividend([{ filed: "2027-05-01", url: "c", text: "The Stock Dividend of Class C common stock will be paid on May 14, 2027." }], { known }).effective, "2027-05-14");
  assert.equal(readShareDividend([{ filed: "2026-11-23", url: "d", text: "The Company will not issue any shares of Class C common stock. The waiver of the stock dividend will expire on June 30, 2027, if the Stock Dividend has not been paid on or prior to such date." }], { known }).effective, null);
});
test("hidden from the payment date until the cover page counts the new class", () => {
  const x = { cik: 1, shareDividend: true, class: "C", perShare: 1, effective: "2027-05-14" };
  const c = { cik: 1, shares_as_of: "2027-04-20", last_10q_filed: "2027-04-28", shares_outstanding: 100, share_classes: [{ member: "us-gaap:CommonClassAMember" }] };
  assert.equal(shareDividendPending(c, { ...x, effective: null }, "2027-06-01"), false, "no payment date: nothing hidden");
  assert.equal(pendingSplit(c, [x], { asOf: "2027-05-13" }), null);
  assert.equal(pendingSplit(c, [x], { asOf: "2027-05-14" }).confirmed, false);
  const next = { ...c, shares_as_of: "2027-07-20", last_10q_filed: "2027-07-28" };
  assert.equal(pendingSplit(next, [x], { asOf: "2027-08-01" }).confirmed, false, "a new report without the class stays hidden");
  assert.equal(pendingSplit({ ...next, share_classes: [{ member: "us-gaap:CommonClassAMember" }, { member: "meta:CommonClassCMember" }] }, [x], { asOf: "2027-08-01" }), null);
  assert.equal(pendingSplit({ ...next, share_classes: [{ member: "x:ClassCCommonStockMember" }] }, [x], { asOf: "2027-08-01" }), null);
});
test("Meta is on the nightly list; a split announced ahead is read again on the day, and hidden until then", async () => {
  assert.ok(splitsToRecheck([], "2026-12-24").has(1326801));
  const rows = [{ cik: 5, announced: { effective: "2026-12-23" } }, { cik: 6, announced: { effective: "2026-12-30" } }];
  const r = splitsToRecheck(rows, "2026-12-24");
  assert.ok(r.has(5) && !r.has(6));
  const f = await findSplit(async () => "The 2-for-1 stock split will become effective on January 12, 2027.", 1, [{ id: "a:b", filed: "2026-12-20", items: [] }], { after: "2026-10-30", today: "2026-12-24" });
  assert.equal(f.split.effective, "2027-01-12");
  const known = knownSplits(1, { splitAnnounced: f.split });
  assert.equal(pendingSplit(co, known, { asOf: "2027-01-11" }), null);
  assert.equal(pendingSplit(co, known, { asOf: "2027-01-12" }).confirmed, false);
});

test("a search that hangs is given up on, after three tries", async () => {
  const { createSecClient } = await import("./sec.js");
  let tries = 0;
  const sec = createSecClient({ userAgent: "Test test@example.com", sleep: async () => {}, fetchImpl: async (url, { signal }) => { tries++; assert.ok(signal, "a time limit is set"); throw new Error("timed out"); } });
  await assert.rejects(sec.search("https://efts.sec.gov/LATEST/search-index?q=x"));
  assert.equal(tries, 3);
});
