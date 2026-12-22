import { test } from "node:test";
import assert from "node:assert/strict";
import { statedBalance, isDebtLine, totalDebt, applyStatedBalance } from "./statedDebt.js";

const DATE = "2026-09-30";
const row = ([tag, label, ...v]) => `<tr class="ro"><td class="pl"><a class="a" onclick="Show.showAR( this, 'defref_${tag}', window );">${label}</a></td>${v.map((x) => `<td class="nump">${x}</td>`).join("")}</tr>`;
const page = (rows, unit = "Millions") => `<table><tr><th class="tl"><strong>Balance Sheets - USD ($) $ in ${unit}</strong></th><th class="th"><div>Sep. 30, 2026</div></th><th class="th"><div>Dec. 31, 2025</div></th></tr>${rows.map(row).join("")}</table>`;
const CASH = ["us-gaap_CashAndCashEquivalentsAtCarryingValue", "Cash and cash equivalents", "$ 100", "90"];
const ASSETS = ["us-gaap_Assets", "Total assets", "1,000", "900"];
const END = ["us-gaap_LiabilitiesAndStockholdersEquity", "Total liabilities and equity", "$ 1,000", "$ 900"];
const read = (rows, extra = {}) => statedBalance(page([CASH, ...(extra.before || []), ASSETS, ...rows, END, ...(extra.after || [])]), { date: DATE, knownAssets: 1e9 });
const M = 1e6;

test("convertible notes due within a year and later both count (Akamai)", () => {
  const r = read([
    ["us-gaap_ConvertibleNotesPayableCurrent", "Convertible senior notes", "115", "0"],
    ["us-gaap_OperatingLeaseLiabilityCurrent", "Operating lease liabilities", "39", "33"],
    ["us-gaap_ConvertibleLongTermNotesPayable", "Convertible senior notes", "642", "410"],
  ]);
  assert.equal(r.debt.value, 757 * M);
  assert.equal(r.debt.lines.length, 2);
  assert.equal(r.cash.value, 100 * M);
});

test("securitized debt beside corporate debt under the company's own tag (Marriott Vacations)", () => {
  const r = read([
    ["us-gaap_SecuredDebt", "Securitized debt, net (including $245 and $217 from VIEs, respectively)", "242", "214"],
    ["vac_DebtAndFinanceLeaseObligationsNet", "Debt, net", "298", "353"],
  ], { before: [["us-gaap_NotesReceivableNet", "Vacation ownership notes receivable, net", "268", "257"]] });
  assert.equal(r.debt.value, 540 * M);
  assert.equal(r.customerLoans, 242 * M);
});

test("finance leases, term loan and a mortgage arm's facility (Dropbox, Toll Brothers)", () => {
  const r = read([
    ["us-gaap_FinanceLeaseLiabilityCurrent", "Finance lease obligation", "12", "14"],
    ["us-gaap_LinesOfCreditCurrent", "Term loan, net, current", "3", "1"],
    ["us-gaap_LoansPayable", "Loans payable", "96", "89"],
    ["us-gaap_WarehouseAgreementBorrowings", "Mortgage company loan facility", "15", "15"],
  ], { before: [["us-gaap_MortgageLoans", "Mortgage loans held for sale", "25", "20"]] });
  assert.equal(r.debt.value, 126 * M);
  assert.equal(r.leases, true);
  assert.equal(r.customerLoans, 15 * M);
});

test("subtotals aren't counted twice", () => {
  const r = read([
    ["aep_SecuritizedReceivables", "Securitized Debt for Receivables", "90", "90"],
    ["us-gaap_ShortTermBankLoansAndNotesPayable", "Other Short-term Debt", "97", "80"],
    ["us-gaap_ShortTermBorrowings", "Total Short-term Debt", "187", "170"],
    ["us-gaap_LongTermDebtNoncurrent", "Long-term Debt", "400", "400"],
  ]);
  assert.equal(r.debt.value, 587 * M);
});

test("a line close to the sum of the two above it isn't their subtotal (Dropbox)", () => {
  const r = read([
    ["us-gaap_FinanceLeaseLiabilityCurrent", "Finance lease obligation", "127.6", "144.3"],
    ["us-gaap_LinesOfCreditCurrent", "Term loan, net, current", "27.1", "15.0"],
    ["us-gaap_FinanceLeaseLiabilityNoncurrent", "Finance lease obligation, non-current", "152.9", "201.5"],
  ]);
  assert.equal(Math.round(r.debt.value / 1e5), 3076);
});

test("a debt line net of its discount isn't negative, and a note reference isn't a note (HCA, GE)", () => {
  const r = read([
    ["ge_ProgressCollections", "Progress collections (Note 8)", "82", "70"],
    ["us-gaap_LongTermDebtNoncurrent", "Long-term debt, less debt issuance costs and discounts of $4 and $4", "424", "400"],
  ]);
  assert.equal(r.debt.value, 424 * M);
  assert.equal(r.debt.lines.length, 1);
});

test("what isn't debt", () => {
  const no = (tag, label) => assert.equal(isDebtLine({ tag, label }), false, label);
  no("us-gaap_OperatingLeaseLiabilityNoncurrent", "Operating lease liabilities");
  no("us-gaap_LiabilitiesOtherThanLongtermDebtNoncurrent", "Other long-term liabilities");
  no("us-gaap_InterestPayableCurrent", "Accrued interest on notes");
  no("vrt_OperatingAndFinanceLeaseLiabilityNoncurrent", "Long-term lease liabilities");
  no("nem_LeaseAndOtherFinancingObligationsCurrent", "Lease and other financing obligations");
  no("bgne_LongTermDebtRoyaltyLiabilityCurrent", "Sale of future royalty liability, current portion");
  no("us-gaap_AccountsPayableCurrent", "Accounts and notes payable");
  assert.equal(isDebtLine({ tag: "us-gaap_ConvertibleNotesPayableCurrent", label: "Convertible promissory notes and accrued interest" }), true);
  no("ogs_EquityAndLongTermDebt", "Total equity and long-term debt");
  no("us-gaap_LoansPayable", "Loans payable of Consolidated Funds");
  no("us-gaap_NotesPayable", "Notes payable of CIP");
  no("ares_FundBorrowings", "Fund borrowings");
  no("us-gaap_CommonStockValue", "Common shares, without par value; unlimited shares authorized; convertible");
  no("us-gaap_LongTermDebtAndCapitalLeaseObligationsCurrent", "Current portion of lease liabilities");
  assert.equal(isDebtLine({ tag: "lkq_LongTermDebtandCapitalLeaseObligationsExcludingCurrentPortionNet", label: "Long-term obligations, excluding current portion" }), true);
  assert.equal(isDebtLine({ tag: "us-gaap_UnsecuredDebt", label: "Debt securities issued" }), true);
  no("us-gaap_ConvertiblePreferredStockValue", "Convertible preferred stock");
});

test("a page whose total assets differ is not used", () => {
  assert.equal(statedBalance(page([CASH, ASSETS, END]), { date: DATE, knownAssets: 2e9 }), null);
  assert.equal(statedBalance(page([CASH, ASSETS, END]), { date: "2026-03-31", knownAssets: 1e9 }), null);
});

test("no debt lines is zero debt; a line mixed with other things, or debt listed by business, is unread", () => {
  const none = read([["us-gaap_ShortTermBorrowings", "Short-term debt", "0", "0"]]);
  assert.deepEqual(totalDebt(none, null), { status: "none", value: 0, leases: 0, fromPage: true });
  const mixed = read([["x_Mix", "Accounts payable and notes payable", "50", "40"]]);
  assert.equal(totalDebt(mixed, null).status, "unread");
  const split = read([], { after: [["us-gaap_LongTermDebtNoncurrent", "Long-term debt", "300", "300"]] });
  assert.equal(totalDebt(split, null).status, "unread");
  assert.equal(totalDebt(null, null).status, "unread");
});

test("the page replaces a smaller figure from tags, never a larger one", () => {
  const r = read([["us-gaap_DebtCurrent", "Debt", "160", "0"], ["us-gaap_LongTermDebt", "Debt", "477", "620"]]);
  assert.equal(totalDebt(r, { value: 477 * M }).value, 637 * M); // Adobe
  assert.equal(totalDebt(r, { value: 700 * M, financeLeases: 20 * M }).value, 700 * M);
  assert.equal(totalDebt(r, { value: 497 * M, financeLeases: 20 * M }).value, 657 * M);
});

test("finance leases tagged only in the notes are added when there was no figure", () => {
  const r = read([["us-gaap_ConvertibleLongTermNotesPayable", "Convertible notes, net", "273", "272"]]);
  const cf = { facts: { "us-gaap": { FinanceLeaseLiability: { units: { USD: [{ end: DATE, val: 5 * M, filed: "2026-11-01" }] } } } } };
  const extracted = { balanceSheet: { date: DATE, total_debt: null, cash: null }, periods: [{ end: DATE, values: {} }] };
  const out = applyStatedBalance(extracted, { ...r, filing: { accession: "a", form: "10-Q", filed: "2026-11-01" } }, cf);
  assert.equal(extracted.balanceSheet.total_debt.value, 278 * M);
  assert.equal(extracted.balanceSheet.total_debt.financeLeases, 5 * M);
  assert.equal(extracted.periods[0].values.cash.value, 100 * M);
  assert.equal(out.debtStatus, "read");
});

test("a utility that lists equity first, and securitization bonds that aren't customer loans (Atmos, DTE)", () => {
  const r = read([
    ["us-gaap_StockholdersEquity", "Shareholders' equity", "500", "400"],
    ["us-gaap_LongTermDebtNoncurrent", "Long-term debt", "300", "300"],
    ["dte_SecuritizationBonds", "Securitization bonds", "52", "60"],
    ["us-gaap_Capitalization", "Total capitalization", "852", "760"],
    ["us-gaap_ShortTermBorrowings", "Short-term debt", "21", "0"],
  ]);
  assert.equal(r.debt.value, 373 * M);
  assert.equal(r.customerLoans, 0);
});

test("total liabilities with nonrecourse in the wording isn't a debt total (Dow)", () => {
  const r = read([
    ["us-gaap_NotesPayableCurrent", "Notes payable", "16", "0"],
    ["us-gaap_LongTermDebtCurrent", "Long-term debt due within one year", "74", "0"],
    ["us-gaap_LiabilitiesCurrent", "Total current liabilities (variable interest entities nonrecourse - 2026: $2)", "90", "0"],
  ]);
  assert.equal(r.debt.value, 90 * M);
});

test("debt listed by business counts when it is exactly what total liabilities is missing (Ford)", () => {
  const rows = [["us-gaap_AccountsPayableCurrent", "Payables", "100", "90"], ["us-gaap_LiabilitiesCurrent", "Total current liabilities", "150", "0"], ["us-gaap_OtherLiabilitiesNoncurrent", "Other liabilities (Note 10)", "200", "0"], ["us-gaap_Liabilities", "Total liabilities", "750", "0"]];
  const after = [["us-gaap_StatementBusinessSegmentsAxis", "Company excluding Ford Credit", "", ""], ["us-gaap_DebtCurrent", "Debt payable within one year", "50", "0"], ["us-gaap_LongTermDebt", "Long-term debt", "100", "0"], ["us-gaap_StatementBusinessSegmentsAxis", "Ford Credit", "", ""], ["us-gaap_LongTermDebt", "Long-term debt", "300", "0"]];
  assert.equal(totalDebt(read(rows, { after }), null).value, 450 * M);
  assert.equal(totalDebt(read(rows, { after: after.slice(0, 3) }), null).status, "unread");
});

test("a page headed with the wrong unit is scaled by its total assets (Logitech)", () => {
  const h = page([CASH, ASSETS, ["us-gaap_NotesPayable", "Notes payable", "50", "0"], END], "Millions");
  assert.equal(statedBalance(h, { date: DATE, knownAssets: 1e6 }).debt.value, 50000);
});

test("cash listed only by business counts when it equals closing cash (PACCAR)", () => {
  const html = page([ASSETS, END, ["us-gaap_CashAndCashEquivalentsAtCarryingValue", "Cash and cash equivalents", "60", "0"], ["us-gaap_CashAndCashEquivalentsAtCarryingValue", "Cash and cash equivalents", "2", "0"]]);
  const stated = { ...statedBalance(html, { date: DATE, knownAssets: 1e9 }), filing: {} };
  const cf = (v) => ({ facts: { "us-gaap": { CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents: { units: { USD: [{ end: DATE, val: v, filed: "2026-11-01" }] } } } } });
  const run = (v) => { const e = { balanceSheet: { date: DATE }, periods: [] }; applyStatedBalance(e, stated, cf(v)); return e.balanceSheet.cash?.value ?? null; };
  assert.equal(run(62 * M), 62 * M);
  assert.equal(run(80 * M), null);
});
