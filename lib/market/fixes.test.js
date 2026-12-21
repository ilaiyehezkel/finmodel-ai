import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractFinancials } from "./xbrl.js";
import { fundamentalMetrics, priceMetrics } from "./metrics.js";
import {
  normalizeFileNumber, extractFileNumbers, htmlToText, parseFileNumberLookup, detectPredecessor,
  mergeCompanyFacts, loadManualLinks, successorFilings, olderPagesToCheck,
  verifyPredecessor, pickVerifiedPredecessor,
} from "./successors.js";
import { SAMPLE_TICKERS, EXPECTED_EXCLUSIONS, SPOT_CHECK } from "./sample.js";

const fact = (start, end, val, accn, form, filed) =>
  start ? { start, end, val, accn, form, filed } : { end, val, accn, form, filed };
const cfOf = (cik, usGaap, dei) => ({
  cik,
  facts: {
    "us-gaap": Object.fromEntries(Object.entries(usGaap).map(([t, units]) => [t, { units }])),
    ...(dei ? { dei } : {}),
  },
});

// ── 1. Valuation uses the most recent balance sheet ──

// Fiscal year ends 2025-12-31; the latest 10-Q is for 2026-09-30.
function balanceFixture() {
  return cfOf(1, {
    Revenues: {
      USD: [
        fact("2025-01-01", "2025-12-31", 1000, "K25", "10-K", "2026-02-15"),
        fact("2025-01-01", "2025-09-30", 740, "Q325", "10-Q", "2025-11-01"),
        fact("2026-01-01", "2026-09-30", 810, "Q326", "10-Q", "2026-11-01"),
      ],
    },
    NetIncomeLoss: { USD: [fact("2025-01-01", "2025-12-31", 100, "K25", "10-K", "2026-02-15")] },
    CashAndCashEquivalentsAtCarryingValue: {
      USD: [fact(null, "2025-12-31", 100, "K25", "10-K", "2026-02-15"), fact(null, "2026-09-30", 70, "Q326", "10-Q", "2026-11-01")],
    },
    LongTermDebt: {
      USD: [fact(null, "2025-12-31", 50, "K25", "10-K", "2026-02-15"), fact(null, "2026-09-30", 40, "Q326", "10-Q", "2026-11-01")],
    },
    StockholdersEquity: {
      USD: [fact(null, "2025-12-31", 500, "K25", "10-K", "2026-02-15"), fact(null, "2026-09-30", 520, "Q326", "10-Q", "2026-11-01")],
    },
  });
}

test("valuation uses the latest balance sheet (most recent 10-Q), not the fiscal year-end column", () => {
  const ex = extractFinancials(balanceFixture(), { fiscalYearEnd: "1231" });
  assert.equal(ex.balanceSheet.date, "2026-09-30");
  assert.equal(ex.balanceSheet.cash.value, 70);
  assert.equal(ex.balanceSheet.cash.accn, "Q326");
  assert.equal(ex.balanceSheet.total_debt.value, 40);

  // The fiscal year row still holds the year-end figures.
  const fy = ex.periods.find((p) => p.type === "FY" && p.end === "2025-12-31");
  assert.equal(fy.values.cash.value, 100);

  const fund = fundamentalMetrics({ ttm: ex.periods.find((p) => p.type === "TTM"), balanceSheet: ex.balanceSheet, isFinancial: false });
  assert.deepEqual([fund.balance_sheet_date, fund.cash, fund.total_debt, fund.total_equity], ["2026-09-30", 70, 40, 520]);
  const pm = priceMetrics(fund, { price: 10, sharesOutstanding: 100, isFinancial: false });
  assert.equal(pm.enterprise_value, 970); // 1000 + 40 − 70, not 1000 + 50 − 100
});

// ── 2. Trailing EPS = the last four quarters, each traceable ──

function epsFixture() {
  return cfOf(2, {
    Revenues: {
      USD: [
        fact("2025-01-01", "2025-12-31", 400, "K25", "10-K", "2026-02-15"),
        fact("2025-01-01", "2025-09-30", 300, "Q325", "10-Q", "2025-11-01"),
        fact("2026-01-01", "2026-09-30", 330, "Q326", "10-Q", "2026-11-01"),
      ],
    },
    EarningsPerShareDiluted: {
      "USD/shares": [
        fact("2025-01-01", "2025-12-31", 4.0, "K25", "10-K", "2026-02-15"),
        fact("2025-01-01", "2025-09-30", 3.0, "Q325", "10-Q", "2025-11-01"),
        fact("2026-01-01", "2026-03-31", 1.1, "Q126", "10-Q", "2026-05-01"),
        fact("2026-04-01", "2026-06-30", 1.2, "Q226", "10-Q", "2026-08-01"),
        fact("2026-07-01", "2026-09-30", 1.3, "Q326", "10-Q", "2026-11-01"),
      ],
    },
  });
}

test("trailing EPS is the sum of the last four quarters, with Q4 = FY EPS − 9M YTD EPS", () => {
  const ttm = extractFinancials(epsFixture(), { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "TTM");
  const eps = ttm.values.eps_diluted;
  assert.equal(ttm.end, "2026-09-30");
  assert.equal(eps.derived, "sum of the last 4 quarters");
  assert.deepEqual(eps.parts.map((p) => [p.end, Number(p.value.toFixed(4)), p.accn, p.derived]), [
    ["2025-12-31", 1, "K25", "FY EPS − 9M YTD EPS"], // 4.0 − 3.0; source = newest input (the 10-K)
    ["2026-03-31", 1.1, "Q126", null],
    ["2026-06-30", 1.2, "Q226", null],
    ["2026-09-30", 1.3, "Q326", null],
  ]);
  assert.ok(Math.abs(eps.value - 4.6) < 1e-9);
  assert.ok(Math.abs(eps.value - eps.parts.reduce((t, p) => t + p.value, 0)) < 1e-12, "the parts add up to the TTM");

  // The derived Q4 lists both inputs with their filings.
  assert.deepEqual(eps.parts[0].inputs.map((i) => [i.value, i.start, i.end, i.accn, i.form]), [
    [4.0, "2025-01-01", "2025-12-31", "K25", "10-K"],
    [3.0, "2025-01-01", "2025-09-30", "Q325", "10-Q"],
  ]);
});

test("when the latest quarter ends the fiscal year, trailing EPS is the reported full-year EPS", () => {
  const cf = epsFixture();
  cf.facts["us-gaap"].EarningsPerShareDiluted.units["USD/shares"] = cf.facts["us-gaap"].EarningsPerShareDiluted.units["USD/shares"].slice(0, 2);
  cf.facts["us-gaap"].Revenues.units.USD = cf.facts["us-gaap"].Revenues.units.USD.slice(0, 2);
  const eps = extractFinancials(cf, { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "TTM").values.eps_diluted;
  assert.deepEqual([eps.value, eps.derived, eps.accn], [4.0, null, "K25"]);
});

// ── 3. Predecessor companies ──

test("Exchange Act file numbers are found and normalized; phone numbers and other numbers aren't", () => {
  assert.equal(normalizeFileNumber("1-2256"), "001-02256");
  assert.equal(normalizeFileNumber("001-02256"), "001-02256");
  assert.equal(normalizeFileNumber("0-12345"), "000-12345");
  assert.equal(normalizeFileNumber("333-12345"), null); // a Securities Act registration, not a company file number
  const text = htmlToText("<p>Commission File No. <b>001&#8209;43384</b> &nbsp; predecessor (File No. 1-2256). Call (972) 940-6000. Reg. 333-293558.</p>");
  assert.deepEqual(extractFileNumbers(text), ["001-43384", "001-02256"]);
  assert.equal(parseFileNumberLookup("<feed><company-info><cik>0000034088</cik></company-info></feed>"), 34088);
  assert.equal(parseFileNumberLookup("<feed></feed>"), null);
});

const successorSub = (forms, extra = {}) => ({
  name: "NewCo Holdings",
  filings: {
    recent: {
      form: forms.map((f) => f[0]),
      filingDate: forms.map((f) => f[1]),
      accessionNumber: forms.map((_, i) => `0001193125-26-00000${i}`),
      primaryDocument: forms.map((f) => f[2] || "doc.htm"),
      fileNumber: forms.map((f) => f[3] || "001-43384"),
    },
    files: extra.files || [],
  },
});

function mockSec({ doc, lookups, pages = {} }) {
  const calls = { docs: [], lookups: [], pages: [] };
  return {
    calls,
    document: async (url) => { calls.docs.push(url); return doc; },
    lookupFileNumber: async (n) => { calls.lookups.push(n); return lookups[n] ? `<cik>${lookups[n]}</cik>` : "<feed/>"; },
    submissionsPage: async (name) => { calls.pages.push(name); return pages[name] || null; },
  };
}

test("a successor filing citing one other company links that company as the predecessor", async () => {
  const sub = successorSub([["10-Q", "2026-11-02"], ["8-K12B", "2026-07-01", "d71068d8k12b.htm"]]);
  const sec = mockSec({
    doc: "<p>ExxonMobil Holdings (File No. 001-43384) is the successor registrant to the predecessor registrant (File No. 001-02256).</p>",
    lookups: { "001-02256": 34088, "001-43384": 2115436 },
  });
  const d = await detectPredecessor(sec, 2115436, sub);
  assert.equal(d.status, "linked");
  assert.deepEqual(d.predecessorCiks, [34088]);
  assert.equal(d.evidence.form, "8-K12B");
  assert.equal(d.evidence.accession, "0001193125-26-000001");
  assert.deepEqual(sec.calls.lookups, ["001-02256"], "the company's own file number isn't looked up");
  assert.ok(sec.calls.docs[0].endsWith("/2115436/000119312526000001/d71068d8k12b.htm"));
});

test("a successor filing citing several companies (e.g. a merger) is not linked automatically", async () => {
  const sub = successorSub([["8-K12B", "2026-07-01"]]);
  const sec = mockSec({ doc: "Mergers of File No. 001-11111 and File No. 001-22222.", lookups: { "001-11111": 111, "001-22222": 222 } });
  const d = await detectPredecessor(sec, 999, sub);
  assert.equal(d.status, "ambiguous");
  assert.deepEqual(d.predecessorCiks, []);
  assert.deepEqual(d.evidence.predecessors.map((p) => p.cik), [111, 222]);
});

test("no successor filing (or only ones before 2013) means no link and no document fetches", async () => {
  const sec = mockSec({ doc: "", lookups: {} });
  assert.equal((await detectPredecessor(sec, 1, successorSub([["10-K", "2026-02-01"]]))).status, "none");
  assert.equal((await detectPredecessor(sec, 1, successorSub([["8-K12B", "2009-05-01"]]))).status, "none");
  assert.equal(sec.calls.docs.length, 0);
});

test("older filing pages are checked only when they reach into the history window", async () => {
  const older = { form: ["8-K12G3"], filingDate: ["2016-03-01"], accessionNumber: ["0000000001-16-000001"], primaryDocument: ["x.htm"], fileNumber: ["001-43384"] };
  const sub = successorSub([["10-Q", "2026-11-02"]], {
    files: [
      { name: "CIK0000000001-submissions-001.json", filingFrom: "2014-01-01", filingTo: "2018-12-31" },
      { name: "CIK0000000001-submissions-002.json", filingFrom: "2001-01-01", filingTo: "2009-12-31" },
    ],
  });
  assert.deepEqual(olderPagesToCheck(sub), ["CIK0000000001-submissions-001.json"]);
  const sec = mockSec({
    doc: "successor to File No. 0-55555", lookups: { "000-55555": 555 },
    pages: { "CIK0000000001-submissions-001.json": older },
  });
  const d = await detectPredecessor(sec, 1, sub);
  assert.deepEqual([d.status, d.predecessorCiks, d.evidence.filed], ["linked", [555], "2016-03-01"]);
  assert.deepEqual(sec.calls.pages, ["CIK0000000001-submissions-001.json"]);
  assert.equal(successorFilings(sub, [older]).length, 1);
});

test("combined history: predecessor years are added, the successor's newer figures win, and every value keeps its filer's CIK", () => {
  const predecessor = cfOf(34088, {
    Revenues: {
      USD: [
        fact("2023-01-01", "2023-12-31", 300, "P23", "10-K", "2024-02-15"),
        fact("2024-01-01", "2024-12-31", 310, "P24", "10-K", "2025-02-15"),
        fact("2025-01-01", "2025-12-31", 320, "P25", "10-K", "2026-02-15"),
      ],
    },
  });
  const successor = cfOf(2115436, {
    Revenues: {
      USD: [
        // Restated comparative for 2025 in the successor's first 10-K.
        fact("2025-01-01", "2025-12-31", 325, "S26", "10-K", "2027-02-15"),
        fact("2026-01-01", "2026-12-31", 340, "S26", "10-K", "2027-02-15"),
      ],
    },
  });
  const alone = extractFinancials(successor).periods.filter((p) => p.type === "FY");
  const merged = extractFinancials(mergeCompanyFacts(successor, [{ cik: 34088, cf: predecessor }])).periods.filter((p) => p.type === "FY");
  assert.equal(alone.length, 2);
  assert.deepEqual(merged.map((p) => [p.end, p.values.revenue.value, p.values.revenue.cik]), [
    ["2023-12-31", 300, 34088],
    ["2024-12-31", 310, 34088],
    ["2025-12-31", 325, 2115436], // the successor's later filing wins
    ["2026-12-31", 340, 2115436],
  ]);
});

// Successor's first 10-K repeats the predecessor's 2024 and 2025 figures.
const verifySuccessor = cfOf(200, {
  Revenues: { USD: [
    fact("2024-01-01", "2024-12-31", 1000, "S", "10-K", "2027-02-15"),
    fact("2025-01-01", "2025-12-31", 1100, "S", "10-K", "2027-02-15"),
    fact("2026-01-01", "2026-12-31", 1200, "S", "10-K", "2027-02-15"),
  ] },
  Assets: { USD: [fact(null, "2025-12-31", 5000, "S", "10-K", "2027-02-15")] },
});
const truePredecessor = cfOf(100, {
  Revenues: { USD: [
    fact("2023-01-01", "2023-12-31", 900, "P", "10-K", "2024-02-15"),
    fact("2024-01-01", "2024-12-31", 1000, "P", "10-K", "2025-02-15"),
    fact("2025-01-01", "2025-12-31", 1100, "P", "10-K", "2026-02-15"),
  ] },
  Assets: { USD: [fact(null, "2025-12-31", 5000, "P", "10-K", "2026-02-15")] },
});
const unrelated = cfOf(300, {
  Revenues: { USD: [
    fact("2024-01-01", "2024-12-31", 70, "U", "10-K", "2025-02-15"),
    fact("2025-01-01", "2025-12-31", 80, "U", "10-K", "2026-02-15"),
    // Still files after the reorganization.
    fact("2026-01-01", "2026-12-31", 90, "U", "10-K", "2027-02-15"),
  ] },
});

test("a cited company is verified when its figures match the successor's comparatives", () => {
  assert.deepEqual(verifyPredecessor(verifySuccessor, truePredecessor, "2026-07-01"), { overlaps: 3, matches: 3, verified: true });
  assert.deepEqual(verifyPredecessor(verifySuccessor, unrelated, "2026-07-01"), { overlaps: 2, matches: 0, verified: false });
  // Nothing to compare: not verified.
  assert.equal(verifyPredecessor(verifySuccessor, cfOf(400, {}), "2026-07-01").verified, false);
});

test("a successor's other revenue tag and 52/53-week dates still match (QuidelOrtho and Quidel)", () => {
  const successor = cfOf(1906324, { Revenues: { USD: [
    fact("2019-12-30", "2021-01-03", 1662, "S", "10-K", "2022-03-01"),
    fact("2021-01-04", "2022-01-02", 1699, "S", "10-K", "2022-03-01"),
  ] } });
  const quidel = cfOf(353569, { RevenueFromContractWithCustomerExcludingAssessedTax: { USD: [
    fact("2020-01-01", "2020-12-31", 1662, "P", "10-K", "2021-02-20"),
    fact("2021-01-01", "2021-12-31", 1699, "P", "10-K", "2022-02-20"),
  ] } });
  assert.deepEqual(verifyPredecessor(successor, quidel, "2022-05-27"), { overlaps: 2, matches: 2, verified: true });
  // A quarter isn't the same period as a year that ends near it.
  const quarter = cfOf(353569, { Revenues: { USD: [fact("2020-10-01", "2020-12-31", 1662, "P", "10-Q", "2021-02-20")] } });
  assert.equal(verifyPredecessor(successor, quarter, "2022-05-27").overlaps, 0);
});

test("a few restated comparatives are tolerated (at least 75% must match)", () => {
  const restated = structuredClone(truePredecessor);
  restated.facts["us-gaap"].Revenues.units.USD[1].val = 980; // 2024 later restated by the successor
  const r = verifyPredecessor(verifySuccessor, restated, "2026-07-01");
  assert.deepEqual([r.matches, r.overlaps, r.verified], [2, 3, false]); // 67% → not enough
  const more = structuredClone(verifySuccessor);
  more.facts["us-gaap"].StockholdersEquity = { units: { USD: [fact(null, "2024-12-31", 3000, "S", "10-K", "2027-02-15"), fact(null, "2025-12-31", 3100, "S", "10-K", "2027-02-15")] } };
  const restated2 = structuredClone(restated);
  restated2.facts["us-gaap"].StockholdersEquity = { units: { USD: [fact(null, "2024-12-31", 3000, "P", "10-K", "2025-02-15"), fact(null, "2025-12-31", 3100, "P", "10-K", "2026-02-15")] } };
  const r2 = verifyPredecessor(more, restated2, "2026-07-01");
  assert.deepEqual([r2.matches, r2.overlaps, r2.verified], [4, 5, true]); // 80%
});

test("among several cited companies, the single one whose figures match is picked", () => {
  const pick = pickVerifiedPredecessor(verifySuccessor, [{ cik: 300, cf: unrelated }, { cik: 100, cf: truePredecessor }], "2026-07-01");
  assert.equal(pick.cik, 100);
  const none = pickVerifiedPredecessor(verifySuccessor, [{ cik: 300, cf: unrelated }], "2026-07-01");
  assert.equal(none.cik, null);
  const two = pickVerifiedPredecessor(verifySuccessor, [{ cik: 100, cf: truePredecessor }, { cik: 101, cf: truePredecessor }], "2026-07-01");
  assert.equal(two.cik, null, "two matching companies: no automatic link");
});

test("a detected predecessor only adds history from before the successor filing", () => {
  const merged = mergeCompanyFacts(verifySuccessor, [{ cik: 300, cf: unrelated, before: "2026-07-01" }]);
  const ends = merged.facts["us-gaap"].Revenues.units.USD.filter((f) => f.cik === 300).map((f) => f.end);
  assert.deepEqual(ends, ["2024-12-31", "2025-12-31"]); // its 2026 figures are ignored
});

test("the manual mapping file links XOM's new registrant to Exxon Mobil Corp", () => {
  const json = JSON.parse(readFileSync(new URL("../../pipeline/predecessors.json", import.meta.url), "utf8"));
  const links = loadManualLinks(json);
  assert.deepEqual(links.get(2115436).predecessorCiks, [34088]);
  assert.equal(links.get(2115436).ticker, "XOM");
  // Every entry is well formed.
  for (const l of json.links) {
    assert.ok(Number.isInteger(l.successor_cik) && Array.isArray(l.predecessor_ciks) && l.note, JSON.stringify(l));
  }
});

// ── 4. Sample ──

test("the sample has 25 US 10-K filers (no NATH) plus the two foreign filers to exclude", () => {
  assert.ok(!SAMPLE_TICKERS.includes("NATH"));
  assert.ok(SAMPLE_TICKERS.includes("HCKT"));
  const us = SAMPLE_TICKERS.filter((t) => !EXPECTED_EXCLUSIONS.includes(t));
  assert.equal(us.length, 25);
  assert.equal(new Set(SAMPLE_TICKERS).size, SAMPLE_TICKERS.length);
  for (const t of ["AAPL", "MSFT", "JPM", "KO"]) assert.ok(us.includes(t));
  for (const t of SPOT_CHECK) assert.ok(us.includes(t), t);
});

test("P/E ignores trailing EPS that disagrees with net income (reverse-split mix-ups) and uses market cap ÷ net income", async () => {
  const { priceMetrics, epsConsistent } = await import("./metrics.js");
  // CDT-style: net loss but EPS of +$8.9M after a reverse split → no P/E, not 0.0x.
  assert.equal(epsConsistent({ eps_ttm: 8948018.95, net_income_ttm: -34.6e6 }, 1.6e6), false);
  assert.equal(priceMetrics({ eps_ttm: 8948018.95, net_income_ttm: -34.6e6 }, { price: 0.13, sharesOutstanding: 1.6e6, isFinancial: false }).pe, null);
  // Same sign but net income ÷ EPS is 1,000× the share count → market cap ÷ net income instead.
  const odd = priceMetrics({ eps_ttm: 500, net_income_ttm: 5e6 }, { price: 10, sharesOutstanding: 1e7, isFinancial: false });
  assert.equal(odd.pe, 10 * 1e7 / 5e6);
  // Consistent EPS is still used directly.
  assert.equal(epsConsistent({ eps_ttm: 2, net_income_ttm: 2e8 }, 1.05e8), true);
  assert.equal(priceMetrics({ eps_ttm: 2, net_income_ttm: 2e8 }, { price: 40, sharesOutstanding: 1.05e8, isFinancial: false }).pe, 20);
});

test("cash in EV includes short-term investments and long-term marketable securities, with sources", async () => {
  const { extractFinancials } = await import("./xbrl.js");
  const { fundamentalMetrics, priceMetrics } = await import("./metrics.js");
  const fact = (val, end, accn) => ({ val, end, accn, form: "10-Q", filed: "2026-10-30", fy: 2026, fp: "Q3" });
  const instants = (val, accn) => ({ units: { USD: [fact(val, "2026-09-30", accn)] } });
  // Apple-style: separate current and non-current marketable securities.
  const apple = { facts: { "us-gaap": {
    CashAndCashEquivalentsAtCarryingValue: instants(36.3e9, "A-1"),
    MarketableSecuritiesCurrent: instants(20.4e9, "A-1"),
    MarketableSecuritiesNoncurrent: instants(80.2e9, "A-1"),
    LongTermInvestments: instants(999e9, "A-1"), // not counted: may hold stakes that don't trade
    LongTermDebt: instants(90e9, "A-1"),
  } } };
  const bs = extractFinancials(apple).balanceSheet;
  assert.equal(bs.short_term_investments.value, 20.4e9);
  assert.equal(bs.short_term_investments.tag, "MarketableSecuritiesCurrent");
  assert.equal(bs.short_term_investments.accn, "A-1");
  assert.equal(bs.long_term_marketable_securities.value, 80.2e9);
  const fund = fundamentalMetrics({ ttm: null, fyLatest: null, fyPrior: null, balanceSheet: bs, isFinancial: false });
  assert.equal(fund.cash_and_investments, 36.3e9 + 20.4e9 + 80.2e9);
  const pm = priceMetrics(fund, { price: 100, sharesOutstanding: 1e9, isFinancial: false });
  assert.equal(pm.enterprise_value, 100e9 + 90e9 - 136.9e9);

  // Combined line only: short-term investments = total − cash, marked derived with both inputs.
  const combined = { facts: { "us-gaap": {
    CashAndCashEquivalentsAtCarryingValue: instants(20e9, "M-1"),
    CashCashEquivalentsAndShortTermInvestments: instants(64e9, "M-1"),
  } } };
  const sti = extractFinancials(combined).balanceSheet.short_term_investments;
  assert.equal(sti.value, 44e9);
  assert.equal(sti.derived, "cash and short-term investments − cash");
  assert.equal(sti.inputs.length, 2);

  // Rows written before the new fields existed still work (cash only).
  assert.equal(priceMetrics({ cash: 5, total_debt: 10 }, { price: 1, sharesOutstanding: 100, isFinancial: false }).enterprise_value, 105);
});
