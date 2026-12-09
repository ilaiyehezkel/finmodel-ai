import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractFinancials } from "./xbrl.js";
import { fundamentalMetrics } from "./metrics.js";
import { classifySubmission, hasFinancialStatements } from "./universe.js";
import {
  classifySic, isFinancialSic, loadSectorOverrides, applySectorOverride, computeGroupStats, SECTORS,
} from "./sectors.js";

const fact = (start, end, val, accn, form = "10-K", filed = "2026-02-15") => ({ start, end, val, accn, form, filed });
const cfOf = (usGaap) => ({ facts: { "us-gaap": Object.fromEntries(Object.entries(usGaap).map(([t, f]) => [t, { units: { USD: f } }])) } });

// ── Operating income derived from pretax income + interest expense ──

const noOperatingLine = () => cfOf({
  Revenues: [fact("2025-01-01", "2025-12-31", 1000, "K")],
  IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest: [fact("2025-01-01", "2025-12-31", 500, "K")],
  InterestExpense: [fact("2025-01-01", "2025-12-31", 50, "K")],
  DepreciationDepletionAndAmortization: [fact("2025-01-01", "2025-12-31", 100, "K")],
});

test("operating income = pretax income + interest expense when no operating income line is reported", () => {
  const fy = extractFinancials(noOperatingLine()).periods.find((p) => p.type === "FY");
  const oi = fy.values.operating_income;
  assert.equal(oi.value, 550);
  assert.equal(oi.derived, "pretax income + interest expense");
  assert.equal(oi.tag, "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest+InterestExpense");
  assert.deepEqual(oi.inputs.map((i) => [i.value, i.accn, i.end]), [[500, "K", "2025-12-31"], [50, "K", "2025-12-31"]]);

  // This is what unblocks EBITDA.
  const ttm = extractFinancials(noOperatingLine()).periods.find((p) => p.type === "TTM");
  assert.equal(fundamentalMetrics({ ttm, isFinancial: false }).ebitda_ttm, 650); // 550 + 100 D&A
});

test("a reported operating income line is always used instead of the derived one", () => {
  const cf = noOperatingLine();
  cf.facts["us-gaap"].OperatingIncomeLoss = { units: { USD: [fact("2025-01-01", "2025-12-31", 520, "K")] } };
  const oi = extractFinancials(cf).periods.find((p) => p.type === "FY").values.operating_income;
  assert.deepEqual([oi.value, oi.derived], [520, null]);
});

test("operating income isn't derived for banks and insurers, or without both inputs", () => {
  const bank = extractFinancials(noOperatingLine(), { isFinancial: true }).periods.find((p) => p.type === "FY");
  assert.equal(bank.values.operating_income, null);

  const cf = noOperatingLine();
  delete cf.facts["us-gaap"].InterestExpense;
  assert.equal(extractFinancials(cf).periods.find((p) => p.type === "FY").values.operating_income, null);
});

// ── Trusts and certificates excluded ──

const sub = (sic) => ({
  name: "Some Trust", sic: String(sic), fiscalYearEnd: "1231",
  filings: { recent: { accessionNumber: ["a"], form: ["10-Q"], filingDate: ["2026-11-01"], reportDate: ["2026-09-30"] } },
});

test("asset-backed trust certificates (SIC 6189) are excluded", () => {
  const c = classifySubmission(sub(6189), { today: "2026-12-09" });
  assert.deepEqual([c.include, c.reason], [false, "asset-backed trust certificates (SIC 6189)"]);
});

test("a company with no XBRL financial statements (royalty trust, bond-only listing) is detected", () => {
  assert.equal(hasFinancialStatements(null), false);
  assert.equal(hasFinancialStatements({ facts: { dei: { EntityCommonStockSharesOutstanding: {} } } }), false);
  assert.equal(hasFinancialStatements({ facts: { "us-gaap": {} } }), false);
  assert.equal(hasFinancialStatements(noOperatingLine()), true);
});

// ── Sectors ──

test("health plans (SIC 6324) are Health Care and not flagged as financial", () => {
  assert.deepEqual(classifySic(6324), { industry: "Managed Health Care", sector: "Health Care" });
  assert.equal(isFinancialSic(6324), false);
  assert.equal(isFinancialSic(6311), true); // life insurance is still financial
});

const overridesJson = JSON.parse(readFileSync(new URL("../../pipeline/sector-overrides.json", import.meta.url), "utf8"));

test("the sector override file moves Walmart, Disney and Exxon to the right peer groups", () => {
  const overrides = loadSectorOverrides(overridesJson);
  const find = (t) => overridesJson.overrides.find((o) => o.ticker === t).cik;
  assert.deepEqual(applySectorOverride(overrides, find("WMT"), classifySic(5331)), { industry: "Consumer Staples Retail", sector: "Consumer Staples", overridden: true });
  assert.deepEqual(applySectorOverride(overrides, find("DIS"), classifySic(7990)), { industry: "Media & Entertainment", sector: "Communication Services", overridden: true });
  assert.deepEqual(applySectorOverride(overrides, find("XOM"), classifySic(2911)), { industry: "Integrated Oil & Gas", sector: "Energy", overridden: true });
  // A company without an override keeps its SIC group.
  assert.deepEqual(applySectorOverride(overrides, 1, classifySic(5331)), { industry: "Retail", sector: "Consumer Discretionary" });
  // Every entry is complete, uses a known sector, and appears once.
  const ciks = overridesJson.overrides.map((o) => o.cik);
  assert.equal(new Set(ciks).size, ciks.length);
  for (const o of overridesJson.overrides) {
    assert.ok(Number.isInteger(o.cik) && o.ticker && o.industry && o.reason && SECTORS.includes(o.sector), JSON.stringify(o));
  }
});

test("an override with an unknown sector is rejected", () => {
  assert.throws(() => loadSectorOverrides({ overrides: [{ cik: 1, ticker: "X", industry: "Y", sector: "Retailish" }] }), /Unknown sector/);
});

test("overrides change which group's percentiles a company counts toward", () => {
  const overrides = loadSectorOverrides(overridesJson);
  const wmt = overridesJson.overrides.find((o) => o.ticker === "WMT").cik;
  const rows = [{ cik: wmt, ...classifySic(5331), pe: 30 }].map((c) => ({ ...c, ...applySectorOverride(overrides, c.cik, c) }));
  const stats = computeGroupStats(rows);
  assert.ok(stats.some((s) => s.level === "sector" && s.group_name === "Consumer Staples" && s.metric === "pe" && s.n === 1));
  assert.ok(!stats.some((s) => s.group_name === "Consumer Discretionary"));
});

// ── Workflow ──

test("the workflow uses actions that run on Node 24", () => {
  const yml = readFileSync(new URL("../../.github/workflows/market-data.yml", import.meta.url), "utf8");
  assert.match(yml, /actions\/checkout@v7/);
  assert.match(yml, /actions\/setup-node@v7/);
  assert.doesNotMatch(yml, /@v4\b/);
});
