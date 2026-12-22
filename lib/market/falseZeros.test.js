import { test } from "node:test";
import assert from "node:assert/strict";
import { dropFalseZeros } from "./falseZeros.js";
import { extractFinancials, latestSharesOutstanding } from "./xbrl.js";

const YEARS = [2022, 2023, 2024, 2025];
const yr = (y, val, o = {}) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, form: "10-K", filed: `${y + 1}-02-15`, accn: `a-${y}`, ...o });
const at = (y, val, o = {}) => ({ end: `${y}-12-31`, val, form: "10-K", filed: `${y + 1}-02-15`, accn: `a-${y}`, ...o });
const facts = ({ WeightedAverageNumberOfSharesOutstandingBasic: sh, ...tags }, perShare = {}) => ({ facts: { "us-gaap": {
  WeightedAverageNumberOfSharesOutstandingBasic: { units: { shares: sh || [] } },
  ...Object.fromEntries(Object.entries(tags).map(([t, USD]) => [t, { units: { USD } }])),
  ...Object.fromEntries(Object.entries(perShare).map(([t, l]) => [t, { units: { "USD/shares": l } }])),
} } });
const base = { Revenues: YEARS.map((y) => yr(y, 1000)), NetIncomeLoss: YEARS.map((y) => yr(y, 100)), Assets: YEARS.map((y) => at(y, 5000)), WeightedAverageNumberOfSharesOutstandingBasic: [] };
// The stored 2025 value.
const stored = (tags, key, perShare) => extractFinancials(facts({ ...base, ...tags }, perShare), { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "FY" && p.end === "2025-12-31").values[key]?.value ?? null;

test("cash: a zero gives way to the cash line, never to the total with restricted cash", () => {
  assert.equal(stored({ CashAndCashEquivalentsAtCarryingValue: [at(2025, 0)], Cash: [at(2025, 33)] }, "cash"), 33);
  assert.equal(stored({ CashAndCashEquivalentsAtCarryingValue: [at(2025, 0)], CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents: [at(2025, 30)] }, "cash"), 0);
});

test("dividends paid: the common line's zero gives way only when a common dividend per share was paid; preferred dividends leave it at zero", () => {
  const paid = { PaymentsOfDividendsCommonStock: [yr(2025, 0)], PaymentsOfDividends: [yr(2025, 57)], WeightedAverageNumberOfSharesOutstandingBasic: [yr(2025, 119)] };
  assert.equal(stored(paid, "dividends_paid", { CommonStockDividendsPerShareDeclared: [yr(2025, 0.48)] }), 57);
  assert.equal(stored(paid, "dividends_paid"), 0);
  assert.equal(stored(paid, "dividends_paid", { CommonStockDividendsPerShareCashPaid: [yr(2025, 0.02)] }), 0, "paid to a parent (Dow 2018)");
});

test("dividends per share: declared zero beside a paid figure, when common dividends were paid", () => {
  const per = { CommonStockDividendsPerShareDeclared: [yr(2025, 0)], CommonStockDividendsPerShareCashPaid: [yr(2025, 3.48)] };
  assert.equal(stored({ PaymentsOfDividends: [yr(2025, 3000)] }, "dividends_per_share", per), 3.48);
  assert.equal(stored({ PaymentsOfDividendsCommonStock: [yr(2025, 0)], PaymentsOfDividends: [yr(2025, 3000)] }, "dividends_per_share", per), 0);
});

test("equity: a zero gives way when the company had profit of its own; before an offering it stays", () => {
  const eq = { StockholdersEquity: [at(2025, 0)], StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: [at(2025, 797)] };
  assert.equal(stored(eq, "total_equity"), 797);
  assert.equal(stored({ ...eq, Assets: [at(2025, 1)] }, "total_equity"), 0, "more than total assets");
  assert.equal(stored({ ...eq, NetIncomeLoss: [yr(2025, 0)], ProfitLoss: [yr(2025, 90)] }, "total_equity"), 0);
});

test("net income: none of a predecessor's profit was the company's own, so zero stays", () => {
  assert.equal(stored({ NetIncomeLoss: [yr(2025, 0)], ProfitLoss: [yr(2025, 209)] }, "net_income"), 0);
});

test("buybacks: a line used year after year replaces a zero; one purchase of partnership units doesn't", () => {
  const zero = { PaymentsForRepurchaseOfCommonStock: [yr(2025, 0)] };
  assert.equal(stored({ ...zero, PaymentsForRepurchaseOfEquity: YEARS.map((y) => yr(y, 500)) }, "share_repurchases"), 500);
  assert.equal(stored({ ...zero, PaymentsForRepurchaseOfEquity: [yr(2025, 810)] }, "share_repurchases"), 0);
  assert.equal(stored({ ...zero, PaymentsForRepurchaseOfEquity: [yr(2025, 34)], StockRepurchasedDuringPeriodValue: [yr(2025, 34)] }, "share_repurchases"), 34, "in the statement of equity too");
  const withheld = YEARS.map((y) => yr(y, 19));
  assert.equal(stored({ ...zero, PaymentsForRepurchaseOfEquity: withheld, PaymentsRelatedToTaxWithholdingForShareBasedCompensation: withheld }, "share_repurchases"), 0, "shares kept back for taxes");
});

test("shares issued: with no offering, option exercises are all of it; a real zero in both stays", () => {
  assert.equal(stored({ ProceedsFromIssuanceOfCommonStock: [yr(2025, 0)], ProceedsFromStockOptionsExercised: [yr(2025, 12)] }, "stock_issued"), 12);
  assert.equal(stored({ ProceedsFromIssuanceOfCommonStock: [yr(2025, 0)], ProceedsFromStockOptionsExercised: [yr(2025, 0)] }, "stock_issued"), 0);
});

test("capital spending: a single licence purchase leaves a true zero; a regular line replaces it", () => {
  const zero = { PaymentsToAcquirePropertyPlantAndEquipment: [yr(2025, 0)] };
  assert.equal(stored({ ...zero, PaymentsToAcquireProductiveAssets: [yr(2025, 5)] }, "capex"), 0);
  assert.equal(stored({ ...zero, PaymentsToAcquireProductiveAssets: YEARS.map((y) => yr(y, 48)) }, "capex"), 48);
  assert.equal(stored({ ...zero, PaymentsToAcquireOtherPropertyPlantAndEquipment: [yr(2025, 2)] }, "capex"), 2);
});

test("company facts without a false zero come back untouched; the ones dropped are listed", () => {
  const same = facts(base);
  assert.equal(dropFalseZeros(same), same);
  const d = dropFalseZeros(facts({ ...base, InterestExpense: [yr(2025, 0)], InterestExpenseDebt: [yr(2025, 7)] })).droppedZeros;
  assert.deepEqual(d, [{ tag: "InterestExpense", start: "2025-01-01", end: "2025-12-31", by: "InterestExpenseDebt", value: 7 }]);
});

test("debt: $0 of long-term debt beside debt due within a year in the same filing, with interest paid; repaid debt stays zero", () => {
  const debt = { LongTermDebt: [at(2025, 0)], LongTermDebtCurrent: [at(2025, 397)] };
  assert.equal(stored({ ...debt, InterestExpense: [yr(2025, 20)] }, "total_debt"), 397);
  assert.equal(stored({ ...debt, InterestExpense: [yr(2025, 1)] }, "total_debt"), 0, "interest under 1% of it");
  assert.equal(stored(debt, "total_debt"), 0, "no interest");
  const again = at(2025, 397, { accn: "later", filed: "2026-08-01", form: "10-Q" });
  assert.equal(stored({ ...debt, LongTermDebtCurrent: [at(2025, 397), again], InterestExpense: [yr(2025, 20)] }, "total_debt"), 397, "repeated in a later filing");
  const line = { LongTermDebt: [at(2025, 0)], LineOfCredit: [at(2025, 80)], InterestExpense: [yr(2025, 20)] };
  assert.equal(stored(line, "total_debt"), 80);
  assert.equal(stored({ ...line, Deposits: [at(2025, 1000)] }, "total_debt"), 0, "a bank's line of credit");
  assert.equal(stored({ LongTermDebt: [at(2025, 0)], LongTermDebtCurrent: [at(2025, 397, { accn: "other" })], InterestExpense: [yr(2025, 20)] }, "total_debt"), 0, "another filing");
});

test("shares outstanding: a zero on the latest cover page isn't a count", () => {
  const f = (end, val, accn, filed) => ({ end, val, accn, form: "10-Q", filed });
  const cf = { facts: { dei: { EntityCommonStockSharesOutstanding: { units: { shares: [f("2026-07-31", 5e6, "a", "2026-08-05"), f("2026-10-31", 0, "b", "2026-11-05")] } } } } };
  assert.equal(latestSharesOutstanding(cf).value, 5e6);
});

test("short-term investments: a real line beside cash replaces a zero; money market funds already inside cash don't", () => {
  const inv = (cash) => stored({ ShortTermInvestments: [at(2025, 0)], MarketableSecuritiesCurrent: [at(2025, 50)], CashAndCashEquivalentsAtCarryingValue: [at(2025, cash)], AssetsCurrent: [at(2025, 100)] }, "short_term_investments");
  assert.equal(inv(40), 50);
  assert.equal(inv(90), 0);
});

test("quarterly dividends per share: $0 declared in a quarter stays (Aflac declares two in another)", () => {
  const q = (val) => ({ start: "2022-01-01", end: "2022-03-31", val, form: "10-Q", filed: "2022-05-01", accn: "q" });
  const cf = facts({ ...base, PaymentsOfDividendsCommonStock: [q(300)] }, { CommonStockDividendsPerShareDeclared: [q(0)], CommonStockDividendsPerShareCashPaid: [q(0.58)] });
  assert.equal(dropFalseZeros(cf), cf);
});

test("12 months: this year's $0 of shares sold stays when last year's sale needs it", () => {
  const q = (start, end, val) => ({ start, end, val, form: "10-Q", filed: "2026-11-01", accn: "q" });
  const now = ["2026-01-01", "2026-09-30"], then = ["2025-01-01", "2025-09-30"];
  const cf = facts({
    ...base, NetIncomeLoss: [...base.NetIncomeLoss, q(...now, 80), q(...then, 70)], Revenues: [...base.Revenues, q(...now, 800), q(...then, 700)],
    ProceedsFromIssuanceOfCommonStock: [yr(2025, 500), q(...now, 0), q(...then, 0)], ProceedsFromStockOptionsExercised: [yr(2025, 9), q(...now, 5), q(...then, 4)],
  });
  const ttm = extractFinancials(cf, { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "TTM");
  assert.equal(ttm.values.stock_issued.value, 500);
});

test("fourth quarter: $0 for nine months stays when the year has an offering (the quarter is the year less nine months)", () => {
  const nine = (val) => ({ start: "2024-01-01", end: "2024-09-30", val, form: "10-Q", filed: "2024-11-01", accn: "q" });
  const cf = facts({ ...base, ProceedsFromIssuanceOfCommonStock: [nine(0), yr(2024, 164)], ProceedsFromStockOptionsExercised: [nine(3), yr(2024, 7)] });
  assert.equal(dropFalseZeros(cf), cf);
});

test("interest: this year's $0 gives way when the other name has the year and both parts of it", () => {
  const q = (start, end, val) => ({ start, end, val, form: "10-Q", filed: "2026-11-01", accn: "q" });
  const now = ["2026-01-01", "2026-09-30"], then = ["2025-01-01", "2025-09-30"];
  const zero = [yr(2025, 6), q(...now, 0), q(...then, 2)];
  const ttm = (other) => extractFinancials(facts({
    ...base, NetIncomeLoss: [...base.NetIncomeLoss, q(...now, 80), q(...then, 70)], Revenues: [...base.Revenues, q(...now, 800), q(...then, 700)],
    InterestExpense: zero, InterestExpenseNonoperating: other,
  }), { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "TTM").values.interest_expense?.value;
  assert.equal(ttm([yr(2025, 1356), q(...now, 334), q(...then, 269)]), 1421);
  assert.equal(ttm([q(...now, 334)]), 4, "without the year, the first name keeps its figures");
});

test("debt: the option set aside for a zero is read when the filing gives both (Stoneridge's credit facility)", () => {
  const lines = { LongTermDebt: [at(2025, 201.6)], LongTermDebtNoncurrent: [at(2025, 0)], LongTermDebtCurrent: [at(2025, 0)] };
  assert.equal(stored({ ...lines, InterestPaidNet: [yr(2025, 15)] }, "total_debt"), 201.6);
  assert.equal(stored({ ...lines, InterestPaidNet: [yr(2025, 1)] }, "total_debt"), 0, "repaid: the figure is what it had borrowed");
});

test("debt: the year's own annual report counts when a later filing moved the line and left a zero", () => {
  const later = { form: "10-K", filed: "2027-02-15", accn: "a-2026" };
  const moved = { LongTermDebtNoncurrent: [at(2025, 19), at(2025, 0, later)], LongTermDebtCurrent: [at(2025, 20), at(2025, 0, later)], InterestExpense: [yr(2025, 5)] };
  assert.equal(stored(moved, "total_debt"), 39);
  const wrongLater = { LongTermDebtNoncurrent: [at(2025, 0)], LongTermDebtCurrent: [at(2025, 0)], LongTermDebt: [at(2025, 50, { ...later, form: "10-Q" })], InterestExpense: [yr(2025, 5)] };
  assert.equal(stored(wrongLater, "total_debt"), 0, "its own report says zero");
});

test("debt: between year-ends the interest of the year to date counts", () => {
  const q = { end: "2026-09-30", form: "10-Q", filed: "2026-11-04", accn: "q3" };
  const run = (interest) => extractFinancials(facts({ ...base,
    LongTermDebt: [{ ...q, val: 100 }], LongTermDebtNoncurrent: [{ ...q, val: 0 }], LongTermDebtCurrent: [{ ...q, val: 0 }],
    InterestExpense: [{ ...q, start: "2026-01-01", val: interest }] }), { fiscalYearEnd: "1231" }).balanceSheet.total_debt.value;
  assert.equal(run(3), 100);
  assert.equal(run(0.5), 0);
});
