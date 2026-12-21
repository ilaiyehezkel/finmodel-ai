import { test } from "node:test";
import assert from "node:assert/strict";
import { classifySubmission, isBdc, BDC_GROUP } from "./universe.js";
import { classifySic } from "./sectors.js";
import { checkClassification } from "../health/checks.js";
import { combinedStubs, extractFinancials, splitPairs, PREDECESSOR_SUCCESSOR } from "./xbrl.js";
import { labelsPeriods, withPredecessorPairs } from "./predecessorPeriods.js";
import { combinedYears, combinedYearNotes } from "../valuation/dataNotes.js";

const sub = (sic, fileNumber, form = "10-K") => ({
  sic: sic ? String(sic) : "", name: "X", fiscalYearEnd: "1231",
  filings: { recent: { form: [form], filingDate: ["2026-11-05"], reportDate: ["2026-09-30"], fileNumber: [fileNumber] } },
});

test("business development companies: an 814- file number and no SIC code", () => {
  const c = classifySubmission(sub(null, "814-00663"), { today: "2026-12-20" }); // Ares Capital
  assert.equal(c.include, true);
  assert.equal(c.industry, BDC_GROUP.industry);
  assert.equal(c.sector, "Financials");
  assert.equal(c.isFinancial, true);
  assert.equal(isBdc(sub(6799, "814-00001")), true, "a financial SIC code too");
  assert.equal(isBdc(sub(3674, "814-00001")), false, "an operating company keeps its industry");
  assert.equal(isBdc(sub(null, "001-08604")), false);
  assert.deepEqual(classifySic(7600), { industry: "Business Services", sector: "Industrials" }); // Team Inc
});

test("classification check: a small industry uses its sector, as the valuation page does (Honeywell)", () => {
  const companies = [
    { ticker: "HON", industry: "Industrial Automation", sector: "Industrials", sic: 3724 },
    { ticker: "SPGI", industry: "Financial Data & Exchanges", sector: "Financials", sic: 7320 },
    { ticker: "ZZZ", industry: "Odd", sector: "Financials", sic: 7320 },
  ];
  const stats = { industries: new Set(), sectors: new Set(["Industrials", "Financials"]) };
  const c = checkClassification(companies, stats, new Set(["Financial Data & Exchanges"]));
  // ZZZ: industry unlike its sector (SIC 7320 is Industrials), no hand-picked group, too few same-SIC companies.
  assert.deepEqual(c.details.noPeers, ["ZZZ"]);
  assert.equal(checkClassification(companies.slice(0, 1), { industries: new Set(), sectors: new Set() }).details.noPeers[0], "HON", "no sector statistics either");
});

// Diebold Nixdorf's 2024 10-K: 2023 in two pieces around its emergence from Chapter 11.
const piece = (start, end, val, accn = "K24") => ({ start, end, val, accn, form: "10-K", filed: "2025-02-25", fy: 2024 });
const DBD = {
  facts: { "us-gaap": {
    Revenues: { units: { USD: [
      piece("2022-01-01", "2022-12-31", 3460.7e6), piece("2023-01-01", "2023-08-11", 2131.9e6), piece("2023-08-12", "2023-12-31", 1628.6e6), piece("2024-01-01", "2024-12-31", 3751.1e6),
    ] } },
    EarningsPerShareDiluted: { units: { "USD/shares": [piece("2023-01-01", "2023-08-11", 16.74), piece("2023-08-12", "2023-12-31", 0.36)] } },
  } },
};

test("predecessor and successor periods in one filing are added into one year", () => {
  assert.equal(extractFinancials(DBD).periods.find((p) => p.type === "FY" && p.end === "2023-12-31"), undefined, "dates alone never combine");
  const pair = splitPairs(DBD)[0];
  const x = extractFinancials({ ...DBD, predecessorPairs: new Set([pair.key]) });
  const y23 = x.periods.find((p) => p.type === "FY" && p.end === "2023-12-31");
  assert.ok(y23);
  assert.ok(Math.abs(y23.values.revenue.value - 3760.5e6) < 1);
  assert.equal(y23.values.revenue.derived, `${PREDECESSOR_SUCCESSOR} (2023-01-01 to 2023-08-11 and 2023-08-12 to 2023-12-31)`);
  assert.equal(y23.values.eps_diluted, null, "per-share figures aren't added");
  const notes = combinedYearNotes({ fy: [{ fiscal_year: 2023, derived: { revenue: { how: y23.values.revenue.derived } } }] });
  assert.equal(notes[0].text, "Fiscal 2023 adds together two periods reported separately");
  assert.match(notes[0].detail, /Jan 1, 2023 to Aug 11, 2023, and Aug 12, 2023 to Dec 31, 2023/);
  assert.deepEqual(combinedYears([{ fiscal_year: 2024, derived: null }]), []);
});

test("predecessor and successor: not combined across filings, with a gap, or when either piece is a normal period", () => {
  const map = (facts) => new Map(facts.map((f) => [`${f.start}|${f.end}`, f]));
  const any = { has: () => true };
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-08-11", 1), piece("2023-08-12", "2023-12-31", 1)]), any).length, 1);
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-08-11", 1), piece("2023-08-12", "2023-12-31", 1)])).length, 0, "not confirmed by the filing");
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-08-20", 1), piece("2023-08-12", "2023-12-31", 1)]), any).length, 0, "overlapping");
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-08-11", 1, "A"), piece("2023-08-12", "2023-12-31", 1, "B")]), any).length, 0);
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-08-11", 1), piece("2023-08-13", "2023-12-31", 1)]), any).length, 0);
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-06-30", 1), piece("2023-07-01", "2023-12-31", 1)]), any).length, 0, "two halves");
  assert.equal(combinedStubs(map([piece("2023-01-01", "2023-08-11", 1), piece("2023-08-12", "2023-12-31", 1), piece("2023-01-01", "2023-12-31", 5)]), any).length, 0, "the filing gives the year itself");
});

test("predecessor and successor: the filing's own labels decide (Diebold Nixdorf against Oramed's changed year end)", async () => {
  const dbd = "Successor Period from August 12, 2023 through December 31, 2023 | Predecessor Period from January 1, 2023 through August 11, 2023";
  const oramed = "transition period from September 1, 2021 to December 31, 2021 | eight months ended August 31, 2021. The successor to our former auditor";
  assert.equal(labelsPeriods(dbd, { cut: "2023-08-11", next: "2023-08-12" }), true);
  assert.equal(labelsPeriods(oramed, { cut: "2021-08-31", next: "2021-09-01" }), false);
  // Only one side labelled: not combined.
  assert.equal(labelsPeriods(dbd.replace("Successor", ""), { cut: "2023-08-11", next: "2023-08-12" }), false);

  const sec = (html) => ({
    submissions: async () => ({ filings: { recent: { accessionNumber: ["K24"], primaryDocument: ["k.htm"] }, files: [] } }),
    submissionsPage: async () => null, document: async () => html,
  });
  const yes = await withPredecessorPairs(sec(`<p>${dbd}</p>`), [1], DBD);
  assert.equal(yes.confirmed.length, 1);
  assert.ok(extractFinancials(yes.cf).periods.some((p) => p.end === "2023-12-31" && p.type === "FY"));
  const no = await withPredecessorPairs(sec(`<p>${oramed}</p>`), [1], DBD);
  assert.equal(no.rejected.length, 1);
  assert.ok(!extractFinancials(no.cf).periods.some((p) => p.end === "2023-12-31" && p.type === "FY"));
  // A filing that can't be read stops the company, so its stored figures stay.
  await assert.rejects(withPredecessorPairs(sec(null), [1], DBD), /couldn't read filing/);
});

import { filingStatus } from "./staleness.js";

test("overdue: a 16-week fourth quarter waits for the 10-K (Bridgford Foods)", () => {
  const s = filingStatus({ lastPeriodEnd: "2026-07-10", fiscalYearEnd: "1030", now: new Date("2026-12-21T12:00:00Z") });
  assert.equal(s.expectedForm, "10-K");
  assert.equal(s.nextPeriodEnd, "2026-10-30");
  assert.equal(s.overdue, false);
  // An ordinary quarter is unchanged.
  const q = filingStatus({ lastPeriodEnd: "2026-06-30", fiscalYearEnd: "1231", now: new Date("2026-12-21T12:00:00Z") });
  assert.equal(q.expectedForm, "10-Q");
  assert.equal(q.nextPeriodEnd, "2026-09-30");
  assert.equal(q.overdue, true);
});

test("universe: a company that became a fund, or deregistered and stopped filing, is left out", () => {
  const sub = (forms) => ({ sic: "6798", name: "X", fiscalYearEnd: "1231", filings: { recent: {
    form: forms.map((f) => f[0]), filingDate: forms.map((f) => f[1]), reportDate: forms.map((f) => f[2] || ""), fileNumber: forms.map(() => "001-1"),
  } } });
  const today = { today: "2026-12-21" };
  assert.match(classifySubmission(sub([["N-CSRS", "2026-11-20"], ["10-K", "2025-06-23", "2025-03-31"]]), today).reason, /registered fund/);
  assert.match(classifySubmission(sub([["15-12G", "2026-06-12"], ["10-Q", "2026-05-05", "2026-03-31"]]), today).reason, /deregistered/);
  // A Form 15 for warrants with 10-Qs still on time: kept.
  assert.equal(classifySubmission(sub([["15-12B", "2026-11-20"], ["10-Q", "2026-11-05", "2026-09-30"]]), today).include, true);
});

test("universe: acquired and delisted (Organon), but not a listing moved elsewhere", () => {
  const sub = (forms) => ({ sic: "2834", name: "X", fiscalYearEnd: "1231", filings: { recent: {
    form: forms.map((f) => f[0]), filingDate: forms.map((f) => f[1]), reportDate: forms.map(() => ""), fileNumber: forms.map(() => "001-1"), items: forms.map((f) => f[2] || ""),
  } } });
  const today = { today: "2026-12-21" };
  const ogn = classifySubmission(sub([["25-NSE", "2026-12-11"], ["8-K", "2026-12-11", "1.02,2.01,3.01,3.03,5.01"], ["10-Q", "2026-10-30"]]), today);
  assert.match(ogn.reason, /acquired and delisted/);
  assert.equal(classifySubmission(sub([["25", "2026-12-11"], ["8-A12B", "2026-12-11"], ["10-Q", "2026-10-30"]]), today).include, true);
  // A SPAC merger (NTH Cycle): the shell's units delisted, the company trades on.
  assert.equal(classifySubmission(sub([["8-K", "2026-12-09", "1.01,2.01,3.03,5.01,5.06"], ["25-NSE", "2026-12-04"], ["10-Q", "2026-11-16"]]), today).include, true);
});
