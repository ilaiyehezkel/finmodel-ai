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

// A special dividend: a fiscal year's dividend per share more than twice
// each neighbouring year's (the year before, and the year after when there
// is one). Costco puts its specials in the 10-K's full-year figure — $19.36
// in fiscal 2024 with the $15 special, against $3.84 and $4.92 — while its
// quarterly figures leave them out.
export const SPECIAL_DIVIDEND_MULTIPLE = 2;
// The latest year has no year after it to fall back to, so it needs more
// than three times each of the two years before (a first, partial year of
// dividends followed by a full one isn't a special dividend, and neither
// is ILPT tripling its dividend in 2025).
export const SPECIAL_LATEST_MULTIPLE = 3;
const isSpecial = (v, before, after, beforeThat) =>
  v > 0 && before > 0 && (after > 0
    ? v > SPECIAL_DIVIDEND_MULTIPLE * before && v > SPECIAL_DIVIDEND_MULTIPLE * after
    : after === undefined && beforeThat > 0 && v > SPECIAL_LATEST_MULTIPLE * before && v > SPECIAL_LATEST_MULTIPLE * beforeThat);

// Regular dividends per share: each special year replaced by an estimate
// of its regular dividend: between its neighbours (geometric mean), or for
// the latest year the year before grown at the rate before that. Nulls
// stay null. { dps, special: indexes of special years }.
export function regularDividends(dps) {
  const out = dps.slice();
  const special = [];
  for (let i = 1; i < dps.length; i++) {
    if (!isSpecial(dps[i], dps[i - 1], dps[i + 1], dps[i - 2])) continue;
    special.push(i);
    const prev = out[i - 1], next = dps[i + 1], before = out[i - 2];
    out[i] = next > 0 ? Math.sqrt(prev * next) : before > 0 ? prev * Math.min(prev / before, 1.5) : prev;
  }
  return { dps: out, special };
}

// Dividends paid over the last 12 months when only the per-share amount is
// reported (Costco, BlackRock, Public Storage): dividends per share × shares
// (basic, else diluted, else outstanding; the latest fiscal year's when the
// twelve months have none). Null without both.
export function dividendsFromPerShare(ttm, lastFy) {
  if (!(ok(ttm?.dividends_per_share) && ttm.dividends_per_share > 0)) return null;
  const shares = [ttm.shares_basic, ttm.shares_diluted, ttm.shares_outstanding, lastFy?.shares_basic, lastFy?.shares_diluted].find((v) => ok(v) && v > 0);
  return shares ? ttm.dividends_per_share * shares : null;
}

// Operating income, else net income.
const profitOf = (r) => (ok(r?.operating_income) ? r.operating_income : ok(r?.net_income) ? r.net_income : null);

// A fiscal-year row with no revenue, operating income or net income is a
// year without figures (for example the years before a spin-off that the
// recast doesn't cover): unknown, never a loss or a year without dividends.
export const hasFigures = (r) => ok(r?.revenue) || ok(r?.operating_income) || ok(r?.net_income);

// A "fiscal year" ending less than this many days after the previous one is
// a transition period (a change of fiscal year end, e.g. BRT's three months
// to December 2018), not a year: it isn't counted as one.
export const TRANSITION_DAYS = 300;
const DAY = 86400000;

// Two rows ending this close are the same fiscal year stored twice (EML's
// 2021 as 2021-12-31 with revenue only and 2022-01-01 with everything).
export const SAME_YEAR_DAYS = 31;

const filled = (r) => Object.values(r).filter((v) => v !== null && v !== undefined).length;

// The full fiscal years with figures, oldest first. The same year stored
// twice is merged (the fuller row first, gaps filled from the other); a
// short transition period is dropped.
export function annualRows(fy) {
  const out = [];
  for (const r of fy) {
    if (!hasFigures(r)) continue;
    const prev = out[out.length - 1];
    const days = prev?.period_end && r.period_end ? (Date.parse(r.period_end) - Date.parse(prev.period_end)) / DAY : Infinity;
    if (days < SAME_YEAR_DAYS) {
      const [base, other] = filled(r) > filled(prev) ? [r, prev] : [prev, r];
      const merged = { ...base };
      for (const [k, v] of Object.entries(other)) if (merged[k] === null || merged[k] === undefined) merged[k] = v;
      out[out.length - 1] = merged;
      continue;
    }
    if (days < TRANSITION_DAYS) continue;
    out.push(r);
  }
  return out;
}

// The rows in the last `n` fiscal years, counted back from the newest row
// (by fiscal year when rows have one, so a missing year shortens the list
// instead of reaching further back).
export function lastYears(rows, n) {
  if (!rows.length) return [];
  const latest = rows[rows.length - 1].fiscal_year;
  if (!Number.isFinite(latest)) return rows.slice(-n);
  return rows.filter((r) => Number.isFinite(r.fiscal_year) && r.fiscal_year > latest - n);
}

// Whether two rows are consecutive fiscal years (assumed when rows carry no fiscal year).
const consecutive = (a, b) => !(Number.isFinite(a.fiscal_year) && Number.isFinite(b.fiscal_year)) || b.fiscal_year - a.fiscal_year === 1;

// Yearly growth over `years` fiscal years, from the newest revenue year
// back to the one exactly `years` earlier; null when that year is missing.
function cagrYears(revRows, years) {
  if (!revRows.length) return null;
  const last = revRows[revRows.length - 1];
  const first = Number.isFinite(last.fiscal_year)
    ? revRows.find((r) => r.fiscal_year === last.fiscal_year - years)
    : revRows[revRows.length - 1 - years];
  return first && first.revenue > 0 && last.revenue > 0 ? Math.pow(last.revenue / first.revenue, 1 / years) - 1 : null;
}

// `publicFloatShare`: the 10-K cover's public float ÷ market value, when
// known (only the waived-dividend check uses it). `industry` and
// `profitInputs` (lib/market/xbrl.js profitInputs, kept on the stored
// traits) pick the profit measure dividends are compared with: funds from
// operations for REITs, net investment income for business development
// companies, net income for everyone else.
// `midstream`: a pipeline or midstream company (midstream.js), whose
// dividends are also compared with cash left after capital spending.
// `mortgageReit`: listed in mortgageReits.js (a lender, judged on net income).
export function companyTraits({ fy = [], ttm = {}, isFinancial = false, publicFloatShare = null, industry = null, profitInputs = null, mortgageReit = false, midstream = false }) {
  // A REIT's dividends on its common shares only, when its filings mix in
  // preferred ones: its funds from operations is after those. Lenders are
  // judged on net income, like everyone else.
  const lender = profitMeasureFor(industry) === "ffo" ? (mortgageReit ? "listed" : originatesLoans(profitInputs, lastYears(annualRows(fy), 10)) ? "originator" : null) : null;
  const measure = lender ? "net-income" : profitMeasureFor(industry);
  const basis = measure === "ffo" ? commonDividendRows(fy, ttm, profitInputs) : null;
  if (basis) ({ fy, ttm } = basis);
  const mixedDividends = !!basis?.mixed;
  const rows = lastYears(annualRows(fy), 10);
  const years = rows.filter((r) => ok(r.revenue) && r.revenue > 0);
  const w5 = lastYears(rows, 5);
  const profits5 = w5.map(profitOf).filter((v) => v !== null);
  const margin = (r, k) => (ok(r[k]) ? r[k] / r.revenue : null);
  const opMargins = years.map((r) => margin(r, "operating_income")).filter(ok);
  const netMargins = years.map((r) => margin(r, "net_income")).filter(ok);
  // Year-on-year sales changes, only between consecutive fiscal years.
  const growth = [];
  for (let i = 1; i < years.length; i++) if (consecutive(years[i - 1], years[i])) growth.push(years[i].revenue / years[i - 1].revenue - 1);
  const capexShares = lastYears(years, 3).map((r) => margin(r, "capex")).filter(ok);

  const paid = (r) => (ok(r.dividends_per_share) && r.dividends_per_share > 0) || (ok(r.dividends_paid) && r.dividends_paid > 0);
  const allFy = rows;
  const w3 = lastYears(rows, 3);
  const divRows = lastYears(annualRows(fy), 11);
  const { dps: reported, splits } = splitAdjustedDividends(divRows);
  // Cuts and growth from regular dividends: a special year would show as a
  // jump and then a cut.
  const { dps, special } = regularDividends(reported);
  const recent = dps.slice(-10);
  let cuts = 0;
  for (let i = 1; i < recent.length; i++) if (recent[i - 1] && recent[i] !== null && recent[i] / recent[i - 1] - 1 < DIVIDEND_CUT) cuts++;
  // Dividend growth over n fiscal years: needs a dividend in each of them.
  const dpsGrowth = (n) => {
    const tail = dps.slice(-(n + 1));
    const tailRows = divRows.slice(-(n + 1));
    const span = tailRows.every((r) => Number.isFinite(r.fiscal_year)) ? tailRows[tailRows.length - 1]?.fiscal_year - tailRows[0]?.fiscal_year : n;
    return tail.length === n + 1 && span === n && tail.every((v) => v !== null) ? cagr(tail, n) : null;
  };

  const ni = ttm.net_income;
  const paidTtm = ok(ttm.dividends_paid) && ttm.dividends_paid > 0 ? ttm.dividends_paid : dividendsFromPerShare(ttm, rows[rows.length - 1]);
  // A special dividend in the last 12 months, either way confirmed by more
  // than one figure (a fiscal-year dividend per share is often one
  // quarter's, so the 12 months against the year alone isn't enough):
  // - per share: the latest fiscal year is a special year, and the 12
  //   months' dividend per share is still over twice its regular estimate;
  // - in cash, before the year's 10-K: dividends paid more than twice each
  //   of the last two years' and twice dividends per share × shares
  //   (Costco's $13.3B special, paid in December 2026, against $2.5B).
  //   Without dividends per share it can't be told from a raise or a
  //   merger that doubled the share count, so it isn't assumed.
  // The payout ratio and the DDM's starting dividend use the regular part.
  const ttmDps = ok(ttm.dividends_per_share) && ttm.dividends_per_share > 0 ? ttm.dividends_per_share : null;
  const lastIdx = dps.length - 1;
  const perShareSpecial = ttmDps !== null && special.includes(lastIdx) && dps[lastIdx] > 0 && ttmDps > SPECIAL_DIVIDEND_MULTIPLE * dps[lastIdx];
  const fromPerShare = dividendsFromPerShare(ttm, rows[rows.length - 1]);
  const paidRows = divRows.map((r) => r.dividends_paid);
  const [paidBefore, paidLast] = paidRows.slice(-2);
  const cashSpecial = !perShareSpecial && ok(ttm.dividends_paid) && paidLast > 0 && paidBefore > 0
    && ttm.dividends_paid > SPECIAL_DIVIDEND_MULTIPLE * Math.max(paidLast, paidBefore)
    && fromPerShare !== null && ttm.dividends_paid > SPECIAL_DIVIDEND_MULTIPLE * fromPerShare;
  const specialTtm = perShareSpecial || cashSpecial;
  const regularDpsTtm = perShareSpecial ? dps[lastIdx] : ttmDps;
  const divTtm = perShareSpecial && paidTtm ? paidTtm * (regularDpsTtm / ttmDps) : cashSpecial ? fromPerShare : paidTtm;
  const returns = cashReturns(rows);
  const roe = averageRoe(rows);
  let div3 = dividendsVsProfit3(rows, { measure, inputs: profitInputs });
  // Payout ratio = dividends paid ÷ profit (last 12 months), profit by the
  // same measure as the three-year check: funds from operations for REITs,
  // net investment income for BDCs, net income for everyone else. With a
  // loss, there's no ratio, but dividends exceed profit.
  let pTtm = ttmProfit(ttm, { measure, inputs: profitInputs, measure3y: div3.parts ? div3.measure : null, dividends: divTtm, rows });
  // A REIT whose funds from operations is far above the cash its business
  // brought in: the checks that rest on our estimate use operating cash
  // flow instead (a figure the company reports stays).
  const ffoCheck = ffoAboveCashFlow({ rows, ttm, div3, pTtm });
  if (ffoCheck) {
    if (!(div3.measure === "ffo" && div3.parts?.every((p) => ok(p.reported)))) div3 = dividendsVsCashFlow3(rows, div3);
    if (!ok(pTtm.parts?.reported)) pTtm = { value: ok(ttm.operating_cash_flow) ? ttm.operating_cash_flow : null, measure: "ocf", parts: { ffo: pTtm.value, operatingCashFlow: ttm.operating_cash_flow ?? null } };
  }
  // A BDC's supplemental and special dividends (from gains, on top of the
  // regular dividend) aren't compared with net investment income: only the
  // regular part, when the filings separate the two.
  const supTtm = pTtm.measure === "nii" ? supplementalTtm(profitInputs, ttm, divTtm) : null;
  const regularTtm = supTtm ? divTtm - supTtm.amount : divTtm;
  const profitTtm = pTtm.value;
  const payoutRatio = mixedDividends ? null : regularTtm && ok(profitTtm) && profitTtm > 0 ? regularTtm / profitTtm : null;
  const reitCash = !mixedDividends && pTtm.measure === "ffo" ? reitCashCover({ ttm, dividendsTtm: regularTtm, pTtm, inputs: profitInputs }) : null;
  const dividendsExceedProfit = !mixedDividends && !!regularTtm && ok(profitTtm) && (profitTtm <= 0 || regularTtm >= profitTtm);
  const waived = waivedDividends({ ttm, rows, regularDpsTtm, paidTtm: ok(ttm.dividends_paid) && ttm.dividends_paid > 0 ? ttm.dividends_paid : null, publicFloatShare });

  return {
    isFinancial: !!isFinancial,
    // Fiscal years with figures among the last ten.
    historyYears: rows.length,
    // Fiscal years in that window without figures (missing, not losses).
    missingYears10: rows.length && Number.isFinite(rows[0].fiscal_year)
      ? Math.max(0, rows[rows.length - 1].fiscal_year - rows[0].fiscal_year + 1 - rows.length) : 0,
    // Profitability uses operating income, so non-operating gains and losses
    // (investment write-downs such as AMZN's 2022 Rivian loss) don't count as
    // loss years. Net income stands in where no operating income line is
    // reported (most banks and insurers).
    profitableTtm: profitOf(ttm) === null ? null : profitOf(ttm) > 0,
    // Of the last five fiscal years: those with a profit figure, those with
    // a profit, and those with a loss. A year without figures is unknown.
    profitYearsKnown5: profits5.length,
    profitableYears5: profits5.filter((v) => v > 0).length,
    lossYears5: profits5.filter((v) => v <= 0).length,
    netProfitableTtm: ok(ni) ? ni > 0 : null,
    years5: w5.length,
    operatingMarginTtm: ok(ttm.operating_income) && ttm.revenue > 0 ? ttm.operating_income / ttm.revenue : null,
    netMarginTtm: ok(ni) && ttm.revenue > 0 ? ni / ttm.revenue : null,
    ebitdaTtm: ok(ttm.operating_income) ? ttm.operating_income + (ok(ttm.d_and_a) ? ttm.d_and_a : 0) : null,
    netMarginAvg10: netMargins.length ? mean(netMargins) : null,
    netMarginYears: netMargins.length,
    opMarginStd10: opMargins.length >= 5 ? std(opMargins) : null,
    revenueDeclineYears10: growth.filter((g) => g < REVENUE_DECLINE).length,
    revenueRiseYears10: growth.filter((g) => g > 0).length,
    worstRevenueChange10: growth.length ? Math.min(...growth) : null,
    capexIntensity: capexShares.length ? mean(capexShares) : (ok(ttm.capex) && ttm.revenue > 0 ? ttm.capex / ttm.revenue : null),
    revenueGrowth3y: cagrYears(years, 3),
    revenueGrowth5y: cagrYears(years, 5),
    // Years with a dividend, and years with figures, in the last 3 and 10
    // fiscal years. No dividend line in a year with figures means none paid.
    dividendYearsPaid3: w3.filter(paid).length,
    dividendYearsKnown3: w3.length,
    dividendYearsPaid10: allFy.filter(paid).length,
    dividendYearsKnown10: allFy.length,
    dividendCuts10: cuts,
    // Fiscal years (labels) whose dividend included a special dividend.
    specialDividendYears: special.map((i) => divRows[i]?.fiscal_year ?? null),
    specialDividendTtm: specialTtm,
    regularDividendPerShareTtm: supTtm && ok(regularDpsTtm) ? regularDpsTtm * (1 - supTtm.share) : regularDpsTtm,
    // A BDC's supplemental and special dividends over the last 12 months
    // (the regular dividend is dividendsTtm) and over the three years
    // (dividendsPaid3y is the regular part): amounts, or null when the
    // filings don't separate them.
    supplementalDividendsTtm: supTtm ? supTtm.amount : null,
    supplementalDividends3y: div3.supplemental ?? null,
    dividendGrowth5y: dpsGrowth(5),
    dividendGrowth10y: dpsGrowth(10),
    stockSplits: splits,
    payoutRatio,
    dividendsExceedProfit,
    // The profit the payout ratio divides by ("net-income", "ffo", "nii")
    // and its 12-month figure with how it was worked out.
    payoutMeasure: pTtm.measure,
    profitTtm,
    profitPartsTtm: pTtm.parts,
    dividendsTtm: regularTtm,
    // A REIT's funds from operations against its operating cash flow, when
    // FFO is more than FFO_MAX_CASH_MULTIPLE times it (12 months or three
    // years): { ffoTtm, cashFlowTtm, ffo3y, cashFlow3y, over: "ttm" | "3y" | "both" }.
    ffoAboveCashFlow: ffoCheck,
    // A REIT judged on net income because it lends: "listed" (mortgageReits.js)
    // or "originator" (makes or buys loans held for sale, originatesLoans).
    mortgageLender: lender,
    // A REIT's operating cash flow against its dividends over the last 12
    // months, on the same shares: { operatingCashTtm, cashTtm, coversTtm,
    // preferred, others, unitsTakenOff }.
    reitCash,
    // The most it paid in any of the last three fiscal years.
    dividendsPeak3: basis || measure === "ffo" ? Math.max(0, ...w3.map((r) => pos(r.dividends_paid))) : null,
    // Preferred dividends its filings put in the same line as common ones:
    // taken off ("separated"), replaced by the common total ("declared",
    // "none"), or impossible to separate ("mixed"); null otherwise.
    dividendBasis: basis?.basis ?? null,
    preferredDividendsTtm: basis?.preferredTtm ?? null,
    midstreamCash: midstream ? midstreamCash({ rows, ttm, dividendsTtm: regularTtm, div3, inputs: profitInputs }) : null,
    // Dividends and profit summed over the last three fiscal years. The
    // profit is the measure named by profitMeasure3y (profitMeasureFor):
    // net income, funds from operations or net investment income.
    dividendsPaid3y: div3.dividends,
    netIncome3y: div3.netIncome,
    profitMeasure3y: div3.measure,
    profitParts3y: div3.parts,
    dividendsPaid3ySource: div3.source,
    dividendsExceedProfit3y: div3.exceeds && !mixedDividends,
    // The dividend per share is more than the profit per share, while the
    // cash actually paid is less than profit: many shares don't take the
    // dividend (a parent company waiving its share, as at TFS Financial).
    waivedDividends: waived,
    ...returns,
    roeAvg5: roe.avg,
    roeYears: roe.years,
  };
}

const pos = (v) => (ok(v) && v > 0 ? v : 0);

// A row's share count: basic, else diluted, else outstanding; when the row
// has net income and diluted earnings per share, only a count that agrees
// with them (within 2×), so a count filed in the wrong units (F&M Bank's
// 3,449,343,000 for 3,449,343) isn't used.
export function sharesOf(r) {
  const implied = ok(r?.net_income) && ok(r?.eps_diluted) && Math.abs(r.eps_diluted) >= 0.01 ? Math.abs(r.net_income / r.eps_diluted) : null;
  return [r?.shares_basic, r?.shares_diluted, r?.shares_outstanding]
    .find((v) => ok(v) && v > 0 && (implied === null || (v / implied > 0.5 && v / implied < 2))) ?? null;
}

// The profit measure a company's dividends are compared with.
//   net-income  everyone else
//   ffo         REITs: funds from operations as Nareit defines it, net
//               income + real estate depreciation and amortization +
//               impairment write-downs of real estate − gains on property
//               sales (the company's own figure for a year its filing
//               reports one). A REIT's net income
//               is cut by depreciation on buildings that usually hold their
//               value, so it understates what it can pay.
//   nii         business development companies: net investment income
//               (interest and dividends earned less expenses), which is what
//               they pay dividends from; their net income swings with the
//               value of their loans and stakes.
// What the payout ratio divides by, in words. Funds from operations we work
// out ourselves are labelled as our estimate.
const DIVISOR = { ffo: "funds from operations", nii: "net investment income", ocf: "operating cash flow" };
export function payoutDivisor(t, netIncome = "net income") {
  const name = DIVISOR[t?.payoutMeasure] ?? netIncome;
  return t?.payoutMeasure === "ffo" && !ok(t.profitPartsTtm?.reported) ? `${name}, our estimate` : name;
}
export const REIT_INDUSTRY = "REITs";
export const BDC_INDUSTRY = "Business Development Companies";
export function profitMeasureFor(industry) {
  return industry === REIT_INDUSTRY ? "ffo" : industry === BDC_INDUSTRY ? "nii" : "net-income";
}
// A REIT whose depreciation and amortization over three years is under
// this share of its dividends owns little property (a mortgage REIT lends
// against it): funds from operations is then just net income, and it's
// described as net income.
export const FFO_MIN_DEPRECIATION_SHARE = 0.05;

// profitInputs row for a fiscal year row: the same period end, within 20 days.
function inputsFor(inputs, r) {
  if (!Array.isArray(inputs) || !r?.period_end) return null;
  const t = Date.parse(r.period_end);
  return inputs.find((x) => !x.ttm && Math.abs(Date.parse(x.end) - t) <= 20 * DAY) ?? null;
}
// The 12-month profitInputs row for the TTM row (same end, within 20 days).
function ttmInputsFor(inputs, ttm) {
  if (!Array.isArray(inputs)) return null;
  const t = ttm?.period_end ? Date.parse(ttm.period_end) : null;
  return inputs.find((x) => x.ttm && (t === null || Math.abs(Date.parse(x.end) - t) <= 20 * DAY)) ?? null;
}

// Funds from operations (Nareit): net income + real estate depreciation and
// amortization + impairment write-downs of real estate − gains on property
// sales; the company's own figure when it reports one. `r` holds net income
// and D&A, `x` the profitInputs row.
function ffoOf(r, x, includeUnits = false) {
  if (ok(x?.ffo)) return reportedFfoOf(r, x, includeUnits);
  if (!ok(r.net_income)) return null;
  // Depreciation and amortization: the usual figure, else the one some
  // REITs tag as an operating cost (hotel REITs), else none.
  const da = ok(r.d_and_a) ? r.d_and_a : ok(x?.depreciation) ? x.depreciation : 0;
  const impairments = ok(x?.impairments) ? x.impairments : 0;
  const gains = ok(x?.gains) ? x.gains : 0;
  // Common shareholders' profit: after preferred dividends, as the company's
  // own figure is (commonDividends.js), unless the net income already is.
  const preferred = ok(x?.preferredDividends) && !x.netIncomeAfterPreferred ? x.preferredDividends : 0;
  const netIncome = r.net_income - preferred;
  return { value: netIncome + da + impairments - gains, netIncome, depreciation: da, impairments, gains, ...(preferred ? { preferred } : {}) };
}

// The rows with each period's dividends on common shares only, where the
// pipeline worked them out (lib/market/commonDividends.js): { fy, ttm, basis,
// mixed, preferredTtm }, or null when the company has no preferred dividends.
// "mixed": a year among the last three, or the 12 months, whose filings give
// one figure for both kinds of shares and nothing to separate them with.
function commonDividendRows(fy, ttm, inputs) {
  if (!Array.isArray(inputs) || !inputs.some((x) => x.dividendBasis)) return null;
  const fix = (r, x) => (x?.dividendBasis ? { ...r, dividends_paid: x.commonDividends ?? null, ...(x.dividendBasis === "none" ? { dividends_per_share: null } : {}) } : r);
  const now = ttmInputsFor(inputs, ttm);
  const recent = lastYears(annualRows(fy), 3).map((r) => inputsFor(inputs, r));
  const all = [...recent, now].filter((x) => x?.dividendBasis);
  return {
    fy: fy.map((r) => fix(r, inputsFor(inputs, r))), ttm: fix(ttm || {}, now),
    basis: ["mixed", "separated", "declared", "none", "common"].find((b) => all.some((x) => x.dividendBasis === b)) ?? null,
    mixed: all.some((x) => x.dividendBasis === "mixed"),
    preferredTtm: ok(now?.preferredDividends) ? now.preferredDividends : null,
  };
}

// The cash a REIT's operations brought in over the last 12 months for the
// shares that got these dividends: operating cash flow less preferred
// dividends and distributions to partnership units and other minority holders,
// because it's the whole partnership's. When those distributions aren't
// reported and the units' part of FFO was taken off, the same part comes off.
function reitCashCover({ ttm, dividendsTtm, pTtm, inputs }) {
  if (!ok(ttm?.operating_cash_flow) || !(dividendsTtm > 0)) return null;
  const preferred = ttmInputsFor(inputs, ttm)?.preferredDividends || 0;
  const others = ttmInputsFor(inputs, ttm)?.otherHolders || 0;
  const units = others ? null : pTtm.parts?.unitsTakenOff ?? null;
  const cashTtm = (ttm.operating_cash_flow - preferred - others) / (units ?? 1);
  return { operatingCashTtm: ttm.operating_cash_flow, cashTtm, coversTtm: cashTtm > dividendsTtm, preferred, others, unitsTakenOff: units };
}

// The company's own figure, for the same shares as the dividends. Many REITs
// report it for common shares and partnership units together (`ffoUnits`:
// shares and units per common share), while the dividends paid are often the
// common shares' only. Dividends paid ÷ (dividend per share × common shares)
// tells which: when it's nearer 1 than the units' ratio, the units' part of
// FFO comes off. It's one answer per company, from the middle of its last
// three years, so a year of unusual payments can't flip it and the 12 months
// (which have no share count) follow the years.
export const FFO_UNITS_MIN = 1.02; // a smaller gap is share awards, not units
function dividendsIncludeUnits(rows, inputs) {
  const seen = [];
  for (const r of lastYears(rows || [], 3)) {
    const x = inputsFor(inputs, r);
    const units = x?.ffoUnits;
    const common = x?.ffoShares > 0 ? x.ffoShares : r.shares_basic;
    if (!(units > FFO_UNITS_MIN) || !(r.dividends_paid > 0) || !(r.dividends_per_share > 0) || !(common > 0)) continue;
    const covers = r.dividends_paid / (r.dividends_per_share * common);
    // Outside this range the payment holds something else (preferred dividends).
    if (covers > 0.9 && covers < units * 1.15) seen.push(Math.abs(Math.log(covers / units)) - Math.abs(Math.log(covers)));
  }
  seen.sort((a, b) => a - b);
  return seen.length > 0 && seen[Math.floor(seen.length / 2)] < 0;
}
function reportedFfoOf(r, x, includeUnits) {
  const base = { value: x.ffo, reported: x.ffo, ffoTag: x.ffoTag, ...(x.ffoSource ? { source: x.ffoSource } : {}) };
  const units = x.ffoUnits;
  if (!(units > FFO_UNITS_MIN)) return base;
  return includeUnits ? base : { ...base, value: x.ffo / units, unitsTakenOff: units };
}

// The last 12 months' profit by the measure: { value, measure, parts }.
// value is null when it can't be measured (a REIT or BDC without the
// pipeline's figures, a BDC without net investment income). A REIT judged
// on net income over three years (owns little property) is here too;
// without the three-year figures the same test runs on the 12 months.
export function ttmProfit(ttm, { measure = "net-income", inputs = null, measure3y = null, dividends = null, rows = null } = {}) {
  const ni = ok(ttm?.net_income) ? ttm.net_income : null;
  if (measure === "net-income") return { value: ni, measure, parts: null };
  if (!Array.isArray(inputs)) return { value: null, measure, parts: null };
  const x = ttmInputsFor(inputs, ttm);
  if (measure === "nii") return ok(x?.nii) ? { value: x.nii, measure, parts: { nii: x.nii } } : { value: null, measure, parts: null };
  const f = ffoOf(ttm || {}, x, dividendsIncludeUnits(rows, inputs));
  if (!f) return { value: null, measure, parts: null };
  const littleProperty = measure3y ? measure3y === "net-income"
    : !ok(f.reported) && !(dividends > 0 && f.depreciation >= FFO_MIN_DEPRECIATION_SHARE * dividends);
  if (littleProperty) return { value: f.netIncome ?? ni, measure: "net-income", parts: null };
  return { value: f.value, measure, parts: f };
}

// One year's profit by the measure, with how it was worked out, or null
// when it can't be measured.
function yearProfit(r, measure, inputs, includeUnits) {
  if (measure === "nii") {
    const x = inputsFor(inputs, r);
    return ok(x?.nii) ? { value: x.nii, nii: x.nii } : null;
  }
  if (measure === "ffo") return ffoOf(r, inputsFor(inputs, r), includeUnits);
  return ok(r.net_income) ? { value: r.net_income } : null;
}

// Dividends against profit over the last three fiscal years. Each year's
// dividends are the cash actually paid when reported; only when a year has
// no dividends-paid figure, dividends per share × shares stands in (it
// overstates companies whose large holders waive their dividends). Profit
// is the measure's (profitMeasureFor): for REITs and BDCs it needs the
// figures the pipeline keeps with the traits (`inputs`); without them the
// comparison isn't made, rather than made against net income.
// `exceeds` is false without three years that each have the profit figure
// and a dividend figure. `netIncome` is the profit total by the measure.
export function dividendsVsProfit3(rows, { measure = "net-income", inputs = null } = {}) {
  const none = { dividends: null, netIncome: null, source: null, exceeds: false, measure, parts: null };
  if (measure !== "net-income" && !Array.isArray(inputs)) return none;
  const last3 = lastYears(rows, 3);
  if (last3.length !== 3) return none;
  let dividends = 0, netIncome = 0, actual = 0, supplemental = 0, supplementalYears = 0;
  const parts = [];
  const includeUnits = measure === "ffo" && dividendsIncludeUnits(rows, inputs);
  for (const r of last3) {
    const p = yearProfit(r, measure, inputs, includeUnits);
    if (!p) return none;
    netIncome += p.value;
    parts.push({ fiscal_year: r.fiscal_year, ...p });
    let d = 0;
    if (ok(r.dividends_paid) && r.dividends_paid > 0) { d = r.dividends_paid; actual++; }
    else {
      const sh = sharesOf(r);
      if (ok(r.dividends_per_share) && r.dividends_per_share > 0 && sh) d = r.dividends_per_share * sh;
      // Otherwise no dividend that year (a year with figures and no dividend line).
    }
    // A BDC's supplemental dividends that year: only the regular part counts.
    const sup = measure === "nii" ? inputsFor(inputs, r)?.supplementalShare : null;
    if (ok(sup) && sup > 0 && d > 0) { supplemental += d * sup; d -= d * sup; }
    if (ok(sup)) supplementalYears++;
    dividends += d;
  }
  // A REIT that owns little property: its FFO is its net income.
  let used = measure;
  if (measure === "ffo" && !parts.some((p) => ok(p.reported))) {
    const da = parts.reduce((s, p) => s + (p.depreciation || 0), 0);
    if (!(dividends > 0) || da < FFO_MIN_DEPRECIATION_SHARE * dividends) {
      used = "net-income";
      netIncome = parts.reduce((s, p) => s + p.netIncome, 0);
      for (const p of parts) { p.value = p.netIncome; delete p.netIncome; delete p.depreciation; delete p.impairments; delete p.gains; }
    }
  }
  // Supplemental dividends: the amount when some were paid, 0 when the
  // filings separate them and there were none, null when they don't say.
  const sup = supplemental > 0 ? supplemental : supplementalYears ? 0 : null;
  if (!(dividends > 0)) return { dividends: 0, netIncome, source: null, exceeds: false, measure: used, parts, supplemental: sup };
  return { dividends, netIncome, source: actual === 3 ? "paid" : actual === 0 ? "perShare" : "mixed", exceeds: dividends > netIncome, measure: used, parts, supplemental: sup };
}

// A BDC's supplemental dividends over the last 12 months, from the share
// of the dividend its filings mark as supplemental or special
// (lib/market/supplementalDividends.js): { amount, share } or null.
export function supplementalTtm(inputs, ttm, dividends) {
  const x = ttmInputsFor(inputs, ttm);
  if (!ok(x?.supplementalShare) || !(dividends > 0)) return null;
  return { amount: dividends * x.supplementalShare, share: x.supplementalShare };
}

// A mortgage originator: in one of its last three fiscal years, loans
// held for sale, made, bought or disposed of (profitInputs loansForSale) of at least this
// share of total assets. Its operating cash flow carries those loans
// (Rithm: $63B in 2025 on $53B of assets; Redwood Trust 8%), so neither
// funds from operations nor cash flow describes what it can pay.
export const ORIGINATOR_MIN_SHARE = 0.05;
export function originatesLoans(inputs, rows = []) {
  if (!Array.isArray(inputs)) return false;
  const years = inputs.filter((x) => !x.ttm && x.loansForSale > 0).sort((a, b) => a.end.localeCompare(b.end));
  const latest = inputs.filter((x) => !x.ttm).map((x) => x.end).sort().at(-1);
  if (!latest) return false;
  const cutoff = Date.parse(latest) - 3 * 366 * DAY;
  return years.some((x) => {
    if (Date.parse(x.end) <= cutoff) return false;
    const assets = x.totalAssets ?? rows.find((r) => r.period_end && Math.abs(Date.parse(r.period_end) - Date.parse(x.end)) <= 20 * DAY)?.total_assets;
    return assets > 0 && x.loansForSale >= ORIGINATOR_MIN_SHARE * assets;
  });
}

// Funds from operations far above operating cash flow usually means a gain
// the formula didn't take out (Americold's 2026 sale gain, tagged only with
// its own tags) or income booked before the cash arrives. Over the last 12
// months or the three years, FFO more than this many times operating cash
// flow (or positive FFO with no positive cash flow) isn't trusted for the
// payout checks. Only our estimate is tested: a figure the company reports
// already follows Nareit's definition.
export const FFO_MAX_CASH_MULTIPLE = 1.5;
export function ffoAboveCashFlow({ rows, ttm, div3, pTtm }) {
  const over = (ffo, cash) => ok(ffo) && ok(cash) && ffo > 0 && ffo > FFO_MAX_CASH_MULTIPLE * Math.max(cash, 0);
  const ffoTtm = pTtm?.measure === "ffo" && !ok(pTtm.parts?.reported) ? pTtm.value : null;
  const cashTtm = ok(ttm?.operating_cash_flow) ? ttm.operating_cash_flow : null;
  const last3 = lastYears(rows, 3);
  const ffo3 = div3?.measure === "ffo" && div3.parts && !div3.parts.every((p) => ok(p.reported)) ? div3.netIncome : null;
  const cash3 = last3.length === 3 && last3.every((r) => ok(r.operating_cash_flow)) ? last3.reduce((s, r) => s + r.operating_cash_flow, 0) : null;
  const a = over(ffoTtm, cashTtm), b = over(ffo3, cash3);
  if (!a && !b) return null;
  return { ffoTtm, cashFlowTtm: cashTtm, ffo3y: ffo3, cashFlow3y: cash3, over: a && b ? "both" : a ? "ttm" : "3y" };
}

// The three-year check redone against operating cash flow (the dividends
// stay as counted). Without three years of cash flow there's no check.
function dividendsVsCashFlow3(rows, div3) {
  const last3 = lastYears(rows, 3);
  if (last3.length !== 3 || !last3.every((r) => ok(r.operating_cash_flow)) || !(div3.dividends >= 0) || div3.dividends === null) {
    return { ...div3, netIncome: null, exceeds: false, measure: "ocf", parts: null };
  }
  const cash = last3.reduce((s, r) => s + r.operating_cash_flow, 0);
  const parts = last3.map((r) => ({ fiscal_year: r.fiscal_year, value: r.operating_cash_flow }));
  return { ...div3, netIncome: cash, exceeds: div3.dividends > 0 && div3.dividends > cash, measure: "ocf", parts, ffo: div3.netIncome };
}

// A pipeline or midstream company's dividends against the cash its business
// brought in less capital spending (operating cash flow − capex), over the
// last 12 months and the last three fiscal years. A period's cash is null
// without both figures (in every year, for the three years); null when
// neither period can be measured.
export function midstreamCash({ rows, ttm, dividendsTtm, div3, inputs = null }) {
  // Capital spending: the usual figure, else the capital improvements line.
  const left = (r, x) => {
    const capex = ok(r?.capex) ? r.capex : x?.improvements;
    return ok(r?.operating_cash_flow) && ok(capex) ? r.operating_cash_flow - Math.abs(capex) : null;
  };
  const years = lastYears(rows, 3);
  const last3 = years.map((r) => left(r, inputsFor(inputs, r)));
  const cashTtm = dividendsTtm > 0 ? left(ttm, ttmInputsFor(inputs, ttm)) : null;
  const cash3y = div3.dividends > 0 && last3.length === 3 && last3.every(ok) ? last3.reduce((s, v) => s + v, 0) : null;
  if (cashTtm === null && cash3y === null) return null;
  return {
    cashTtm, cash3y,
    // Operating cash flow alone, before capital spending.
    operatingCashTtm: cashTtm === null ? null : ttm.operating_cash_flow,
    operatingCash3y: cash3y === null ? null : years.reduce((s, r) => s + r.operating_cash_flow, 0),
    operatingCoversTtm: cashTtm === null ? null : ttm.operating_cash_flow > dividendsTtm,
    dividendsTtm: cashTtm === null ? null : dividendsTtm,
    dividends3y: cash3y === null ? null : div3.dividends,
    coveredTtm: cashTtm === null ? null : cashTtm > dividendsTtm,
    covered3y: cash3y === null ? null : cash3y >= div3.dividends,
  };
}

// Waived dividends (a mutual holding company that owns most shares and
// gives up its dividends, as at TFS Financial): over the last 12 months the
// dividend per share × all shares is more than net income, but the cash
// actually paid is less; and the gap between the two is steady — per
// share × shares is 1.3 to 20 times the cash paid in the last 12 months and
// in each of the last fiscal years with both figures (at least two). Wider
// gaps are a per-share figure in the wrong units, not a waiver.
export const WAIVER_GAP_MIN = 1.3;
export const WAIVER_GAP_MAX = 20;
// Confirmed by who owns the shares: the public float (shares held by
// people other than insiders and parent companies, from the 10-K cover)
// must be at most WAIVER_MAX_FLOAT of the market value, and the share of
// shares paid no more than WAIVER_FLOAT_SLACK above it. Annaly's
// dividends-paid figure is a fifth of per share × shares too, but 88% of
// its shares are public, so that's a gap in the figure, not a waiver.
export const WAIVER_MAX_FLOAT = 0.6;
export const WAIVER_FLOAT_SLACK = 0.25;
export function waivedDividends({ ttm = {}, rows = [], regularDpsTtm = null, paidTtm = null, publicFloatShare = null }) {
  const ni = ttm.net_income;
  if (!(publicFloatShare > 0) || publicFloatShare > WAIVER_MAX_FLOAT) return null;
  const sh = sharesOf(ttm) ?? sharesOf(rows[rows.length - 1]);
  if (!(regularDpsTtm > 0) || !(paidTtm > 0) || !sh || !ok(ni) || !(ni > 0)) return null;
  const perShareTotal = regularDpsTtm * sh;
  const gap = (ps, paid) => ps / paid >= WAIVER_GAP_MIN && ps / paid <= WAIVER_GAP_MAX;
  if (!(perShareTotal > ni) || !(paidTtm < ni) || !gap(perShareTotal, paidTtm)) return null;
  const years = lastYears(rows, 3).filter((r) => r.dividends_per_share > 0 && r.dividends_paid > 0 && sharesOf(r));
  if (years.length < 2 || !years.every((r) => gap(r.dividends_per_share * sharesOf(r), r.dividends_paid))) return null;
  if (paidTtm / perShareTotal > publicFloatShare + WAIVER_FLOAT_SLACK) return null;
  return {
    dividendPerShare: regularDpsTtm,
    earningsPerShare: ni / sh,
    perShareTotal,
    paid: paidTtm,
    netIncome: ni,
    // Share of all shares that received the dividend (cash paid ÷ per share × shares).
    paidShare: paidTtm / perShareTotal,
  };
}

// Cash returned to shareholders per fiscal year: dividends paid plus net
// buybacks (shares repurchased − shares issued). Buyback figures exist only
// for companies that report the line; when neither buybacks nor share
// issuance is reported, the buyback-based traits are null (unknown).
// "Last 3" and "last 5" are fiscal years: with a year missing there are
// fewer rows, and the traits that need every year are null (unknown).
export function cashReturns(fy) {
  const rows = lastYears(fy, 10);
  const reported = rows.some((r) => ok(r.share_repurchases) || ok(r.stock_issued));
  const last3 = lastYears(rows, 3);
  const last5 = lastYears(rows, 5);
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

// Profit figures among the last five fiscal years, and losses among them
// (traits stored before these were added: every year counted as known).
export const profitKnown5 = (t) => t.profitYearsKnown5 ?? t.years5 ?? 0;
export const lossYears5 = (t) => t.lossYears5 ?? Math.max(0, profitKnown5(t) - (t.profitableYears5 ?? 0));

export function flags(t) {
  const shortHistory = t.historyYears < T.SHORT_HISTORY_YEARS;
  // Cyclical only applies to businesses that are profitable on average.
  // Midstream sales follow commodity prices that are passed on; their profit
  // doesn't swing with them (compute.js isCycleCompany).
  const cyclical = !!t.memoryMaker || !t.midstream && !shortHistory && t.netMarginAvg10 !== null && t.netMarginAvg10 > 0 && (
    (t.opMarginStd10 !== null && t.opMarginStd10 >= T.CYCLE_MARGIN_STD && t.worstRevenueChange10 !== null && t.worstRevenueChange10 <= T.CYCLE_DEEP_DECLINE)
    // Declines alone are a shrinking business, not a cycle: at least one
    // year of growth too (stored traits without the count: unknown, kept).
    || (t.revenueDeclineYears10 >= T.CYCLE_DECLINE_YEARS && (t.revenueRiseYears10 ?? 1) > 0));
  const unprofitable = t.profitableTtm === false;
  const highGrowth = t.revenueGrowth3y !== null && t.revenueGrowth3y >= T.HIGH_GROWTH;
  // Banks and insurers report no operating income line, so net margin stands in.
  const margin = t.operatingMarginTtm ?? t.netMarginTtm ?? null;
  const earlyGrowth = unprofitable || (highGrowth && margin !== null && margin < T.EARLY_MARGIN);
  const unsteadyMargins = !cyclical && t.opMarginStd10 !== null && t.opMarginStd10 >= T.UNSTEADY_MARGIN_STD;
  // Steady profits: a profit in each of the last five fiscal years, all of
  // them with figures (a missing year is unknown, so it isn't steady yet).
  const consistentProfit = t.profitableTtm === true && profitKnown5(t) >= 5 && t.profitableYears5 === 5;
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
    capex: v(p, "capex"), d_and_a: v(p, "d_and_a"), operating_cash_flow: v(p, "operating_cash_flow"), eps_diluted: v(p, "eps_diluted"), dividends_per_share: v(p, "dividends_per_share"), dividends_paid: v(p, "dividends_paid"),
    share_repurchases: v(p, "share_repurchases"), stock_issued: v(p, "stock_issued"), total_equity: v(p, "total_equity"),
    shares_basic: v(p, "shares_basic"), shares_diluted: v(p, "shares_diluted"), shares_outstanding: v(p, "shares_outstanding"),
  });
  const fy = periods.filter((p) => p.type === "FY").map((p) => ({ fiscal_year: p.fiscalYear, period_end: p.end, ...pick(p) }));
  const t = periods.find((p) => p.type === "TTM");
  return { fy, ttm: t ? { period_end: t.end, ...pick(t) } : {} };
}
