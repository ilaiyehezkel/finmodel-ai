// Method fit: which valuation methods suit a company's numbers.
//
// Every method gets one label (Best fit, Use with caution, Doesn't fit) and
// a one-sentence reason, from fixed rules over measured traits (traits.js).
// No AI. This is about which methods suit the numbers, nothing more.
// Rules are documented in docs/valuation.md; keep the two in sync.

import { flags, T } from "./traits.js";

export const FIT = { best: "Best fit", caution: "Use with caution", no: "Doesn't fit" };
const ORDER = { best: 0, caution: 1, no: 2 };

const pct = (v) => `${Math.round(v * 100)}%`;
const fit = (label, reason) => ({ label, reason });

// Methods that lean on long trends, which a short history can't support.
const NEEDS_HISTORY = new Set(["dcf", "reverse-dcf", "ddm", "total-payout", "cycle-pe", "forward-pe"]);

export const FIT_METHODS = ["dcf", "reverse-dcf", "pe", "forward-pe", "ev-ebitda", "ev-sales", "ddm", "total-payout", "cycle-pe", "pb", "justified-pb"];

export const BUYBACK_REASON = "Returns most of its cash through buybacks, which a dividend model misses.";

// Best fit only when dividends are at least 60% of the cash returned to
// shareholders (dividends + buybacks) over the last 3 years; otherwise the
// dividend model misses most of what shareholders receive.
function ddmRule(t, f) {
  const r = ddmBaseRule(t, f);
  if (r.label === "best" && t.dividendShareOfReturns3y !== null && t.dividendShareOfReturns3y !== undefined
      && t.dividendShareOfReturns3y < T.DIVIDEND_SHARE_BEST) {
    return fit("caution", BUYBACK_REASON);
  }
  return r;
}

function ddmBaseRule(t, f) {
  if (t.dividendYearsPaid3 < 3) {
    return fit("no", t.dividendYearsPaid3 === 0
      ? "It hasn't paid dividends in the last three years, and this method values a company only by its dividends."
      : "It hasn't paid dividends in each of the last three years, so there's no steady dividend to build on.");
  }
  if (t.dividendsExceedProfit || t.payoutRatio >= T.MAX_PAYOUT) {
    return fit("no", "It's paying out more in dividends than it earns, so today's dividend may not be a reliable starting point.");
  }
  if (t.payoutRatio === null) return fit("no", "Its payout ratio (dividends as a share of profit) can't be measured from the latest figures.");
  if (t.payoutRatio < T.MIN_PAYOUT) {
    return fit("no", `It pays out only ${pct(t.payoutRatio)} of its profit as dividends, so most of the value reaching shareholders comes through buybacks (the company repurchasing its own shares), which this method leaves out.`);
  }
  if (t.isFinancial) return fit("best", "Banks and insurers return much of their profit as dividends, and their dividends are a common way to value them.");
  if (f.matureDividend) return fit("best", `It has paid a dividend every year with a ${pct(t.payoutRatio)} payout and steady profits, which is what this method needs.`);
  if (f.cyclical) {
    return fit("caution", t.dividendCuts10 === 0 && t.dividendYearsPaid10 >= 10
      ? "It has paid a steady dividend, but its profits swing with the economic cycle, so future dividend growth is harder to judge."
      : "It pays dividends, but its profits swing with the economic cycle, and dividends can be cut in downturns.");
  }
  if (t.payoutRatio < T.LOW_PAYOUT) {
    return fit("caution", `It pays out only ${pct(t.payoutRatio)} of its profit as dividends, so dividends show only a small part of what the business earns.`);
  }
  return fit("caution", "It pays dividends, but its record isn't long or steady enough for this method to be the main guide.");
}

// Total payout model: dividends plus net buybacks.
function totalPayoutRule(t, f) {
  if (!t.buybacksReported) {
    return fit("no", "Its filings don't report buybacks or share sales, so there's no combined payout to build on; the dividend discount model covers its dividends.");
  }
  if (t.totalPayoutAvg3 === null || t.totalPayoutAvg3 === undefined) {
    return fit("no", "There aren't three years of dividend and buyback figures to build on.");
  }
  if (!(t.totalPayoutAvg3 > 0)) {
    return fit("no", "It hasn't returned cash to shareholders overall in recent years (it issued as many shares as it bought back and paid little or no dividend).");
  }
  if (f.unprofitable) return fit("no", "It isn't profitable, so today's payouts can't be counted on to continue.");
  if (t.totalPayoutRatio3 !== null && t.totalPayoutRatio3 > T.TOTAL_PAYOUT_MAX) {
    return fit("caution", "It has returned much more cash than it earned over the last three years, which usually can't continue.");
  }
  if (f.cyclical) return fit("caution", "Its profits swing with the economic cycle, and buybacks are usually the first thing cut in a downturn.");
  const steady = t.totalPayoutYearsPositive5 === 5 && t.totalPayoutVariation5 !== null && t.totalPayoutVariation5 < T.TOTAL_PAYOUT_STEADY;
  if (steady && f.consistentProfit) {
    return fit("best", "It has returned a steady amount of cash through dividends and buybacks every year, backed by steady profits.");
  }
  if (t.totalPayoutYearsPositive5 !== 5) {
    return fit("caution", "It hasn't returned cash in every one of the last five years, so the starting payout may not be typical.");
  }
  return fit("caution", "Its combined dividends and buybacks have changed a lot from year to year, so the starting payout is uncertain.");
}

// Justified price-to-book: banks and insurers only.
function justifiedPbRule(t) {
  if (!t.isFinancial) return null;
  if (!(t.roeYears >= T.JPB_MIN_ROE_YEARS)) return fit("no", "It needs at least three years of return on equity, and there aren't enough here.");
  if (!(t.roeAvg5 > 0)) return fit("no", "Its average return on equity isn't positive, so the formula has nothing to build on.");
  return fit("best", "Banks and insurers earn a return on their net worth, so linking price-to-book to that return suits them well.");
}

const RULES = {
  pb: (t) => (t.isFinancial
    ? fit("best", "Banks and insurers mostly own money and investments valued close to their real worth, so comparing the price with net worth works well.")
    : null),

  pe: (t, f) => {
    if (f.unprofitable) return fit("no", "It had an operating loss over the last twelve months, so there's no profit to compare the price with.");
    if (t.netProfitableTtm === false) {
      return fit("no", "Its main business made a profit, but one-off items left a net loss over the last twelve months, so a P/E can't be calculated.");
    }
    if (f.cyclical) return fit("caution", "Its profits swing with the economic cycle, so one year's P/E can look unusually high or low.");
    if (t.profitableYears5 < 4) return fit("caution", "It has been profitable in only some of the last five years, so last year's profit may not be typical.");
    if (f.unsteadyMargins) return fit("caution", "Its profit margin has moved a lot over the years, so last year's profit may not be typical.");
    if (f.highGrowth) return fit("caution", "Its sales are growing fast, so last year's profit understates what it may earn soon.");
    return fit("best", t.profitableYears5 === 5
      ? "It has been profitable year after year, so its recent profit is a reasonable base for comparison."
      : "It has been profitable in most recent years, so its recent profit is a reasonable base for comparison.");
  },

  "forward-pe": (t, f) => {
    if (t.isFinancial) return fit("no", "It uses the DCF projection, which isn't used for banks and insurers.");
    if (f.unprofitable && !(t.operatingMarginTtm > 0)) return fit("no", "It has no operating profit yet, so a projection of next year's profit is unlikely to be positive.");
    if (f.cyclical) return fit("caution", "Its profits swing with the economic cycle, so a one-year projection is uncertain.");
    if (f.earlyGrowth || f.highGrowth) return fit("caution", "Its profits are still changing quickly, so a one-year projection is uncertain.");
    if (t.profitableYears5 < 4 || f.unsteadyMargins) return fit("caution", "Its profits have been uneven, so a one-year projection is uncertain.");
    return fit("best", "Its profits have been fairly steady, so projecting one year ahead from them is reasonable.");
  },

  "cycle-pe": (t, f) => {
    if (t.netMarginYears < 7) return fit("no", "It needs about ten years of results to average over a full business cycle, and there aren't enough here.");
    if (!(t.netMarginAvg10 > 0)) return fit("no", "Its average profit margin over the last ten years isn't positive, so there's no typical profit to compare with.");
    if (f.cyclical) return fit("best", "Its profits rise and fall with the economic cycle, so averaging margins over ten years gives a fairer picture than one year.");
    if (t.isFinancial) return fit("caution", "Bank and insurer profits move with credit and claims cycles, so this is a useful cross-check rather than the main guide.");
    if (f.unsteadyMargins) {
      return fit("caution", "Its margins have shifted for reasons other than an economic cycle, so a ten-year average may not describe today's business.");
    }
    return fit("caution", "Its profits are fairly steady, so this gives a similar answer to the trailing P/E and adds little.");
  },

  "ev-ebitda": (t, f) => {
    if (t.isFinancial) return fit("no", "For banks and insurers, debt is part of the business itself, so enterprise value and EBITDA don't mean the same thing.");
    if (!(t.ebitdaTtm > 0)) return fit("no", "Its EBITDA over the last twelve months isn't positive, so there's nothing meaningful to multiply.");
    if (!(t.operatingMarginTtm > 0)) return fit("caution", "Its operating profit isn't positive, so EBITDA is flattered by leaving out wear and tear on its assets.");
    if (f.capitalHeavy) {
      return fit("caution", `It spends about ${pct(t.capexIntensity)} of its revenue on equipment and facilities, a real cost that EBITDA leaves out.`);
    }
    if (f.cyclical) return fit("best", "It ignores differences in debt and accounting, which helps compare companies whose profits swing with the cycle.");
    return fit("best", "It compares the whole business, including debt, with operating profit, which works well for a profitable company like this.");
  },

  "ev-sales": (t, f) => {
    if (t.isFinancial) return fit("no", "For banks and insurers, debt is part of the business itself, so enterprise value doesn't mean the same thing.");
    if (f.earlyGrowth) return fit("best", "With little or no profit yet, sales are the most reliable figure to compare with similar companies.");
    if (f.cyclical) return fit("caution", "Sales swing less than profit over the cycle, but this method ignores how much of each sale becomes profit.");
    if (f.highGrowth) return fit("caution", "It's often used for fast growers, but it ignores profit margins, which this company already has.");
    return fit("caution", "It ignores profit margins, which matter for an established, profitable company like this one.");
  },

  dcf: (t, f) => {
    if (t.isFinancial) return fit("no", "Banks and insurers borrow and lend as their main business, so the cash flow measure this method uses doesn't apply.");
    if (f.unprofitable) return fit("caution", "It isn't profitable yet, so the forecast depends heavily on guesses about when profits will arrive.");
    if (f.cyclical) return fit("caution", "Its cash flow swings with the cycle, so a five-year forecast from one year's results is uncertain.");
    if (f.highGrowth) return fit("caution", "Its sales are growing fast, so the result depends heavily on how long that growth lasts.");
    if (f.unsteadyMargins) return fit("caution", "Its profit margin has moved a lot over the years, so the margin to assume for the future is uncertain.");
    if (f.shortHistory) return shortHistoryFit(t);
    if (f.consistentProfit) return fit("best", "It has steady profits, so projecting its cash flow forward is more dependable than for most companies.");
    return fit("caution", "Its profits have been uneven, so the cash flow forecast is less certain.");
  },

  "reverse-dcf": (t, f) => {
    if (t.isFinancial) return fit("no", "Banks and insurers borrow and lend as their main business, so the cash flow measure this method uses doesn't apply.");
    if (f.earlyGrowth) {
      return fit("best", "It shows what growth the current price assumes, without you having to forecast a fast-changing business yourself.");
    }
    if (f.cyclical) return fit("caution", "Its sales swing with the cycle, so a steady growth rate is a rough way to describe what the price assumes.");
    if (f.highGrowth) {
      return fit("best", "It shows what growth the current price assumes, without you having to forecast a fast-changing business yourself.");
    }
    return fit("best", "It shows what growth the current price assumes, which you can compare with the company's steady track record.");
  },

  ddm: ddmRule,
  "total-payout": totalPayoutRule,
  "justified-pb": justifiedPbRule,
};

function shortHistoryFit(t) {
  return fit("caution", `There are only ${t.historyYears} years of results (for example after a recent spinoff), so long-term trends are uncertain.`);
}

// { method: { label, labelText, reason } } for every method that applies.
export function methodFit(traits) {
  const f = flags(traits);
  const out = {};
  for (const id of FIT_METHODS) {
    let r = RULES[id](traits, f);
    if (!r) continue;
    // Short history, e.g. a recent spinoff: anything needing long trends is caution.
    if (f.shortHistory && NEEDS_HISTORY.has(id) && r.label === "best") {
      r = shortHistoryFit(traits);
    }
    out[id] = { label: r.label, labelText: FIT[r.label], reason: r.reason };
  }
  return out;
}

// Method ids sorted Best fit first, then caution, then doesn't fit; ties keep `ids` order.
export function sortByFit(ids, fitMap) {
  return [...ids].sort((a, b) => (ORDER[fitMap?.[a]?.label] ?? 1) - (ORDER[fitMap?.[b]?.label] ?? 1));
}
