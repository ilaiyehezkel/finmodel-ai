import test from "node:test";
import assert from "node:assert/strict";
import { extractFinancials, latestSharesOutstanding, durationMonths } from "./xbrl.js";

// ── Fixture helpers ──
// fact(start, end, value, accession, form, filed); start = null for balance sheet items.
const fact = (start, end, val, accn, form = "10-K", filed = "2020-02-15") =>
  start ? { start, end, val, accn, form, filed } : { end, val, accn, form, filed };
const companyFacts = (usGaap, extra = {}) => ({
  facts: {
    "us-gaap": Object.fromEntries(Object.entries(usGaap).map(([tag, units]) => [tag, { units }])),
    ...extra,
  },
});
const usd = (...facts) => ({ USD: facts });

const period = (ex, type, end) => ex.periods.find((p) => p.type === type && p.end === end);

// ── Tag fallbacks ──

test("revenue: per period, the first tag in the fallback order is used, and recorded", () => {
  const cf = companyFacts({
    // 2017: only the pre-2018 tag
    SalesRevenueNet: usd(fact("2017-01-01", "2017-12-31", 100, "A-2017", "10-K", "2018-02-10")),
    // 2018 and 2019: the new revenue-from-contracts tag
    RevenueFromContractWithCustomerExcludingAssessedTax: usd(
      fact("2018-01-01", "2018-12-31", 120, "A-2018", "10-K", "2019-02-10"),
      fact("2019-01-01", "2019-12-31", 140, "A-2019", "10-K", "2020-02-10"),
    ),
    // 2019 also reports total "Revenues", which comes first in the order
    Revenues: usd(fact("2019-01-01", "2019-12-31", 150, "A-2019", "10-K", "2020-02-10")),
  });
  const ex = extractFinancials(cf, { fiscalYearEnd: "1231" });
  assert.deepEqual(
    ["2017-12-31", "2018-12-31", "2019-12-31"].map((e) => {
      const v = period(ex, "FY", e).values.revenue;
      return [v.value, v.tag, v.accn];
    }),
    [
      [100, "SalesRevenueNet", "A-2017"],
      [120, "RevenueFromContractWithCustomerExcludingAssessedTax", "A-2018"],
      [150, "Revenues", "A-2019"],
    ]
  );
});

test("D&A falls back to depreciation + amortization when reported as separate lines", () => {
  const cf = companyFacts({
    Revenues: usd(fact("2025-07-01", "2026-06-30", 1000, "K", "10-K", "2026-07-30")),
    Depreciation: usd(fact("2025-07-01", "2026-06-30", 40, "K", "10-K", "2026-07-30")),
    AmortizationOfIntangibleAssets: usd(fact("2025-07-01", "2026-06-30", 10, "K", "10-K", "2026-07-30")),
  });
  const v = period(extractFinancials(cf), "FY", "2026-06-30").values.d_and_a;
  assert.equal(v.value, 50);
  assert.equal(v.tag, "Depreciation+AmortizationOfIntangibleAssets");
});

test("total debt adds up the reported debt lines, using short-term borrowings over commercial paper", () => {
  const at = (v, accn = "K") => usd(fact(null, "2025-12-31", v, accn, "10-K", "2026-02-15"));
  const base = { Revenues: usd(fact("2025-01-01", "2025-12-31", 1000, "K", "10-K", "2026-02-15")) };
  const a = extractFinancials(companyFacts({
    ...base, LongTermDebtNoncurrent: at(100), LongTermDebtCurrent: at(20), CommercialPaper: at(5),
  }));
  const debtA = period(a, "FY", "2025-12-31").values.total_debt;
  assert.equal(debtA.value, 125);
  assert.equal(debtA.tag, "LongTermDebtNoncurrent+LongTermDebtCurrent+CommercialPaper");

  const b = extractFinancials(companyFacts({
    ...base, LongTermDebt: at(300), ShortTermBorrowings: at(50), CommercialPaper: at(30),
  }));
  const debtB = period(b, "FY", "2025-12-31").values.total_debt;
  assert.equal(debtB.value, 350, "commercial paper is part of short-term borrowings, not added twice");
  assert.equal(debtB.tag, "LongTermDebt+ShortTermBorrowings");
});

// ── Restatements ──

test("a restated period uses the most recently filed value", () => {
  const cf = companyFacts({
    NetIncomeLoss: usd(
      fact("2018-01-01", "2018-12-31", 50, "ORIGINAL", "10-K", "2019-02-10"),
      fact("2018-01-01", "2018-12-31", 45, "AMENDMENT", "10-K/A", "2019-06-01"),
      fact("2019-01-01", "2019-12-31", 60, "NEXT-YEAR", "10-K", "2020-02-10"),
    ),
    Revenues: usd(fact("2018-01-01", "2018-12-31", 500, "ORIGINAL", "10-K", "2019-02-10")),
  });
  const v = period(extractFinancials(cf), "FY", "2018-12-31").values.net_income;
  assert.equal(v.value, 45);
  assert.equal(v.accn, "AMENDMENT");
  assert.equal(v.form, "10-K/A");
  assert.equal(v.filed, "2019-06-01");
});

test("a comparative figure in a later filing replaces the original (it's the newer version)", () => {
  const cf = companyFacts({
    Revenues: usd(
      fact("2018-01-01", "2018-12-31", 500, "K2018", "10-K", "2019-02-10"),
      fact("2018-01-01", "2018-12-31", 510, "K2019", "10-K", "2020-02-10"), // restated in the next 10-K
      fact("2019-01-01", "2019-12-31", 600, "K2019", "10-K", "2020-02-10"),
    ),
  });
  const v = period(extractFinancials(cf), "FY", "2018-12-31").values.revenue;
  assert.deepEqual([v.value, v.accn], [510, "K2019"]);
});

// ── Quarters and Q4 ──

// Fiscal 2019 (calendar year). Revenue: Q1 30 reported, Q2 only as 6-month
// YTD 70, Q3 reported as 40 (9-month YTD 110), FY 150.
const quarterFixture = () => companyFacts({
  Revenues: usd(
    fact("2019-01-01", "2019-03-31", 30, "Q1", "10-Q", "2019-05-01"),
    fact("2019-01-01", "2019-06-30", 70, "Q2", "10-Q", "2019-08-01"),
    fact("2019-07-01", "2019-09-30", 40, "Q3", "10-Q", "2019-11-01"),
    fact("2019-01-01", "2019-09-30", 110, "Q3", "10-Q", "2019-11-01"),
    fact("2019-01-01", "2019-12-31", 150, "FY", "10-K", "2020-02-15"),
  ),
  // Cash flow statements are year-to-date only in 10-Qs.
  NetCashProvidedByUsedInOperatingActivities: usd(
    fact("2019-01-01", "2019-03-31", 10, "Q1", "10-Q", "2019-05-01"),
    fact("2019-01-01", "2019-06-30", 25, "Q2", "10-Q", "2019-08-01"),
    fact("2019-01-01", "2019-09-30", 45, "Q3", "10-Q", "2019-11-01"),
    fact("2019-01-01", "2019-12-31", 70, "FY", "10-K", "2020-02-15"),
  ),
  EarningsPerShareDiluted: {
    "USD/shares": [
      fact("2019-01-01", "2019-03-31", 0.3, "Q1", "10-Q", "2019-05-01"),
      fact("2019-01-01", "2019-12-31", 1.5, "FY", "10-K", "2020-02-15"),
    ],
  },
});

test("quarters: reported 3-month values are used; missing ones are derived from year-to-date figures", () => {
  const ex = extractFinancials(quarterFixture(), { fiscalYearEnd: "1231" });
  const q = (end) => period(ex, "Q", end).values;

  assert.deepEqual([q("2019-03-31").revenue.value, q("2019-03-31").revenue.derived], [30, null]);
  assert.deepEqual([q("2019-06-30").revenue.value, q("2019-06-30").revenue.derived], [40, "6M YTD − Q1"]);      // 70 − 30
  assert.deepEqual([q("2019-09-30").revenue.value, q("2019-09-30").revenue.derived], [40, null]);               // reported
  assert.deepEqual([q("2019-12-31").revenue.value, q("2019-12-31").revenue.derived], [40, "FY − (Q1 + Q2 + Q3)"]); // 150 − 30 − 40 − 40

  // Year-to-date-only cash flow: 10 | 25 − 10 | 45 − 25 | 70 − (10 + 15 + 20)
  assert.deepEqual(
    ["2019-03-31", "2019-06-30", "2019-09-30", "2019-12-31"].map((e) => q(e).operating_cash_flow.value),
    [10, 15, 20, 25]
  );
  // The derived Q4 points at the 10-K (the newest filing among its inputs).
  assert.equal(q("2019-12-31").revenue.accn, "FY");
  assert.equal(q("2019-12-31").revenue.form, "10-K");
});

test("quarters are labeled with fiscal year and quarter, including non-calendar fiscal years", () => {
  const ex = extractFinancials(quarterFixture(), { fiscalYearEnd: "1231" });
  assert.deepEqual(
    ex.periods.filter((p) => p.type === "Q").map((p) => [p.end, p.fiscalYear, p.fiscalQuarter]),
    [["2019-03-31", 2019, 1], ["2019-06-30", 2019, 2], ["2019-09-30", 2019, 3], ["2019-12-31", 2019, 4]]
  );

  // Apple-style year ending late September.
  const cf = companyFacts({
    Revenues: usd(
      fact("2025-09-28", "2025-12-27", 120, "Q1", "10-Q", "2026-01-30"),
      fact("2024-09-29", "2025-09-27", 400, "FY", "10-K", "2025-10-31"),
    ),
  });
  const q1 = extractFinancials(cf, { fiscalYearEnd: "0927" }).periods.find((p) => p.type === "Q");
  assert.deepEqual([q1.fiscalYear, q1.fiscalQuarter], [2026, 1]);
});

test("EPS isn't additive, so a missing quarter is left missing rather than derived", () => {
  const ex = extractFinancials(quarterFixture(), { fiscalYearEnd: "1231" });
  assert.equal(period(ex, "Q", "2019-03-31").values.eps_diluted.value, 0.3);
  assert.equal(period(ex, "Q", "2019-12-31").values.eps_diluted, null);
});

test("12-month figures reported in a 10-Q (trailing twelve months) are not fiscal years", () => {
  const cf = companyFacts({
    Revenues: usd(
      fact("2024-01-01", "2024-12-31", 600, "K", "10-K", "2025-02-01"),
      fact("2024-10-01", "2025-09-30", 640, "Q3", "10-Q", "2025-10-30"), // TTM in a 10-Q
    ),
  });
  const fys = extractFinancials(cf).periods.filter((p) => p.type === "FY").map((p) => p.end);
  assert.deepEqual(fys, ["2024-12-31"]);
});

// ── TTM ──

test("TTM = last fiscal year + current YTD − prior-year YTD", () => {
  const cf = quarterFixture();
  cf.facts["us-gaap"].Revenues.units.USD.push(fact("2020-01-01", "2020-03-31", 45, "Q1-2020", "10-Q", "2020-05-01"));
  cf.facts["us-gaap"].NetCashProvidedByUsedInOperatingActivities.units.USD.push(fact("2020-01-01", "2020-03-31", 12, "Q1-2020", "10-Q", "2020-05-01"));
  const ttm = extractFinancials(cf, { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "TTM");
  assert.equal(ttm.end, "2020-03-31");
  assert.equal(ttm.values.revenue.value, 165);              // 150 + 45 − 30
  assert.equal(ttm.values.revenue.derived, "FY + 3M YTD − prior-year 3M YTD");
  assert.equal(ttm.values.revenue.accn, "Q1-2020");
  assert.equal(ttm.values.operating_cash_flow.value, 72);   // 70 + 12 − 10
});

test("TTM is the last fiscal year when no quarter has been reported since", () => {
  const ttm = extractFinancials(quarterFixture(), { fiscalYearEnd: "1231" }).periods.find((p) => p.type === "TTM");
  assert.equal(ttm.end, "2019-12-31");
  assert.equal(ttm.values.revenue.value, 150);
  assert.equal(ttm.values.revenue.derived, null);
  assert.equal(ttm.values.eps_diluted.value, 1.5);
});

// ── Missing data ──

test("a company with missing items stores them as missing, never as zero or a guess", () => {
  const cf = companyFacts({
    Revenues: usd(fact("2025-01-01", "2025-12-31", 1000, "K", "10-K", "2026-02-15")),
    NetIncomeLoss: usd(fact("2025-01-01", "2025-12-31", 80, "K", "10-K", "2026-02-15")),
    // Reported in euros only: not used.
    OperatingIncomeLoss: { EUR: [fact("2025-01-01", "2025-12-31", 120, "K", "10-K", "2026-02-15")] },
    // Reported in a registration statement, not a 10-K/10-Q: not used.
    Assets: usd(fact(null, "2025-12-31", 5000, "S1", "S-1", "2026-03-01")),
  });
  const v = period(extractFinancials(cf), "FY", "2025-12-31").values;
  assert.equal(v.revenue.value, 1000);
  assert.equal(v.net_income.value, 80);
  for (const key of ["gross_profit", "operating_income", "total_debt", "total_assets", "cash", "eps_diluted", "capex"]) {
    assert.equal(v[key], null, `${key} should be missing`);
  }
});

test("gross profit is derived from revenue − cost of revenue when not reported, and marked as derived", () => {
  const cf = companyFacts({
    Revenues: usd(fact("2025-01-01", "2025-12-31", 1000, "K", "10-K", "2026-02-15")),
    CostOfRevenue: usd(fact("2025-01-01", "2025-12-31", 600, "K", "10-K", "2026-02-15")),
  });
  const gp = period(extractFinancials(cf), "FY", "2025-12-31").values.gross_profit;
  assert.deepEqual([gp.value, gp.tag, gp.derived], [400, "Revenues−CostOfRevenue", "revenue − cost of revenue"]);
});

test("an empty or missing companyfacts file yields no periods", () => {
  assert.deepEqual(extractFinancials({}).periods, []);
  assert.deepEqual(extractFinancials(null).periods, []);
});

// ── Shares outstanding ──

test("latest shares outstanding comes from the newest cover page, summing share classes", () => {
  const cf = {
    facts: {
      dei: {
        EntityCommonStockSharesOutstanding: {
          units: {
            shares: [
              { end: "2025-10-20", val: 1000, accn: "OLD", form: "10-K", filed: "2025-10-30" },
              { end: "2026-01-25", val: 600, accn: "NEW", form: "10-Q", filed: "2026-01-30" },  // class A
              { end: "2026-01-25", val: 300, accn: "NEW", form: "10-Q", filed: "2026-01-30" },  // class C
            ],
          },
        },
      },
    },
  };
  const s = latestSharesOutstanding(cf);
  assert.deepEqual([s.value, s.asOf, s.accn, s.classes], [900, "2026-01-25", "NEW", 2]);
});

test("duration buckets allow for 52/53-week years and 13/14-week quarters", () => {
  assert.equal(durationMonths(90), 3);
  assert.equal(durationMonths(97), 3);
  assert.equal(durationMonths(181), 6);
  assert.equal(durationMonths(272), 9);
  assert.equal(durationMonths(364), 12);
  assert.equal(durationMonths(371), 12);
  assert.equal(durationMonths(45), null);
});
