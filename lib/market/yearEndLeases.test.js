import test from "node:test";
import assert from "node:assert/strict";
import { addUncountedLeases, carryYearEndLeases, mayMissLeases } from "./yearEndLeases.js";
import { leaseDateNote } from "../valuation/compute.js";

const M = 1e6;
const facts = (tags) => ({ facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([t, rows]) => [t, { units: { USD: rows.map(([end, v]) => ({ end, val: v * M, filed: end })) } }])) } });
const company = ({ now, tag, year, yearTag = tag, leases = null, end = "2025-12-31", date = "2026-09-30", labels = [] }) => {
  const latest = { value: now * M, tag };
  return {
    balanceSheet: { date, total_debt: latest }, statedBalance: { debtLines: labels.map((label) => ({ label })) },
    periods: [
      { type: "FY", end, values: { total_debt: { value: year * M, tag: yearTag, ...(leases ? { financeLeases: leases * M } : {}) } } },
      { type: "TTM", end: date, values: { total_debt: latest } },
    ],
  };
};
const COST = () => company({ now: 6161, tag: "LongTermDebtNoncurrent+LongTermDebtCurrent", year: 7575, yearTag: "LongTermDebtNoncurrent+LongTermDebtCurrent+FinanceLeaseLiability", leases: 1413, end: "2026-08-30", date: "2026-11-22" });

test("leases stated only at the year end are carried to the latest debt with their date (Costco)", () => {
  const ex = COST();
  assert.deepEqual(carryYearEndLeases(ex, facts({ FinanceLeaseLiability: [["2026-08-30", 1413]] })), { value: 1413 * M, asOf: "2026-08-30" });
  assert.equal(ex.balanceSheet.total_debt.value, 7574 * M);
  assert.equal(ex.balanceSheet.total_debt.financeLeasesAsOf, "2026-08-30");
  assert.equal(ex.periods[1].values.total_debt.value, 7574 * M, "the 12-month row too");
  assert.equal(ex.periods[0].values.total_debt.value, 7575 * M, "the fiscal year stays");
  assert.equal(carryYearEndLeases(ex, facts({})), null, "never twice");
});

test("not carried when the 10-Q states them, a line names leases, the year had none on top, or the year end is old", () => {
  assert.equal(carryYearEndLeases(COST(), facts({ FinanceLeaseLiabilityCurrent: [["2026-11-22", 0]] })), null);
  assert.equal(carryYearEndLeases(company({ now: 100, tag: "LongTermDebt", year: 100, leases: 10, labels: ["Long-term debt and finance leases"] }), facts({})), null);
  assert.equal(carryYearEndLeases(company({ now: 100, tag: "LongTermDebt", year: 100 }), facts({})), null);
  assert.equal(carryYearEndLeases(company({ now: 100, tag: "LongTermDebt", year: 100, leases: 10, end: "2024-12-31" }), facts({})), null);
  // The year's debt had leases on top, but the quarter's tag may hold them.
  assert.equal(carryYearEndLeases(company({ now: 100, tag: "LongTermDebtAndCapitalLeaseObligations", year: 100, yearTag: "LongTermDebt+FinanceLeaseLiability", leases: 10 }), facts({})), null);
});

test("a debt tag named for leases: added when the 10-K puts them in other lines (L3Harris), not when it doesn't say or names debt", () => {
  const cf = facts({ FinanceLeaseLiabilityCurrent: [["2026-01-02", 10]], FinanceLeaseLiabilityNoncurrent: [["2026-01-02", 221]] });
  const make = () => company({ now: 10996, tag: "LongTermDebtAndCapitalLeaseObligations", year: 11116, end: "2026-01-02", date: "2026-10-02" });
  const ex = make();
  assert.equal(mayMissLeases(ex, cf), true);
  assert.equal(addUncountedLeases(ex, cf, ["OtherLiabilitiesCurrent", "OtherLiabilitiesNoncurrent"]), 1);
  assert.equal(ex.periods[0].values.total_debt.value, 11347 * M);
  assert.equal(carryYearEndLeases(ex, cf).asOf, "2026-01-02");
  assert.equal(ex.balanceSheet.total_debt.value, 11227 * M);
  for (const lines of [[], ["LongTermDebtNoncurrent"], ["OtherLiabilitiesCurrent", "NotesAndLeases"]]) assert.equal(addUncountedLeases(make(), cf, lines), 0);
});

test("the date is shown beside the debt, only for the balance sheet it belongs to", () => {
  const c = (date) => ({ m: { balance_sheet_date: "2026-11-22" }, traits: { financeLeases: { date, value: 1413 * M, asOf: "2026-08-30" } } });
  assert.match(leaseDateNote(c("2026-11-22")), /finance leases as of August 30, 2026/);
  assert.equal(leaseDateNote(c("2026-08-30")), null);
});
