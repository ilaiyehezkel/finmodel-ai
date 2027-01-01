import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ownPeriodFacts, guardedOut, guardLines, futureDates } from "./dateGuard.js";
import { extractFinancials, latestPublicFloat, latestSharesOutstanding } from "./xbrl.js";
import { applyRecast, loadRecasts } from "./recasts.js";

// Like PennyMac Trust's 10-Q: the balance sheet of the quarter, and debt
// from a repayment table dated at a year still ahead.
const q = { accn: "a-26-1", form: "10-Q", filed: "2026-11-03" };
const usd = (list) => ({ units: { USD: list } });
const pmt = {
  cik: 1464423,
  facts: {
    "us-gaap": {
      Assets: usd([{ ...q, end: "2026-09-30", val: 30_000 }]),
      Revenues: usd([{ ...q, start: "2026-07-01", end: "2026-09-30", val: 100 }]),
      LongTermDebt: usd([
        { ...q, end: "2026-09-30", val: 24_700 },
        { ...q, end: "2030-09-30", val: 1_562 },
      ]),
    },
    dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ ...q, end: "2026-10-30", val: 87 }] } } },
  },
};

test("a repayment table dated ahead never becomes the balance sheet", () => {
  const { balanceSheet } = extractFinancials(pmt);
  assert.equal(balanceSheet.date, "2026-09-30");
  assert.equal(balanceSheet.total_debt.value, 24_700);
});

test("facts after the filing's own period are left out, cover page facts kept", () => {
  const debt = [{ ...q, end: "2026-10-15", val: 999 }]; // an event after the balance sheet date
  const cf = ownPeriodFacts({ facts: { ...pmt.facts, "us-gaap": { ...pmt.facts["us-gaap"], DebtInstrumentCarryingAmount: usd(debt) } } });
  assert.deepEqual(cf.facts["us-gaap"].DebtInstrumentCarryingAmount.units.USD, []);
  assert.equal(cf.facts["us-gaap"].LongTermDebt.units.USD.length, 1);
  assert.equal(cf.facts.dei.EntityCommonStockSharesOutstanding.units.shares.length, 1);
});

test("a filing with no balance sheet or full period keeps everything up to its filing date", () => {
  const cf = ownPeriodFacts({ facts: { "us-gaap": { Cash: usd([{ ...q, end: "2026-09-30", val: 1 }, { ...q, end: "2027-09-30", val: 2 }]) } } });
  assert.deepEqual(cf.facts["us-gaap"].Cash.units.USD.map((f) => f.val), [1]);
});

test("a company with a date ahead of today is refused, dates rightly ahead are not looked at", () => {
  const ok = {
    cls: { lastPeriodEnd: "2026-09-30" },
    fund: { balance_sheet_date: "2026-09-30" },
    extracted: { splitAnnounced: { effective: "2027-01-04" }, periods: [] },
    status: { dueBy: "2027-03-31" },
  };
  assert.deepEqual(futureDates(ok, "2027-01-01"), []);
  const bad = { ...ok, fund: { balance_sheet_date: "2030-09-30", traits: { balanceSheet: { date: "2030-09-30" } } } };
  assert.deepEqual(futureDates(bad, "2027-01-01"), ["balance sheet date 2030-09-30", "balance sheet date (traits) 2030-09-30"]);
});

// The facts below are the saved ones, as the SEC company facts give them.

test("Honeywell's recast quarter to June 30 stays, though its 8-K was filed on June 29", () => {
  const recasts = loadRecasts(JSON.parse(readFileSync(new URL("../../pipeline/recasts.json", import.meta.url), "utf8")));
  const [entry] = recasts.get(773840);
  const recast = applyRecast({ cik: 773840, facts: {} }, entry);
  const cf = ownPeriodFacts(recast);
  assert.equal(cf, recast); // nothing left out
  const quarter = extractFinancials(cf).periods.find((p) => p.type === "Q" && p.end === "2026-06-30");
  assert.equal(quarter.values.revenue.value, 5_187_000_000);
  assert.equal(quarter.values.net_income.value, 5_303_000_000);
});

const dei = (tag, unit, list) => ({ cik: 1, facts: { dei: { [tag]: { units: { [unit]: list } } } } });

test("a share count typed with a date after its filing is kept, dated at the filing", () => {
  // Sportsman's Warehouse, 10-Q filed 2026-12-09, cover dated 2026-12-10.
  const cf = ownPeriodFacts(dei("EntityCommonStockSharesOutstanding", "shares", [
    { end: "2026-09-01", val: 39141465, accn: "0001193125-26-378442", form: "10-Q", filed: "2026-09-01" },
    { end: "2026-12-10", val: 39226876, accn: "0001193125-26-492085", form: "10-Q", filed: "2026-12-09" },
  ]));
  const s = latestSharesOutstanding(cf);
  assert.equal(s.value, 39226876);
  assert.equal(s.asOf, "2026-12-09");
});

test("a public float typed with a date after its filing is kept", () => {
  // Urban Outfitters: the 10-K filed 2026-04-01 dates its float 2026-07-31.
  const cf = ownPeriodFacts(dei("EntityPublicFloat", "USD", [
    { end: "2024-07-31", val: 3070003884, accn: "0000950170-25-048506", form: "10-K", filed: "2025-04-01" },
    { end: "2026-07-31", val: 4829187910, accn: "0001193125-26-137916", form: "10-K", filed: "2026-04-01" },
  ]));
  assert.deepEqual(latestPublicFloat(cf), { value: 4829187910, asOf: "2026-04-01", accn: "0001193125-26-137916" });
});

test("a run says which figures were left out, and flags a newest one that is gone", () => {
  const read = (end, shares) => ({
    extracted: { periods: [{ type: "Q", end, values: { revenue: { value: 5 } } }], sharesOutstanding: shares },
    publicFloat: { value: 10, asOf: "2026-06-30" },
  });
  const before = read("2026-09-30", { value: 100, asOf: "2026-10-30" });
  const after = { extracted: { periods: [], sharesOutstanding: { value: 90, asOf: "2026-07-30" } }, publicFloat: before.publicFloat };
  const out = guardedOut(before, after);
  assert.deepEqual(out.lost, ["newest quarter 2026-09-30", "share count 100 of 2026-10-30"]);
  const lines = guardLines("AAA", out);
  assert.match(lines[0], /date guard AAA: newest quarter 2026-09-30 is no longer read/);
  assert.match(lines.at(-1), /financials Q 2026-09-30 revenue 5 \(now none\)/);
  assert.deepEqual(guardLines("AAA", guardedOut(before, before)), []);
});
