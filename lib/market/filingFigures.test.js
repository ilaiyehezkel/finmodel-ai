// Rules from the December 2026 check of every S&P 500 company against its
// own 10-K and 10-Q. Amounts in $M from the filings.
import test from "node:test";
import assert from "node:assert/strict";
import { extractFinancials } from "./xbrl.js";
import { withSpendingLines } from "./spendingLines.js";
import { withRevenueTotals } from "./revenueTotals.js";
import { withShareholderCash } from "./shareholderCash.js";
import { dropNoteOnly } from "./noteOnly.js";
import { preferredStock, owners } from "./partnerships.js";
import { totalDebt, applyStatedBalance } from "./statedDebt.js";
import { extensionFactsFromInstance, EXTENSION_AS } from "./extensionFacts.js";

// [start, end, $M, form, filed]
const facts = (rows, scale = 1e6) => rows.map(([start, end, v, form, filed]) => ({ start, end, val: v * scale, form, filed, accn: `${form}-${filed}` }));
const cfOf = (tags, more = {}) => ({ cik: 1, facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([t, rows]) => [t, { units: { USD: facts(rows) } }])) }, ...more });
const ttm = (tags, key, opts = {}, more = {}) => {
  const p = extractFinancials(cfOf(tags, more), opts).periods.find((x) => x.type === "TTM");
  return p ? { end: p.end, value: p.values[key] ? Math.round(p.values[key].value / 1e6) : null } : null;
};
const K = ["10-K", "2026-02-20"];
const Q = ["10-Q", "2026-10-30"];
const Q0 = ["10-Q", "2025-10-30"];

test("12 months: quarters counted in weeks (PepsiCo, 36 weeks)", () => {
  assert.deepEqual(ttm({ Revenues: [["2024-12-29", "2025-12-27", 93925, ...K], ["2024-12-29", "2025-09-06", 64582, ...Q0], ["2025-12-28", "2026-09-05", 68898, ...Q]] }, "revenue"), { end: "2026-09-05", value: 98241 });
});

test("12 months: one tag in the 10-K, another in the 10-Q (Cummins), only when they agree", () => {
  const C = "RevenueFromContractWithCustomerExcludingAssessedTax";
  const year = ["2025-01-01", "2025-12-31", 33670, ...K];
  const quarters = (last) => [["2025-01-01", "2025-09-30", 25134, ...Q], ["2026-01-01", "2026-09-30", 27293, ...Q], ["2025-01-01", "2025-09-30", last, ...Q0]];
  assert.equal(ttm({ Revenues: [year, ["2025-01-01", "2025-09-30", 25134, ...Q0]], [C]: quarters(25134) }, "revenue").value, 35829);
  // Another amount for the same nine months: not the same line.
  assert.notEqual(ttm({ Revenues: [year, ["2025-01-01", "2025-09-30", 20000, ...Q0]], [C]: quarters(25134) }, "revenue").value, 35829);
});

test("12 months: last year's part on the 10-K's basis", () => {
  const rows = (fy24, fy24new, fy25, before, after, now) => ({ Revenues: [
    ["2024-01-01", "2024-12-31", fy24, "10-K", "2025-02-20"], ["2024-01-01", "2024-12-31", fy24new, ...K], ["2025-01-01", "2025-12-31", fy25, ...K],
    ["2025-01-01", "2025-09-30", before, ...Q0], ["2025-01-01", "2025-09-30", after, ...Q], ["2026-01-01", "2026-09-30", now, ...Q]] });
  // Occidental's 10-K already leaves chemicals out of 2025 and 2024.
  assert.equal(ttm(rows(26725, 22019, 21593, 19841, 16481, 19862), "revenue").value, 24974);
  // Hartford's 10-K left 2024 as it was: the change came later.
  assert.equal(ttm(rows(26535, 26535, 28368, 21029, 20208, 21424), "revenue").value, 28368 + 21424 - 21029);
  // Cut again after the 10-K by a much larger deal (Honeywell).
  assert.equal(ttm(rows(38000, 34700, 37000, 30000, 14700, 15004), "revenue").value, 37000 + 15004 - 30000);
});

test("12 months: nothing bought back the year before (Boston Scientific)", () => {
  const base = { NetIncomeLoss: [["2025-01-01", "2025-12-31", 2900, ...K], ["2025-01-01", "2025-09-30", 2200, ...Q0], ["2026-01-01", "2026-09-30", 2500, ...Q]] };
  assert.equal(ttm({ ...base, PaymentsForRepurchaseOfCommonStock: [["2026-01-01", "2026-09-30", 2000, ...Q]] }, "share_repurchases").value, 2000);
  // Some of last year's is known: the year isn't zero.
  assert.equal(ttm({ ...base, PaymentsForRepurchaseOfCommonStock: [["2026-01-01", "2026-09-30", 2000, ...Q], ["2025-01-01", "2025-09-30", 95, ...Q0]] }, "share_repurchases").value, null);
});

const spend = (tags, opts, cik = 1) => Object.fromEntries(Object.entries(withSpendingLines(cfOf(tags, { cik }), opts).facts["us-gaap"]).map(([t, d]) => [t, Math.round(d.units.USD[0].val / 1e6)]));
const y = (v) => [["2025-01-01", "2025-12-31", v, ...K]];

test("capital spending: software, leased equipment, wells and construction on their own lines", () => {
  const P = "PaymentsToAcquirePropertyPlantAndEquipment";
  assert.equal(spend({ [P]: y(489), PaymentsToAcquireSoftware: y(726) })[P], 1215); // Mastercard
  assert.equal(spend({ [P]: y(2821), PaymentsToAcquireEquipmentOnLease: y(1465) })[P], 4286); // Caterpillar
  assert.equal(spend({ [P]: y(1161), PaymentsToAcquireEquipmentOnLease: y(490) }, {}, 40533)[P], 1161); // General Dynamics: a note
  assert.equal(spend({ [P]: y(300), PaymentsToAcquireSoftware: y(300) })[P], 300); // one amount, two names
  const O = "PaymentsToAcquireOtherPropertyPlantAndEquipment";
  const wells = { [O]: y(479), PaymentsToAcquireOilAndGasPropertyAndEquipment: y(6115) };
  assert.equal(spend(wells, { industry: "Oil & Gas Exploration & Production" })[O], 6594); // EOG
  assert.equal(spend(wells, { industry: "Chemicals" })[O], 479);
  const A = "PaymentsToAcquireProductiveAssets";
  assert.equal(spend({ [A]: y(3453), PaymentsForConstructionInProcess: y(8453) }, { industry: "Utilities" })[A], 8453); // American Electric Power
});

test("sales: net of interest, a bank's two parts, and a company whose tags disagree", () => {
  const total = (tags) => withRevenueTotals(cfOf(tags)).facts["us-gaap"].Revenues?.units.USD.map((f) => f.val / 1e6) ?? null;
  const C = "RevenueFromContractWithCustomerExcludingAssessedTax";
  assert.deepEqual(total({ [C]: y(41304), RevenuesNetOfInterestExpense: y(72229) }), [72229]); // American Express
  assert.deepEqual(total({ Deposits: y(1), InterestIncomeExpenseNet: y(5991), NoninterestIncome: y(2175) }), [8166]); // Huntington
  assert.equal(total({ InterestIncomeExpenseNet: y(100), NoninterestIncome: y(50) }), null); // not a bank
  const two = [["2025-01-01", "2025-12-31", 900, ...K], ["2026-01-01", "2026-09-30", 700, ...Q]];
  assert.deepEqual(total({ Deposits: y(1), Revenues: y(1200), InterestIncomeExpenseNet: two, NoninterestIncome: two }), [1200]);
});

test("note figures are left out for the companies whose statement prints another total", () => {
  assert.equal(dropNoteOnly(cfOf({ Revenues: y(6237) }, { cik: 1002047 })).facts["us-gaap"].Revenues, undefined);
  assert.ok(dropNoteOnly(cfOf({ Revenues: y(6237) })).facts["us-gaap"].Revenues);
});

test("dividends: a minus sign is dropped and preferred dividends come off only with proof", () => {
  const paid = (cf, t = "PaymentsOfDividends") => Math.round(withShareholderCash(cf).facts["us-gaap"][t].units.USD[0].val / 1e6);
  assert.equal(paid(cfOf({ PaymentsOfDividendsCommonStock: y(-2080) }), "PaymentsOfDividendsCommonStock"), 2080); // Crown Castle
  const withShares = (total, pref, dps, shares) => {
    const cf = cfOf({ PaymentsOfDividends: y(total), PreferredStockDividendsIncomeStatementImpact: y(pref) });
    cf.facts["us-gaap"].CommonStockDividendsPerShareDeclared = { units: { "USD/shares": facts(y(dps), 1) } };
    cf.facts["us-gaap"].WeightedAverageNumberOfSharesOutstandingBasic = { units: { shares: facts(y(shares)) } };
    return cf;
  };
  assert.equal(paid(withShares(1100, 100, 2, 500)), 1000);
  assert.equal(paid(withShares(1000, 100, 2, 500)), 1000); // the line is common only
  assert.equal(paid(cfOf({ PaymentsOfDividends: y(346), DividendsPreferredStock: y(345) })), 0); // Boeing
});

test("debt: a line counted twice gives way to the balance sheet page", () => {
  const page = (...lines) => ({ mixed: [], leases: false, debt: { value: lines.reduce((s, [, v]) => s + v, 0), lines: lines.map(([label, value]) => ({ label, value, tag: "x" })) } });
  const L = "LongTermDebtAndCapitalLeaseObligations";
  const hpe = { value: 21583, tag: `${L}+${L}Current+ShortTermBorrowings`, parts: [15000, 2938, 3645] };
  assert.equal(totalDebt(page(["Notes payable and short-term borrowings", 3645], ["Long-term debt", 15000]), hpe).value, 18645);
  // One debt line on the page: current maturities may be in accrued liabilities (Amazon).
  const amzn = { value: 60000, tag: "LongTermDebtNoncurrent+LongTermDebtCurrent", parts: [55000, 5000] };
  assert.equal(totalDebt(page(["Long-term debt", 55000]), amzn).value, 60000);
  // An excess no line explains stays with the tags.
  assert.equal(totalDebt(page(["Short-term", 3000], ["Long-term debt", 15000]), { ...hpe, value: 21583, parts: [15000, 500, 6083] }).value, 21583);
});

test("preferred stock comes from the balance sheet, at liquidation value when only par is shown", () => {
  const at = (v) => [[undefined, "2026-09-30", v, ...Q]];
  assert.equal(preferredStock(cfOf({ PreferredStockValue: at(20050) }), "2026-09-30"), 20050e6);
  assert.equal(preferredStock(cfOf({ PreferredStockValue: at(1), PreferredStockLiquidationPreferenceValue: at(1500) }), "2026-09-30"), 1500e6);
  assert.equal(preferredStock(cfOf({ PreferredStockValue: at(20050) }), "2025-12-31"), 0);
  assert.deepEqual(owners(cfOf({ PreferredStockValue: at(20050) }), null, { name: "JPMORGAN CHASE & CO", isFinancial: true, date: "2026-09-30" }), { preferred: 20050e6 });
});

test("company-own tags: several lines together, filed under the tag FinModel reads", () => {
  assert.equal(EXTENSION_AS.revenue, "Revenues");
  const xml = `<xbrl xmlns:dte="http://d" xmlns:xbrli="http://www.xbrl.org/2003/instance"><xbrli:context id="c"><xbrli:entity><xbrli:identifier scheme="x">1</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:startDate>2025-01-01</xbrli:startDate><xbrli:endDate>2025-12-31</xbrli:endDate></xbrli:period></xbrli:context><xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit><dte:PlantAndEquipmentExpendituresUtility contextRef="c" unitRef="usd" decimals="-6">4343000000</dte:PlantAndEquipmentExpendituresUtility><dte:PlantAndEquipmentExpendituresNonUtility contextRef="c" unitRef="usd" decimals="-6">86000000</dte:PlantAndEquipmentExpendituresNonUtility></xbrl>`;
  const cf = extensionFactsFromInstance(xml, { accession: "D-0", form: "10-K", filed: "2026-02-13" }, ["dte:PlantAndEquipmentExpendituresUtility", "dte:PlantAndEquipmentExpendituresNonUtility"], EXTENSION_AS.capex);
  assert.equal(cf.facts.finmodel.CapitalSpending.units.USD[0].val, 4429e6);
});

test("sales: rent beside a contract figure that is only fees (Camden), and net revenue despite old gross figures (Interactive Brokers)", () => {
  const C = "RevenueFromContractWithCustomerExcludingAssessedTax";
  const y = (v) => [["2025-01-01", "2025-12-31", v, ...K]];
  const at = (tags) => withRevenueTotals(cfOf(tags)).facts["us-gaap"].Revenues?.units.USD.filter((f) => f.end === "2025-12-31").map((f) => f.val / 1e6);
  assert.deepEqual(at({ OperatingLeaseLeaseIncome: y(1573), [C]: y(13) }), [1586]);
  assert.equal(at({ OperatingLeaseLeaseIncome: y(1067), [C]: y(1069) }), undefined); // the contract figure already holds the rent
  const old = ["2019-01-01", "2019-12-31"];
  assert.deepEqual(at({ RevenuesNetOfInterestExpense: [...y(6205), [...old, 1937, "10-K", "2020-02-28"]], Revenues: [[...old, 2580, "10-K", "2020-02-28"]], [C]: y(2440) }), [6205]);
  // A utility's regulated part (DTE) isn't its sales, whichever year shows it.
  assert.deepEqual(at({ RegulatedOperatingRevenue: [...y(8849), [...old, 6638, "10-K", "2020-02-28"]], Revenues: [[...old, 12168, "10-K", "2020-02-28"]] }) ?? [], []);
});

test("buybacks and dividends: a rounded figure and a part of the total give way (D.R. Horton, TransDigm)", () => {
  const y = (v) => [["2025-10-01", "2026-09-30", v, ...K]];
  const g = (tags) => withShareholderCash(cfOf(tags)).facts["us-gaap"];
  assert.equal(g({ PaymentsForRepurchaseOfCommonStock: y(3600), PaymentsForRepurchaseOfEquity: y(3523.8) }).PaymentsForRepurchaseOfCommonStock.units.USD.length, 0);
  assert.equal(g({ PaymentsForRepurchaseOfCommonStock: y(3600), PaymentsForRepurchaseOfEquity: y(5000.1) }).PaymentsForRepurchaseOfCommonStock.units.USD.length, 1);
  assert.equal(g({ PaymentsOfDividendsCommonStock: y(159), PaymentsOfDividends: y(9629) }).PaymentsOfDividendsCommonStock.units.USD.length, 0);
  assert.equal(g({ PaymentsOfDividendsCommonStock: y(600), PaymentsOfDividends: y(640) }).PaymentsOfDividendsCommonStock.units.USD.length, 1);
});

test("cash: the balance sheet's own line replaces the total with restricted cash (NVR, Lennar)", () => {
  const date = "2026-09-30", T = "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents";
  const run = (page) => {
    const cf = { cik: 1, facts: { "us-gaap": { [T]: { units: { USD: [{ end: date, val: 1499e6, filed: "2026-11-01" }] } } } } };
    const ex = { balanceSheet: { date, total_debt: null, cash: { value: 1499e6, tag: T } }, periods: [] };
    applyStatedBalance(ex, { debt: { value: 0, lines: [] }, mixed: [], byPart: false, leases: false, filing: { accession: "a", form: "10-Q", filed: "2026-11-01" }, ...page }, cf);
    return ex.balanceSheet.cash.value / 1e6;
  };
  const tag = "us-gaap_CashAndCashEquivalentsAtCarryingValue";
  assert.equal(run({ cash: { value: 1426e6, tag } }), 1426);
  assert.equal(run({ cashByPart: { value: 1426e6, tag, restricted: 73e6 } }), 1426);
  assert.equal(run({ cashByPart: { value: 900e6, tag, restricted: 73e6 } }), 1499); // parts don't add up
});

test("dividends printed under a wrong tag (Hubbell), Public Storage's without its preferred ones, and a minus sign on own tags (APA)", () => {
  const y = (v) => [["2025-01-01", "2025-12-31", v, ...K]];
  const paid = (cik, tags, t) => withShareholderCash({ ...cfOf(tags), cik }).facts["us-gaap"][t]?.units.USD[0].val / 1e6;
  assert.equal(paid(48898, { PaymentsOfDividendsMinorityInterest: y(287) }, "PaymentsOfDividendsCommonStock"), 287);
  assert.equal(paid(1, { PaymentsOfDividendsMinorityInterest: y(287) }, "PaymentsOfDividendsCommonStock"), NaN);
  assert.equal(paid(1393311, { PaymentsOfCapitalDistribution: y(2303), DividendsPreferredStockCash: y(195) }, "PaymentsOfDividends"), 2108);
  const xml = `<xbrl xmlns:apa="http://apa"><context id="a"><entity><identifier>6769</identifier></entity><period><startDate>2025-01-01</startDate><endDate>2025-12-31</endDate></period></context><unit id="u"><measure>iso4217:USD</measure></unit><apa:TreasuryStockActivityNet contextRef="a" unitRef="u" decimals="-6">-280000000</apa:TreasuryStockActivityNet></xbrl>`;
  const f = extensionFactsFromInstance(xml, { accession: "a", form: "10-K", filed: "2026-02-20" }, ["apa:TreasuryStockActivityNet"], EXTENSION_AS.buybacks);
  assert.equal(f.facts.finmodel.Buybacks.units.USD[0].val, 280e6);
});

test("debt: a lease line counts when it was exactly the finance leases at the year end (Newmont)", () => {
  const run = (atYearEnd) => {
    const cf = { cik: 1, facts: { "us-gaap": { FinanceLeaseLiability: { units: { USD: [{ end: "2025-12-31", val: atYearEnd * 1e6, filed: "2026-02-20" }] } } } } };
    const ex = { balanceSheet: { date: "2026-09-30", total_debt: { value: 5087e6, tag: "LongTermDebtNoncurrent" }, cash: { value: 1, tag: "Cash" } }, periods: [] };
    const stated = { debt: { value: 5087e6, lines: [{ label: "Debt", tag: "us-gaap_LongTermDebtNoncurrent", value: 5087e6 }] }, mixed: [], byPart: false, leases: false, leaseLine: { value: 497e6, other: { end: "2025-12-31", value: 474e6 } }, filing: { accession: "a", form: "10-Q", filed: "2026-10-22" } };
    applyStatedBalance(ex, stated, cf);
    return ex.balanceSheet.total_debt.value / 1e6;
  };
  assert.equal(run(474), 5584);
  assert.equal(run(300), 5087); // operating leases are in the line
});
