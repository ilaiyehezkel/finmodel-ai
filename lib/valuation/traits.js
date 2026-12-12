// Measurable company traits used to decide which valuation methods suit a
// company's numbers (see fit.js). Fixed formulas from reported data, no AI.
// Shared by the pipeline (stored on company_metrics.traits) and the app.
//
// Input rows use plain numbers:
//   fy:  [{ fiscal_year, revenue, net_income, operating_income, capex,
//           dividends_per_share, dividends_paid, share_repurchases,
//           stock_issued, total_equity }] oldest first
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

  const returns = cashReturns(fy);
  const roe = averageRoe(fy);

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
    ...returns,
    roeAvg5: roe.avg,
    roeYears: roe.years,
  };
}

const pos = (v) => (ok(v) && v > 0 ? v : 0);

// Cash returned to shareholders per fiscal year: dividends paid plus net
// buybacks (shares repurchased − shares issued). Buyback figures exist only
// for companies that report the line; when neither buybacks nor share
// issuance is reported, the buyback-based traits are null (unknown).
export function cashReturns(fy) {
  const rows = fy.slice(-10);
  const reported = rows.some((r) => ok(r.share_repurchases) || ok(r.stock_issued));
  const last3 = rows.slice(-3);
  const last5 = rows.slice(-5);
  const div3 = last3.reduce((s, r) => s + pos(r.dividends_paid), 0);
  const buy3 = last3.reduce((s, r) => s + pos(r.share_repurchases), 0);
  // Dividends as a share of total cash returned (dividends + gross buybacks), last 3 years.
  const dividendShareOfReturns3y = reported && last3.length === 3 && div3 + buy3 > 0 ? div3 / (div3 + buy3) : null;
  const total = (r) => pos(r.dividends_paid) + pos(r.share_repurchases) - pos(r.stock_issued);
  const totals5 = last5.map(total);
  const m5 = mean(totals5);
  const sd5 = std(totals5);
  const ni3 = last3.map((r) => r.net_income).filter(ok);
  const avgTotal3 = reported && last3.length === 3 ? mean(last3.map(total)) : null;
  const avgNi3 = ni3.length === 3 ? mean(ni3) : null;
  const weighting = avgTotal3 === null ? null : payoutWeighting(last3, { div3, buy3 });
  return {
    buybacksReported: reported,
    dividendShareOfReturns3y,
    buybacks3y: buy3,
    // Total payout (dividends + net buybacks), last 3 fiscal years, yearly average.
    totalPayoutAvg3: avgTotal3,
    // The yearly payout the total payout model starts from: the plain
    // average, or the recent-weighted one when buybacks changed a lot.
    totalPayoutBase3: weighting ? weighting.value : avgTotal3,
    totalPayoutWeighting: weighting,
    totalPayoutYearsPositive5: reported && last5.length === 5 ? totals5.filter((v) => v > 0).length : null,
    // How much total payout varies year to year (standard deviation ÷ mean), last 5 years.
    totalPayoutVariation5: reported && last5.length === 5 && m5 > 0 ? sd5 / m5 : null,
    // Total payout ÷ net income, 3-year averages.
    totalPayoutRatio3: avgTotal3 !== null && avgNi3 > 0 ? avgTotal3 / avgNi3 : null,
  };
}

// When buybacks changed a lot over the last three fiscal years, a plain
// average lags today's level, so the newest year counts most.
//   "A lot": the newest year's buybacks are at least double, or at most
//   half, the oldest year's, and buybacks were at least a quarter of the
//   cash returned over the three years (otherwise they barely move the total).
//   Weights, oldest to newest: 1/6, 2/6, 3/6.
export const RECENT_WEIGHTS = [1 / 6, 2 / 6, 3 / 6];
export const BUYBACK_SWING = 2;
export const MIN_BUYBACK_SHARE = 0.25;

export function payoutWeighting(last3, { div3, buy3 }) {
  if (last3.length !== 3 || !(div3 + buy3 > 0) || buy3 / (div3 + buy3) < MIN_BUYBACK_SHARE) return null;
  const first = pos(last3[0].share_repurchases);
  const last = pos(last3[2].share_repurchases);
  const swing = first > 0 ? last / first : last > 0 ? Infinity : 1;
  if (swing < BUYBACK_SWING && swing > 1 / BUYBACK_SWING) return null;
  const total = (r) => pos(r.dividends_paid) + pos(r.share_repurchases) - pos(r.stock_issued);
  return {
    value: last3.reduce((s, r, i) => s + RECENT_WEIGHTS[i] * total(r), 0),
    weights: RECENT_WEIGHTS,
    years: last3.map((r) => r.fiscal_year ?? null),
    buybacksFirst: first,
    buybacksLast: last,
    direction: last > first ? "up" : "down",
  };
}

// Return on equity: net income ÷ average of the opening and closing book
// value (closing only when the opening year is missing), averaged over the
// last 5 fiscal years with positive equity.
export function averageRoe(fy) {
  const rows = fy.slice(-6);
  const roes = [];
  for (let i = Math.max(0, rows.length - 5); i < rows.length; i++) {
    const r = rows[i];
    const prev = rows[i - 1];
    if (!ok(r.net_income) || !(r.total_equity > 0)) continue;
    const eq = prev && prev.total_equity > 0 ? (prev.total_equity + r.total_equity) / 2 : r.total_equity;
    roes.push({ fiscalYear: r.fiscal_year ?? null, roe: r.net_income / eq });
  }
  return { avg: roes.length ? mean(roes.map((x) => x.roe)) : null, years: roes.length, byYear: roes };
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
  DIVIDEND_SHARE_BEST: 0.6,     // DDM is Best fit only when dividends are ≥ 60% of cash returned (3 years)
  TOTAL_PAYOUT_STEADY: 0.35,    // total payout varies less than this (std ÷ mean, 5 years): steady
  TOTAL_PAYOUT_MAX: 1.5,        // paying out more than 1.5× profit (3 years) can't last
  JPB_MIN_ROE_YEARS: 3,         // justified P/B needs at least 3 years of ROE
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
    share_repurchases: v(p, "share_repurchases"), stock_issued: v(p, "stock_issued"), total_equity: v(p, "total_equity"),
  });
  const fy = periods.filter((p) => p.type === "FY").map((p) => ({ fiscal_year: p.fiscalYear, period_end: p.end, ...pick(p) }));
  const t = periods.find((p) => p.type === "TTM");
  return { fy, ttm: t ? pick(t) : {} };
}
