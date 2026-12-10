// Measurable company traits used to decide which valuation methods suit a
// company's numbers (see fit.js). Fixed formulas from reported data, no AI.
// Shared by the pipeline (stored on company_metrics.traits) and the app.
//
// Input rows use plain numbers:
//   fy:  [{ fiscal_year, revenue, net_income, operating_income, capex,
//           dividends_per_share, dividends_paid }] oldest first
//   ttm: { revenue, net_income, operating_income, capex, dividends_per_share, dividends_paid }

const ok = (v) => typeof v === "number" && Number.isFinite(v);

const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
function std(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}
function cagr(series, years) {
  if (series.length < years + 1) return null;
  const last = series[series.length - 1];
  const first = series[series.length - 1 - years];
  return first > 0 && last > 0 ? Math.pow(last / first, 1 / years) - 1 : null;
}

export const REVENUE_DECLINE = -0.1; // a year counts as a decline below −10%
export const DIVIDEND_CUT = -0.1;    // a dividend per share drop of more than 10%

// Dividends per share, adjusted for stock splits. Older fiscal years keep
// the per-share figure as first reported, so a 4-for-1 split looks like a
// 75% dividend cut. A drop of more than 40% in dividends per share while
// total dividends paid fell by less than 20% is treated as a split: earlier
// years are divided by the implied split ratio (rounded to a whole number).
export function splitAdjustedDividends(rows) {
  const dps = rows.map((r) => (ok(r.dividends_per_share) && r.dividends_per_share > 0 ? r.dividends_per_share : null));
  const splits = [];
  for (let i = dps.length - 1; i >= 1; i--) {
    const a = dps[i - 1], b = dps[i];
    const pa = rows[i - 1].dividends_paid, pb = rows[i].dividends_paid;
    if (!a || !b || !(pa > 0) || !(pb > 0)) continue;
    const r = b / a, p = pb / pa;
    if (r < 0.6 && p > 0.8) {
      const factor = Math.round(p / r);
      if (factor >= 2) {
        for (let j = 0; j < i; j++) if (dps[j] !== null) dps[j] /= factor;
        splits.push({ fiscalYear: rows[i].fiscal_year ?? null, factor });
      }
    }
  }
  return { dps, splits };
}

// Operating income, else net income.
const profitOf = (r) => (ok(r?.operating_income) ? r.operating_income : ok(r?.net_income) ? r.net_income : null);

export function companyTraits({ fy = [], ttm = {}, isFinancial = false }) {
  const years = fy.filter((r) => ok(r.revenue) && r.revenue > 0).slice(-10);
  const last5 = years.slice(-5);
  const margin = (r, k) => (ok(r[k]) ? r[k] / r.revenue : null);
  const opMargins = years.map((r) => margin(r, "operating_income")).filter(ok);
  const netMargins = years.map((r) => margin(r, "net_income")).filter(ok);
  const growth = [];
  for (let i = 1; i < years.length; i++) growth.push(years[i].revenue / years[i - 1].revenue - 1);
  const capexShares = years.slice(-3).map((r) => margin(r, "capex")).filter(ok);

  const paid = (r) => (ok(r.dividends_per_share) && r.dividends_per_share > 0) || (ok(r.dividends_paid) && r.dividends_paid > 0);
  const allFy = fy.slice(-10);
  const { dps, splits } = splitAdjustedDividends(fy.slice(-11));
  const recent = dps.slice(-10);
  let cuts = 0;
  for (let i = 1; i < recent.length; i++) if (recent[i - 1] && recent[i] !== null && recent[i] / recent[i - 1] - 1 < DIVIDEND_CUT) cuts++;
  const dpsGrowth = (n) => {
    const tail = dps.slice(-(n + 1));
    return tail.length === n + 1 && tail.every((v) => v !== null) ? cagr(tail, n) : null;
  };

  const ni = ttm.net_income;
  const divTtm = ok(ttm.dividends_paid) && ttm.dividends_paid > 0 ? ttm.dividends_paid : null;
  // Payout ratio = dividends paid ÷ net income (last 12 months). With a loss,
  // there's no ratio, but dividends exceed profit.
  const payoutRatio = divTtm && ok(ni) && ni > 0 ? divTtm / ni : null;
  const dividendsExceedProfit = !!divTtm && ok(ni) && (ni <= 0 || divTtm >= ni);

  return {
    isFinancial: !!isFinancial,
    historyYears: years.length,
    // Profitability uses operating income, so non-operating gains and losses
    // (investment write-downs such as AMZN's 2022 Rivian loss) don't count as
    // loss years. Net income stands in where no operating income line is
    // reported (most banks and insurers).
    profitableTtm: profitOf(ttm) === null ? null : profitOf(ttm) > 0,
    profitableYears5: last5.filter((r) => profitOf(r) > 0).length,
    netProfitableTtm: ok(ni) ? ni > 0 : null,
    years5: last5.length,
    operatingMarginTtm: ok(ttm.operating_income) && ttm.revenue > 0 ? ttm.operating_income / ttm.revenue : null,
    netMarginTtm: ok(ni) && ttm.revenue > 0 ? ni / ttm.revenue : null,
    ebitdaTtm: ok(ttm.operating_income) ? ttm.operating_income + (ok(ttm.d_and_a) ? ttm.d_and_a : 0) : null,
    netMarginAvg10: netMargins.length ? mean(netMargins) : null,
    netMarginYears: netMargins.length,
    opMarginStd10: opMargins.length >= 5 ? std(opMargins) : null,
    revenueDeclineYears10: growth.filter((g) => g < REVENUE_DECLINE).length,
    worstRevenueChange10: growth.length ? Math.min(...growth) : null,
    capexIntensity: capexShares.length ? mean(capexShares) : (ok(ttm.capex) && ttm.revenue > 0 ? ttm.capex / ttm.revenue : null),
    revenueGrowth3y: cagr(years.map((r) => r.revenue), 3),
    revenueGrowth5y: cagr(years.map((r) => r.revenue), 5),
    dividendYearsPaid3: fy.slice(-3).filter(paid).length,
    dividendYearsPaid10: allFy.filter(paid).length,
    dividendCuts10: cuts,
    dividendGrowth5y: dpsGrowth(5),
    dividendGrowth10y: dpsGrowth(10),
    stockSplits: splits,
    payoutRatio,
    dividendsExceedProfit,
    dividendsTtm: divTtm,
  };
}

// ── Flags derived from the traits (thresholds documented in docs/valuation.md) ──

export const T = {
  SHORT_HISTORY_YEARS: 5,       // fewer fiscal years than this: short history
  CYCLE_MARGIN_STD: 0.04,       // operating margin standard deviation over 10 years
  CYCLE_DEEP_DECLINE: -0.15,    // ...together with a revenue drop at least this deep
  CYCLE_DECLINE_YEARS: 3,       // or this many years with revenue down more than 10%
  CAPITAL_HEAVY: 0.15,          // capital spending ≥ 15% of revenue (3-year average)
  HIGH_GROWTH: 0.2,             // 3-year revenue growth ≥ 20% a year
  EARLY_MARGIN: 0.05,           // early growth: fast growth with operating margin under 5%
  UNSTEADY_MARGIN_STD: 0.06,    // margin swings this large without a cycle: unsteady margins
  MIN_PAYOUT: 0.25,             // DDM doesn't fit below a 25% payout (buybacks carry most of the value)
  LOW_PAYOUT: 0.3,              // DDM is caution below a 30% payout
  MAX_PAYOUT: 1,                // DDM needs a payout ratio under 100%
};

export function flags(t) {
  const shortHistory = t.historyYears < T.SHORT_HISTORY_YEARS;
  // Cyclical only applies to businesses that are profitable on average.
  const cyclical = !shortHistory && t.netMarginAvg10 !== null && t.netMarginAvg10 > 0 && (
    (t.opMarginStd10 !== null && t.opMarginStd10 >= T.CYCLE_MARGIN_STD && t.worstRevenueChange10 !== null && t.worstRevenueChange10 <= T.CYCLE_DEEP_DECLINE)
    || t.revenueDeclineYears10 >= T.CYCLE_DECLINE_YEARS);
  const unprofitable = t.profitableTtm === false;
  const highGrowth = t.revenueGrowth3y !== null && t.revenueGrowth3y >= T.HIGH_GROWTH;
  // Banks and insurers report no operating income line, so net margin stands in.
  const margin = t.operatingMarginTtm ?? t.netMarginTtm ?? null;
  const earlyGrowth = unprofitable || (highGrowth && margin !== null && margin < T.EARLY_MARGIN);
  const unsteadyMargins = !cyclical && t.opMarginStd10 !== null && t.opMarginStd10 >= T.UNSTEADY_MARGIN_STD;
  const consistentProfit = t.profitableTtm === true && t.years5 >= 5 && t.profitableYears5 === 5;
  const dividendPayer = t.dividendYearsPaid3 === 3 && !t.dividendsExceedProfit && t.payoutRatio !== null && t.payoutRatio < T.MAX_PAYOUT;
  const capitalHeavy = t.capexIntensity !== null && t.capexIntensity >= T.CAPITAL_HEAVY;
  const matureDividend = dividendPayer && consistentProfit && !cyclical && !highGrowth && t.dividendYearsPaid10 >= 8 && t.payoutRatio >= T.LOW_PAYOUT;
  return { shortHistory, cyclical, unsteadyMargins, unprofitable, highGrowth, earlyGrowth, consistentProfit, dividendPayer, capitalHeavy, matureDividend };
}

// The same rows from the pipeline's extracted periods ({ values: { key: { value } } }).
export function rowsFromPeriods(periods) {
  const v = (p, k) => p.values?.[k]?.value ?? null;
  const pick = (p) => ({
    revenue: v(p, "revenue"), net_income: v(p, "net_income"), operating_income: v(p, "operating_income"),
    capex: v(p, "capex"), d_and_a: v(p, "d_and_a"), dividends_per_share: v(p, "dividends_per_share"), dividends_paid: v(p, "dividends_paid"),
  });
  const fy = periods.filter((p) => p.type === "FY").map((p) => ({ fiscal_year: p.fiscalYear, period_end: p.end, ...pick(p) }));
  const t = periods.find((p) => p.type === "TTM");
  return { fy, ttm: t ? pick(t) : {} };
}
