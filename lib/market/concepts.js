// Which XBRL tags hold each financial item, in order of preference.
//
// Companies use different tags for the same item (revenue especially), and
// many switched tags over the years (e.g. SalesRevenueNet → Revenue From
// Contract With Customer in 2018). For every period, the first tag in the
// list that has a value for that period is used, and the tag is recorded
// next to the value.
//
// kind:
//   flow      amounts over a period (income statement, cash flow): additive,
//             so quarters can be derived from year-to-date and annual values
//   perShare  amounts over a period that aren't additive (EPS): only reported
//             values are used for quarters
//   shares    weighted-average share counts: only reported values
//   instant   balance sheet amounts at a date
//
// A tag entry can also be { sum: [...], optional: [...] }: the sum of
// several reported lines for the same period. All `sum` tags must be
// reported; an `optional` line that isn't reported adds nothing. The
// recorded tag is the "+"-joined list of tags used.

export const METRICS = [
  {
    key: "revenue", kind: "flow", unit: "USD",
    tags: [
      "Revenues",
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "RevenueFromContractWithCustomerIncludingAssessedTax",
      "SalesRevenueNet",
      "SalesRevenueGoodsNet",
      "SalesRevenueServicesNet",
      "RevenuesNetOfInterestExpense",
      "RegulatedAndUnregulatedOperatingRevenue",
      "ElectricUtilityRevenue",
    ],
  },
  { key: "gross_profit", kind: "flow", unit: "USD", tags: ["GrossProfit"] },
  { key: "operating_income", kind: "flow", unit: "USD", tags: ["OperatingIncomeLoss"] },
  {
    key: "net_income", kind: "flow", unit: "USD",
    tags: ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"],
  },
  { key: "eps_diluted", kind: "perShare", unit: "USD/shares", tags: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"] },
  // Dividends declared per common share (cash paid per share when the
  // declared figure isn't reported). Q4 = full year − 9-month YTD, as for EPS.
  {
    key: "dividends_per_share", kind: "perShare", unit: "USD/shares",
    tags: ["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"],
  },
  // Total cash dividends paid (cash flow statement), common first.
  {
    key: "dividends_paid", kind: "flow", unit: "USD",
    tags: ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends", "PaymentsOfOrdinaryDividends"],
  },
  // Cash spent buying back the company's own common shares (cash flow
  // statement). PaymentsForRepurchaseOfEquity is the fallback some companies
  // use for the same line.
  {
    key: "share_repurchases", kind: "flow", unit: "USD",
    tags: ["PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity"],
  },
  // Cash received from issuing common shares (including employee stock
  // option exercises), subtracted from buybacks to get net buybacks.
  {
    key: "stock_issued", kind: "flow", unit: "USD",
    tags: ["ProceedsFromIssuanceOfCommonStock", "ProceedsFromStockOptionsExercised"],
  },
  {
    key: "d_and_a", kind: "flow", unit: "USD",
    tags: [
      "DepreciationDepletionAndAmortization",
      "DepreciationAndAmortization",
      "DepreciationAmortizationAndAccretionNet",
      "DepreciationAmortizationAndOther",
      // Some companies (e.g. Microsoft) report the two lines separately.
      { sum: ["Depreciation"], optional: ["AmortizationOfIntangibleAssets"] },
    ],
  },
  { key: "capex", kind: "flow", unit: "USD", tags: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"] },
  {
    key: "operating_cash_flow", kind: "flow", unit: "USD",
    tags: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  },
  {
    key: "cash", kind: "instant", unit: "USD",
    tags: [
      "CashAndCashEquivalentsAtCarryingValue",
      "Cash",
      "CashAndDueFromBanks",
      "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
    ],
  },
  // Liquid investments counted with cash in enterprise value and the DCF
  // equity bridge. Short-term: investments due within a year. Long-term
  // marketable securities: traded debt securities due after a year (Apple
  // holds most of its portfolio here). LongTermInvestments is deliberately
  // not used: it mixes in equity stakes in other companies that may not trade.
  // When only the combined "cash and short-term investments" figure is
  // reported, short-term investments = that total − cash (see
  // CASH_AND_SHORT_TERM_INVESTMENTS).
  {
    key: "short_term_investments", kind: "instant", unit: "USD",
    tags: ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent", "OtherShortTermInvestments"],
  },
  {
    key: "long_term_marketable_securities", kind: "instant", unit: "USD",
    tags: ["MarketableSecuritiesNoncurrent", "AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"],
  },
  // Total debt has no single tag; see DEBT_OPTIONS.
  { key: "total_debt", kind: "instant", unit: "USD", composite: true },
  {
    key: "total_equity", kind: "instant", unit: "USD",
    tags: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
  },
  { key: "total_assets", kind: "instant", unit: "USD", tags: ["Assets"] },
  { key: "shares_diluted", kind: "shares", unit: "shares", tags: ["WeightedAverageNumberOfDilutedSharesOutstanding"] },
  { key: "shares_basic", kind: "shares", unit: "shares", tags: ["WeightedAverageNumberOfSharesOutstandingBasic"] },
  { key: "shares_outstanding", kind: "instant", unit: "shares", tags: ["CommonStockSharesOutstanding"] },
  {
    key: "interest_expense", kind: "flow", unit: "USD",
    tags: ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt", "InterestAndDebtExpense"],
  },
  { key: "income_tax", kind: "flow", unit: "USD", tags: ["IncomeTaxExpenseBenefit"] },
];

export const METRIC_KEYS = METRICS.map((m) => m.key);

// Used only to derive gross profit (revenue − cost of revenue) when a
// company doesn't report gross profit itself. Not stored on its own.
export const COST_OF_REVENUE = {
  key: "cost_of_revenue", kind: "flow", unit: "USD",
  tags: ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfServices"],
};

// Used only to derive operating income (pretax income + interest expense)
// when a company doesn't report operating income itself. Not stored on its own.
// Used only to derive short-term investments (this total − cash) when a
// company reports the combined figure but not the investments line.
export const CASH_AND_SHORT_TERM_INVESTMENTS = {
  key: "cash_and_short_term_investments", kind: "instant", unit: "USD",
  tags: ["CashCashEquivalentsAndShortTermInvestments"],
};

export const PRETAX_INCOME = {
  key: "pretax_income", kind: "flow", unit: "USD",
  tags: [
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
  ],
};

// Total debt at a balance sheet date: the first option whose `required` tags
// all have a value at that date. `optional` groups add the first tag in the
// group that has a value (a line not reported on the balance sheet adds
// nothing). The recorded tag is the "+"-joined list of tags used.
//
// ShortTermBorrowings often includes commercial paper, so commercial paper is
// only used when short-term borrowings aren't reported. DebtCurrent already
// includes short-term borrowings, so nothing is added to it.
export const DEBT_OPTIONS = [
  { required: ["DebtLongtermAndShorttermCombinedAmount"], optional: [] },
  { required: ["LongTermDebt"], optional: [["ShortTermBorrowings", "CommercialPaper"]] },
  { required: ["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"], optional: [["ShortTermBorrowings", "CommercialPaper"]] },
  { required: ["LongTermDebtNoncurrent", "DebtCurrent"], optional: [] },
  { required: ["LongTermDebtNoncurrent"], optional: [["LongTermDebtCurrent"], ["ShortTermBorrowings", "CommercialPaper"]] },
  {
    required: ["LongTermDebtAndCapitalLeaseObligations"],
    optional: [["LongTermDebtAndCapitalLeaseObligationsCurrent"], ["ShortTermBorrowings", "CommercialPaper"]],
  },
  // Smaller companies often report notes payable instead.
  { required: ["LongTermNotesPayable"], optional: [["NotesPayableCurrent"], ["ShortTermBorrowings", "CommercialPaper"]] },
  { required: ["NotesPayable"], optional: [] },
  // CME Group and others tag their bonds as unsecured debt only.
  { required: ["UnsecuredLongTermDebt"], optional: [["UnsecuredDebtCurrent"], ["ShortTermBorrowings", "CommercialPaper"]] },
];

// Shares outstanding for market cap: the latest cover-page count, which is
// the most current figure a filing reports.
export const SHARES_OUTSTANDING_TAGS = ["dei:EntityCommonStockSharesOutstanding", "us-gaap:CommonStockSharesOutstanding"];

// Only values reported in periodic reports are used.
export const PERIODIC_FORMS = new Set(["10-K", "10-K/A", "10-Q", "10-Q/A", "10-KT", "10-KT/A", "10-QT", "10-QT/A"]);
