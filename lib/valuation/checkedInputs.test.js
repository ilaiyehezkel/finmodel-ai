import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { correctInputs } from "./checkedInputs.js";
import { ttmItems, yearItems, staleItems, normalTax, middleTax, reviewedInputs, reviewedNote } from "./oneTimeItems.js";
import { historyRatios } from "./assumptions.js";
import { debtTakesValue, BEST_FIT_MAX_RATIO } from "./checkedDcf.js";
import { sellsAtMarketPrices } from "./marketPower.js";
import { cycleAverages, isCycleCompany, sinceSplit, yearEbitdaMargin } from "./compute.js";
import { COMPARABLE_SINCE } from "./memoryMakers.js";
import { correctClass } from "../market/companyClass.js";

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url)));
const close = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
const fy = (o = {}) => [2021, 2022, 2023, 2024, 2025].map((y) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 1000, operating_income: 200, d_and_a: 50, net_income: 160, income_tax: 40, ...(o[y] || {}) }));
const co = (o = {}) => ({ cik: 1, is_financial: false, industry: "Food Products", fy: fy(), ...o, m: { revenue_ttm: 1000, operating_margin: 0.2, net_income_ttm: 160, ...(o.m || {}) }, ttm: { period_end: "2026-09-30", revenue: 1000, d_and_a: 50, income_tax: 40, ...(o.ttm || {}) } });

test("a checked figure replaces the stored one only for the 12 months it was checked against", () => {
  const list = { 1: { ticker: "X", ttmEnd: "2026-09-30", ttm: { operating_income: 300, d_and_a: 60 }, m: { cash: 9 }, fy: { 2025: { d_and_a: 70 } }, preferred: 5, sources: [{}] } };
  const base = co();
  const r = correctInputs(1, base, list);
  assert.equal(r.ttm.operating_income, 300);
  close(r.m.operating_margin, 0.3);
  assert.equal(r.m.ebitda_ttm, 360);
  assert.equal(r.m.cash, 9);
  assert.equal(r.fy.at(-1).d_and_a, 70);
  assert.equal(r.extra.preferred, 5);
  const newer = correctInputs(1, { ...base, ttm: { ...base.ttm, period_end: "2026-12-31" } }, list);
  assert.equal(newer.ttm.operating_income, undefined);
  assert.equal(newer.extra, null);
  assert.equal(newer.fy.at(-1).d_and_a, 70); // a fiscal year's figure stays right
  assert.equal(correctInputs(2, base, list).m, base.m);
});

test("one-time items leave the margin, and a newer period holds the number back", () => {
  const list = { 1: { ttmEnd: "2026-09-30", items: [{ period: "TTM", name: "Restructuring", amount: 100, url: "u" }, { period: "2025", name: "Gain", amount: -30, url: "u" }] } };
  assert.equal(ttmItems(co(), list).total, 100);
  assert.equal(yearItems(co(), 2025, list), -30);
  assert.equal(yearItems(co(), 2024, list), 0);
  assert.equal(staleItems(co(), list), false);
  const later = co({ ttm: { period_end: "2026-12-31" } });
  assert.equal(staleItems(later, list), true);
  assert.equal(ttmItems(later, list), null);
  // No stated rate: the middle one of its normal years, without the odd one.
  const odd = co({ fy: fy({ 2022: { income_tax: 300 }, 2025: { net_income: 150, income_tax: 50 } }) });
  assert.equal(normalTax(odd, list), null);
  close(middleTax(odd).rate, 0.2);
});

test("tax: a one-time benefit isn't kept as 0%, a rate that is always below zero is", () => {
  close(historyRatios(co()).taxRate, 0.2);
  close(historyRatios(co({ ttm: { income_tax: -40 } })).taxRate, 0.2);
  close(historyRatios(co({ ttm: { income_tax: 150 } })).taxRate, 0.2);
  const credits = Object.fromEntries([2021, 2022, 2023, 2024, 2025].map((y) => [y, { income_tax: -20 }]));
  assert.ok(historyRatios(co({ ttm: { income_tax: -20 }, fy: fy(credits) })).taxRate < 0);
  // Profit before tax read from the filing comes before net income plus tax.
  close(historyRatios(co({ ttm: { pretax: 400 } })).taxRate, 0.1);
});

test("no operating profit line: profit before tax plus interest; no D&A: the last fiscal year's share", () => {
  const r = historyRatios(co({ m: { operating_margin: null }, ttm: { interest_expense: 30 } }));
  close(r.operatingMargin, 0.23);
  close(r.ebitdaMargin, 0.28);
  const noDa = historyRatios(co({ ttm: { d_and_a: null } }));
  close(noDa.daPct, 0.05);
  close(noDa.ebitdaMargin - noDa.daPct, 0.2); // D&A isn't taken off twice
});

test("debt of 90% or more of the business's value leaves no dependable number", () => {
  assert.equal(debtTakesValue({ enterpriseValue: 100, netDebt: 89 }), false);
  assert.equal(debtTakesValue({ enterpriseValue: 100, netDebt: 90 }), true);
  assert.equal(BEST_FIT_MAX_RATIO, 3);
});

test("power sold at market prices, brokers and Tesla's unearned shares", () => {
  for (const cik of [1013871, 1692819, 1868275, 1622536]) assert.ok(sellsAtMarketPrices({ cik }), String(cik));
  assert.ok(!sellsAtMarketPrices({ cik: 4904 })); // AEP, regulated
  assert.equal(correctClass({ cik: 886982, is_financial: false }).is_financial, true);
  assert.equal(correctClass({ cik: 4281, industry: "Metals & Mining" }).industry, "Aerospace & Defense");
  const t = { cik: 1318605, shares_outstanding: 3_952_757_946, shares_as_of: "2026-10-15" };
  close(correctClass(t).shares_outstanding / 1e6, 3529.0, 0.1);
  assert.equal(correctClass({ ...t, shares_as_of: "2027-01-23" }).shares_outstanding, t.shares_outstanding);
});

test("years before a split-off don't count, and changes of business aren't a cycle", () => {
  const rows = fy();
  assert.equal(sinceSplit(rows, { cik: 1666700 }).length, 3); // DuPont, from 2023
  assert.ok(COMPARABLE_SINCE.has(40545) && COMPARABLE_SINCE.has(101829)); // GE, RTX
  assert.equal(sinceSplit(rows, { cik: 78003 }).length, 5); // Pfizer: a slump, not a split
  const cyclical = { industry: "Metals & Mining", sector: "Materials", traits: {} };
  assert.equal(isCycleCompany({ ...cyclical, cik: 4281 }), false);
  assert.equal(cycleAverages({ ...co(cyclical), cik: 1666700 }), null);
});

test("cycle average: a write-down year counts at the cash its operations brought in", () => {
  // Devon 2015-like: $20.7B written off, $5.4B of operating cash flow.
  const r = { fiscal_year: 2015, revenue: 13145, operating_income: -20727, d_and_a: 4022, operating_cash_flow: 5383 };
  close(yearEbitdaMargin({ cik: 1 }, r), 5383 / 13145, 1e-9);
  close(yearEbitdaMargin({ cik: 1 }, { ...r, operating_cash_flow: -100 }), -16705 / 13145, 1e-9); // a real cash loss
  close(yearEbitdaMargin({ cik: 1 }, { ...r, operating_income: 1000 }), 5022 / 13145, 1e-9);
});

test("every entry in the lists names its filing, and no text uses banned words", () => {
  const items = read("./oneTimeItems.json"), inputs = read("./checkedInputs.json");
  for (const [cik, e] of Object.entries(items)) {
    assert.match(cik, /^\d+$/);
    assert.match(e.ttmEnd, /^\d{4}-\d\d-\d\d$/);
    for (const i of e.items) {
      assert.ok(Number.isFinite(i.amount) && i.name, e.ticker);
      assert.match(i.period, /^(TTM|\d{4})$/);
      assert.match(i.url, i.period === "TTM" ? /^https:\/\/www\.sec\.gov\// : /^https:\/\/(www|data)\.sec\.gov\//, `${e.ticker} ${i.name}`);
    }
    if (e.tax) assert.ok(e.tax.rate >= 0 && e.tax.rate < 0.5 && e.tax.url.startsWith("https://www.sec.gov/"), e.ticker);
  }
  for (const e of Object.values(inputs)) {
    assert.ok(e.sources.length, e.ticker);
    for (const s of e.sources) assert.ok(s.what && s.stored && s.url.startsWith("https://www.sec.gov/"), e.ticker);
  }
  assert.doesNotMatch(JSON.stringify([items, inputs]), /undervalued|overvalued|price target|Claude/i);
});

test("a newer filing: the DCF keeps the last reviewed inputs with a note, and is hidden after 60 days", () => {
  const list = { 1: { ttmEnd: "2026-09-30", items: [{ period: "TTM", name: "x", amount: 100 }] } };
  const reviewed = { 1: { ttmEnd: "2026-09-30", assumptions: {}, base: {} } };
  const at = (day, o = {}) => reviewedInputs({ ...co({ ttm: { period_end: "2026-12-31" } }), lastFiled: "2027-02-10", reviewed: reviewed[1], ...o }, { list, now: Date.parse(day) });
  assert.equal(at("2027-02-11"), reviewed[1]);
  assert.equal(at("2027-04-11"), reviewed[1], "day 60");
  assert.equal(at("2027-04-12"), null, "past 60 days");
  assert.equal(at("2027-02-11", { splitAdjusted: { ratio: 2 } }), null, "the share count changed");
  assert.equal(at("2027-05-05", { ttm: { period_end: "2027-03-31" }, lastFiled: "2027-05-01" }), null, "a second unread filing doesn't restart the 60 days");
  assert.equal(reviewedInputs({ ...co(), reviewed: reviewed[1] }, { list }), null, "nothing newer");
  assert.equal(reviewedNote(reviewed[1]), "Based on figures through September 30, 2026. A newer filing is being checked.");
});

test("the DCF of a real company with a newer filing equals its last reviewed one", async () => {
  const list = read("./oneTimeItems.json"), saved = read("./oneTimeReviewed.json");
  for (const [cik, e] of Object.entries(list)) if (e.items.some((i) => i.period === "TTM")) assert.equal(saved[cik]?.ttmEnd, e.ttmEnd, `${e.ticker}: run npm run reviewed:save`);
  const { runDcf } = await import("./compute.js");
  const { historyDefaults } = await import("./assumptions.js");
  const r = saved["310158"];
  const c = { ...co({ ttm: { period_end: "2026-12-31" } }), cik: 310158, ticker: "MRK", name: "Merck", price: 100, checks: [], fit: {}, traits: {}, reviewed: r, lastFiled: new Date().toISOString().slice(0, 10) };
  c.m.market_cap = 100 * r.base.sharesOutstanding;
  const out = runDcf(c, historyDefaults(c));
  assert.ok(out.base > 0, out.reason);
  assert.equal(out.extra.assumptions.baseRevenue, r.base.baseRevenue);
  assert.match(out.extra.reviewedNote, /^Based on figures through .*A newer filing is being checked\.$/);
  const old = runDcf({ ...c, lastFiled: "2020-01-01" }, historyDefaults(c));
  assert.equal(old.unavailable, true);
});
