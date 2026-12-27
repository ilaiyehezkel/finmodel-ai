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

// switchTags: the 12 months may take the year from one tag and the
// year-to-date from another, when both give the same amount for last year's
// year-to-date (xbrl.js metricSeries).

export const METRICS = [
  {
    key: "revenue", kind: "flow", unit: "USD", switchTags: true, zeroYields: true,
    tags: [
      "Revenues",
      // Utilities' income-statement total; their "from contracts with
      // customers" figure leaves out regulated and derivative revenue (NEE
      // 2025: $27.4B total, $25.8B from contracts).
      "RegulatedAndUnregulatedOperatingRevenue",
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "RevenueFromContractWithCustomerIncludingAssessedTax",
      "SalesRevenueNet",
      "SalesRevenueGoodsNet",
      "SalesRevenueServicesNet",
      "RevenuesNetOfInterestExpense",
      "ElectricUtilityRevenue",
    ],
  },
  { key: "gross_profit", kind: "flow", unit: "USD", tags: ["GrossProfit"] },
  { key: "operating_income", kind: "flow", unit: "USD", tags: ["OperatingIncomeLoss"] },
  {
    key: "net_income", kind: "flow", unit: "USD", switchTags: true,
    tags: ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"],
  },
  { key: "eps_diluted", kind: "perShare", unit: "USD/shares", tags: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"] },
  // Dividends declared per common share (cash paid per share when the
  // declared figure isn't reported). Q4 = full year − 9-month YTD, as for EPS.
  {
    key: "dividends_per_share", kind: "perShare", unit: "USD/shares",
    tags: [
      "CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid",
      // A partnership's distributions per unit, set by withDistributions.
      "finmodel:DistributionsPerUnit",
    ],
  },
  // Total cash dividends paid (cash flow statement), common first.
  {
    key: "dividends_paid", kind: "flow", unit: "USD",
    tags: [
      "PaymentsOfDividendsCommonStock", "PaymentsOfDividends", "PaymentsOfOrdinaryDividends",
      // A partnership pays distributions, not dividends (Enterprise Products
      // $4.7B in 2025): set by distributions.js, for partnerships only.
      "finmodel:PartnershipDistributions",
    ],
    // The tags are the same cash-flow line, and some companies switch
    // between them: Costco tags the full year PaymentsOfDividendsCommonStock
    // and its quarters PaymentsOfDividends, so neither tag alone has the
    // year plus the year-to-date the trailing twelve months need.
    mergeTags: true,
    zeroYear: true,
    nonNegative: true,
  },
  // Cash spent buying back the company's own common shares (cash flow
  // statement). PaymentsForRepurchaseOfEquity is the fallback some companies
  // use for the same line.
  {
    key: "share_repurchases", kind: "flow", unit: "USD", switchTags: true, zeroYear: true,
    // finmodel:Buybacks: the lines pipeline/extension-tags.json names.
    tags: ["finmodel:Buybacks", "PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity"],
  },
  // Cash received from issuing common shares (including employee stock
  // option exercises), subtracted from buybacks to get net buybacks.
  {
    key: "stock_issued", kind: "flow", unit: "USD", switchTags: true,
    tags: ["ProceedsFromIssuanceOfCommonStock", "ProceedsFromStockOptionsExercised"],
  },
  {
    key: "d_and_a", kind: "flow", unit: "USD", switchTags: true,
    tags: [
      "DepreciationDepletionAndAmortization",
      "DepreciationAndAmortization",
      "DepreciationAmortizationAndAccretionNet",
      "DepreciationAmortizationAndOther",
      // Some companies (e.g. Microsoft) report the two lines separately.
      { sum: ["Depreciation"], optional: ["AmortizationOfIntangibleAssets"] },
    ],
  },
  // The "Other…" elements only when nothing else is reported: Eli Lilly tags
  // its capital spending PaymentsToAcquireOtherPropertyPlantAndEquipment
  // ($7.8B in 2025), Verizon PaymentsToAcquireOtherProductiveAssets ($17.0B).
  {
    key: "capex", kind: "flow", unit: "USD", switchTags: true,
    // Names companies use for the whole line, one instead of another.
    sameLine: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherPropertyPlantAndEquipment", "PaymentsToAcquireOtherProductiveAssets", "PaymentsToAcquireMachineryAndEquipment"],
    tags: [
      // Read from the lines of the cash flow statement for property companies
      // (lib/market/statedSpending.js), whose tags aren't a total: Camden's
      // $2.4M of equipment beside $859.6M of property. Also spending tagged
      // as capital improvements, where it's the total (capitalSpending.js):
      // Corning, Gartner, Snap-on.
      "finmodel:CapitalSpending",
      "PaymentsToAcquirePropertyPlantAndEquipment",
      "PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherPropertyPlantAndEquipment", "PaymentsToAcquireOtherProductiveAssets",
      // Real estate companies own buildings, not equipment: their capital
      // spending is building, buying and improving property. Prologis 2025:
      // $2,781M development + $1,801M acquisitions + $562M leasing costs and
      // tenant improvements. Realty Income 2025: $4,648M properties bought
      // + $132M improvements. Loans to others and stakes in other companies
      // are investments, not capital spending, and aren't counted.
      {
        sum: ["PaymentsToDevelopRealEstateAssets"],
        optional: ["PaymentsToAcquireRealEstate", "PaymentsToAcquireCommercialRealEstate", "PaymentsForCapitalImprovements", "PaymentsForLeasingCostsCommissionsAndTenantImprovements"],
      },
      { sum: ["PaymentsToAcquireCommercialRealEstate"], optional: ["PaymentsForCapitalImprovements", "PaymentsForLeasingCostsCommissionsAndTenantImprovements"] },
      { sum: ["PaymentsToAcquireRealEstate"], optional: ["PaymentsForCapitalImprovements", "PaymentsForLeasingCostsCommissionsAndTenantImprovements"] },
      // The whole line under a less usual name: Dow and Ralph Lauren
      // (machinery and equipment), Consolidated Edison (construction),
      // Diamondback and APA (wells), and banks and brokers that net what
      // they sell (Citizens, M&T).
      "PaymentsToAcquireMachineryAndEquipment",
      "PaymentsToExploreAndDevelopOilAndGasProperties",
      "PaymentsToAcquireOilAndGasPropertyAndEquipment",
      "PaymentsForConstructionInProcess",
      "PaymentsForProceedsFromProductiveAssets",
    ],
  },
  {
    key: "operating_cash_flow", kind: "flow", unit: "USD", switchTags: true,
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
  // Dividends declared but not yet paid at the balance sheet date. The cash
  // to pay them is still in "cash", but it already belongs to shareholders
  // (e.g. Costco's $30 special dividend: declared 2026-11-10, owed on the
  // 2026-11-22 balance sheet, paid in December), so the equity bridge
  // subtracts it.
  {
    key: "dividends_payable", kind: "instant", unit: "USD",
    tags: ["DividendsPayableCurrentAndNoncurrent", "DividendsPayableCurrent"],
  },
  { key: "shares_diluted", kind: "shares", unit: "shares", tags: ["WeightedAverageNumberOfDilutedSharesOutstanding"] },
  { key: "shares_basic", kind: "shares", unit: "shares", tags: ["WeightedAverageNumberOfSharesOutstandingBasic"] },
  { key: "shares_outstanding", kind: "instant", unit: "shares", tags: ["CommonStockSharesOutstanding"] },
  {
    key: "interest_expense", kind: "flow", unit: "USD", switchTags: true,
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

// Used only to take restricted cash out of cash when a company reports
// cash only together with it (Chevron 2025: $7,285M with restricted cash,
// $6,293M on the balance sheet as cash and cash equivalents).
export const RESTRICTED_CASH = {
  key: "restricted_cash", kind: "instant", unit: "USD",
  tags: [
    "RestrictedCashAndCashEquivalents",
    "RestrictedCash",
    { sum: ["RestrictedCashCurrent"], optional: ["RestrictedCashNoncurrent"] },
    { sum: ["RestrictedCashNoncurrent"] },
  ],
};

export const PRETAX_INCOME = {
  key: "pretax_income", kind: "flow", unit: "USD",
  tags: [
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
  ],
};

// Other income and expense, interest included (Eli Lilly's "Other-net"):
// operating income = pretax income − this, when interest expense isn't
// reported (Lilly's 2026 10-Qs).
export const NONOPERATING_INCOME = { key: "nonoperating_income", kind: "flow", unit: "USD", tags: ["NonoperatingIncomeExpense"] };

// The profit measures dividends are compared with for REITs and business
// development companies (lib/valuation/traits.js dividendsVsProfit3). Kept
// with the traits for each fiscal year, not stored on their own.
//
// Gains (losses) on selling property: funds from operations takes them out
// of net income. The first tag a company reports is used.
// Spending on capital improvements: the only capital spending line of some
// pipelines (Western Midstream, $728M in 2025). Used for the midstream
// dividend check only (lib/valuation/traits.js midstreamCash).
export const CAPITAL_IMPROVEMENTS = { key: "capital_improvements", kind: "flow", unit: "USD", tags: ["PaymentsForCapitalImprovements"] };

export const PROPERTY_SALE_GAINS = {
  key: "property_sale_gains", kind: "flow", unit: "USD",
  tags: [
    "GainsLossesOnSalesOfInvestmentRealEstate",
    "GainLossOnSaleOfProperties",
    "GainLossOnSaleOfProperty",
    "GainLossOnDispositionOfAssets1",
    "GainLossOnDispositionOfAssets",
    "GainsLossesOnSalesOfAssets",
    "GainLossOnSaleOfPropertyPlantEquipment",
    // Used by some REITs for the same line (First Industrial, Urban Edge,
    // Gladstone Land; CBL).
    "DisposalGroupNotDiscontinuedOperationGainLossOnDisposal",
    "GainLossOnDispositionOfRealEstateDiscontinuedOperations",
    "GainsLossesOnSalesOfOtherRealEstate",
    // The company's own tag for it (Prologis, Welltower, Ventas, Kimco,
    // Federal Realty), read from its latest 10-K and 10-Q by ffo.js.
    "finmodel:PropertySaleGains",
  ],
};

// One line that nets property gains and impairment write-downs together
// (Macerich, Simon). It's used in place of both.
export const GAINS_NET_OF_IMPAIRMENTS = {
  key: "gains_net_of_impairments", kind: "flow", unit: "USD",
  tags: ["GainLossOnSalesOfAssetsAndAssetImpairmentCharges", "finmodel:GainsNetOfImpairments"],
};

// One-time gains Nareit's FFO also leaves out, each on its own line beside
// property sales: taking control of a property or forming a joint venture
// (Americold's $721M in 2026), deconsolidating one, and the gain a landlord
// books when a long lease counts as a sale (Vornado's $803M in 2025).
export const CONTROL_GAINS = [
  { key: "control_gains", kind: "flow", unit: "USD", tags: ["finmodel:ControlGains"] },
  { key: "deconsolidation_gains", kind: "flow", unit: "USD", tags: ["DeconsolidationGainOrLossAmount"] },
  { key: "sales_type_lease_gains", kind: "flow", unit: "USD", tags: ["SalesTypeLeaseSellingProfitLoss"] },
];

// Impairment write-downs of real estate: Nareit's FFO adds them back, like
// depreciation. The first tag a company reports: the real-estate line,
// then long-lived asset impairments (held for use, plus held for sale),
// then the Schedule III write-downs, and last the general asset impairment
// line, with any goodwill impairment for the same period taken out
// (GOODWILL_IMPAIRMENT; Nareit doesn't add goodwill back).
export const REAL_ESTATE_IMPAIRMENTS = {
  key: "real_estate_impairments", kind: "flow", unit: "USD",
  tags: [
    "ImpairmentOfRealEstate",
    { sum: ["ImpairmentOfLongLivedAssetsHeldForUse"], optional: ["ImpairmentOfLongLivedAssetsToBeDisposedOf"] },
    "ImpairmentOfLongLivedAssetsToBeDisposedOf",
    "SECScheduleIIIRealEstateWritedownOrReserveAmount",
    "AssetImpairmentCharges",
  ],
};
export const GOODWILL_IMPAIRMENT = { key: "goodwill_impairment", kind: "flow", unit: "USD", tags: ["GoodwillImpairmentLoss"] };

// A REIT's depreciation and amortization when the usual D&A figure isn't
// reported: hotel REITs tag it as an operating cost line (Pebblebrook 2025:
// CostOfGoodsAndServicesSoldDepreciationAndAmortization, $227.7M;
// DiamondRock $113.1M). Used only for funds from operations.
export const REIT_DEPRECIATION = {
  key: "reit_depreciation", kind: "flow", unit: "USD",
  tags: ["CostOfGoodsAndServicesSoldDepreciationAndAmortization", "OtherDepreciationAndAmortization"],
};

// A business development company's net investment income: interest and
// dividends earned less expenses, before gains and losses on investments.
// It's what BDCs pay their dividends from.
export const NET_INVESTMENT_INCOME = {
  key: "net_investment_income", kind: "flow", unit: "USD",
  tags: ["NetInvestmentIncome", "InvestmentIncomeOperatingAfterExpenseAndTax"],
};

// Loans a company makes or buys to pass on (held for sale), and their proceeds,
// in its operating cash flow: a mortgage originator's (Rithm: $63B in
// 2025). That cash flow then says nothing about what it can pay out, so a
// REIT with these flows isn't checked against it (lib/valuation/traits.js).
export const LOANS_FOR_SALE_TAGS = [
  "PaymentsForOriginationOfMortgageLoansHeldForSale", "PaymentsForOriginationAndPurchasesOfLoansHeldForSale",
  "PaymentsForOriginationOfLoansHeldForSale", "PaymentsToAcquireLoansHeldForSale",
  "ProceedsFromSaleOfMortgageLoansHeldForSale", "ProceedsFromSaleAndCollectionOfMortgageLoansHeldForSale",
  "ProceedsFromSaleAndCollectionOfLoansHeldforsale", "ProceedsFromSaleOfLoansHeldforsale",
];

// Funds from operations as the company itself reports it. There's no
// standard tag: lib/market/ffo.js reads it from the 10-K's own extension
// tags and adds it to the company facts under this name.
export const FFO_REPORTED_TAG = "finmodel:FundsFromOperationsReported";
export const FFO_REPORTED = { key: "ffo_reported", kind: "flow", unit: "USD", tags: [FFO_REPORTED_TAG] };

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
  // DebtCurrent is all current debt (short-term borrowings and current
  // maturities), so this pair can't count a line twice. Johnson & Johnson
  // 2025: $39.4B + $8.5B; long-term debt (with its current part) plus
  // short-term borrowings (also with it) counted $2.0B twice.
  { required: ["LongTermDebtNoncurrent", "DebtCurrent"], optional: [] },
  // Both balance-sheet lines of debt and finance leases (Home Depot, Honeywell).
  {
    required: ["LongTermDebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligationsCurrent"],
    optional: [["ShortTermBorrowings", "CommercialPaper"]],
  },
  { required: ["LongTermDebt"], optional: [["ShortTermBorrowings", "CommercialPaper"]] },
  { required: ["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"], optional: [["ShortTermBorrowings", "CommercialPaper"]] },
  // Caterpillar tags its current maturities only by segment; the debt
  // footnote's "due in the next twelve months" is the same amount. Other
  // short-term borrowings count only next to commercial paper, never inside
  // a short-term borrowings total (NextEra: $2.0B paper + $0.6B other).
  {
    required: ["LongTermDebtNoncurrent"],
    optional: [
      // Exelon's current line includes leases ($1,078M).
      ["LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "LongTermDebtMaturitiesRepaymentsOfPrincipalInNextTwelveMonths"],
      ["ShortTermBorrowings", "CommercialPaper"],
      { tags: ["OtherShortTermBorrowings"], unless: ["ShortTermBorrowings"] },
    ],
  },
  {
    // The current part: the lease-inclusive line, else current maturities
    // (Verizon 2026-09-30: $142.3B + $23.9B), else all short-term debt in one
    // line (ExxonMobil's "notes and loans payable": $29.7B + $4.5B) when
    // nothing more specific is reported.
    required: ["LongTermDebtAndCapitalLeaseObligations"],
    optional: [
      ["LongTermDebtAndCapitalLeaseObligationsCurrent", "LongTermDebtCurrent"],
      { tags: ["DebtCurrent"], unless: ["LongTermDebtAndCapitalLeaseObligationsCurrent", "LongTermDebtCurrent", "ShortTermBorrowings", "CommercialPaper"] },
      ["ShortTermBorrowings", "CommercialPaper"],
    ],
  },
  // Smaller companies often report notes payable instead.
  { required: ["LongTermNotesPayable"], optional: [["NotesPayableCurrent"], ["ShortTermBorrowings", "CommercialPaper"]] },
  // Oracle: long-term notes and loans plus notes payable due within a year
  // ($124.9B + $9.9B at 2026-11-30).
  { required: ["LongTermNotesAndLoans"], optional: [["NotesPayableCurrent", "LongTermDebtCurrent", "DebtCurrent"], ["ShortTermBorrowings", "CommercialPaper"]] },
  // REITs list notes, term loans, commercial paper and mortgages separately
  // (Realty Income 2025: $25.0B notes + $1.7B term loans + $0.5B paper).
  { required: ["NotesPayable"], optional: [["LoansPayable"], ["CommercialPaper"], ["SecuredDebt"], ["LineOfCredit"]] },
  // CME Group and others tag their bonds as unsecured debt only.
  { required: ["UnsecuredLongTermDebt"], optional: [["UnsecuredDebtCurrent"], ["ShortTermBorrowings", "CommercialPaper"]] },
];

// Shares outstanding for market cap: the latest cover-page count, which is
// the most current figure a filing reports.
export const SHARES_OUTSTANDING_TAGS = ["dei:EntityCommonStockSharesOutstanding", "us-gaap:CommonStockSharesOutstanding"];

// Only values reported in periodic reports are used.
export const PERIODIC_FORMS = new Set(["10-K", "10-K/A", "10-Q", "10-Q/A", "10-KT", "10-KT/A", "10-QT", "10-QT/A"]);
