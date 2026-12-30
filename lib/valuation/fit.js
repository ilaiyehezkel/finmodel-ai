// Method fit: which valuation methods suit a company's numbers.
//
// Every method gets one label (Best fit, Use with caution, Doesn't fit) and
// a one-sentence reason, from fixed rules over measured traits (traits.js).
// No AI. This is about which methods suit the numbers, nothing more.
// Rules are documented in docs/valuation.md; keep the two in sync.

import { flags, T, profitKnown5, lossYears5 } from "./traits.js";
import { money, price } from "./wording.js";

export const FIT = { best: "Best fit", caution: "Use with caution", no: "Doesn't fit" };
const ORDER = { best: 0, caution: 1, no: 2 };

const pct = (v) => `${Math.round(v * 100)}%`;
const fit = (label, reason) => ({ label, reason });
const NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const num = (n) => NUM[n] ?? String(n);

// Why earlier years have no figures, when the reason is known.
const missingWhy = (t) => (t.spinOff?.recast ? " (earlier years still include the business it separated, so they aren't used)" : "");

// "It made a loss in two of the last five years", or, with years missing,
// "There are yearly profit figures for four of the last five years, and it made a loss in two of them".
function lossText(t) {
  const known = profitKnown5(t);
  const l = num(lossYears5(t));
  return known >= 5 ? `It made a loss in ${l} of the last five years`
    : `There are yearly profit figures for ${num(known)} of the last five years, and it made a loss in ${l} of them`;
}

// Too few years with profit figures to judge: said plainly, never as
// losses. `what`: "tell whether last year's profit is typical."
function fewProfitYears(t, what) {
  const known = profitKnown5(t);
  if (known === 0) return `There are no yearly profit figures for the last five years, which leaves no record to ${what}`;
  const p = t.profitableYears5;
  const record = p === known
    ? (known === 1 ? "It was profitable in that year" : known === 2 ? "It was profitable in both" : `It was profitable in all ${num(known)}`)
    : `It was profitable in ${num(p)} of them`;
  return `There are yearly profit figures for only ${num(known)} of the last five years${missingWhy(t)}. ${record}, but that's too few years to ${what}`;
}

// Methods that lean on long trends, which a short history can't support.
const NEEDS_HISTORY = new Set(["dcf", "reverse-dcf", "ddm", "total-payout", "cycle-pe", "forward-pe"]);

export const FIT_METHODS = ["dcf", "reverse-dcf", "pe", "forward-pe", "ev-ebitda", "ev-sales", "ddm", "total-payout", "cycle-pe", "pb", "justified-pb"];

export const BUYBACK_REASON = "Returns most of its cash through buybacks, which a dividend model misses.";

// Best fit only when dividends are at least 60% of the cash returned to
// shareholders (dividends + buybacks) over the last 3 years; otherwise the
// dividend model misses most of what shareholders receive.
function ddmRule(t, f) {
  const r = ddmChecks(t, f);
  if (t.midstreamCash && !r.midstream && r.label !== "no") return fit(r.label, `${r.reason} ${midstreamNumbers(t)}`);
  return fit(r.label, r.reason + supplementalText(t));
}
function ddmChecks(t, f) {
  const r = ddmBaseRule(t, f);
  const cash = t.midstreamCash;
  // Pipelines: more paid out than net income, but not more than the cash the
  // business brought in. All capital spending includes new pipelines, which
  // are paid for with borrowing and new shares as well as cash, so spending
  // more than what's left isn't by itself a dividend out of reach. Never
  // above "Use with caution" on cash alone.
  if (cash && cash.coveredTtm !== null && r.label === "no" && t.dividendYearsPaid3 >= 3 && (t.dividendsExceedProfit || t.payoutRatio >= T.MAX_PAYOUT)) {
    return cash.coveredTtm || cash.operatingCoversTtm ? midstreamFit("caution", t) : midstreamFit("no", t);
  }
  // REITs: funds from operations doesn't cover the dividends. When the cash
  // its operations brought in does, the dividend isn't out of reach, but
  // never above "Use with caution" on cash alone.
  if (t.reitCash && r.label === "no" && t.dividendYearsPaid3 >= 3 && (t.dividendsExceedProfit || t.payoutRatio >= T.MAX_PAYOUT)) {
    if (t.dividendsTtm < STOPPED_SHARE * t.dividendsPeak3) {
      return fit("no", `It has all but stopped paying dividends: ${money(t.dividendsTtm)} over the last 12 months, against up to ${money(t.dividendsPeak3)} a year in the last three fiscal years.`);
    }
    return t.reitCash.coversTtm ? fit("caution", reitCashText(t)) : fit("no", `${r.reason} ${reitCashShort(t)}`);
  }
  if (r.label !== "best") return r;
  if (cash && (cash.coveredTtm === false || cash.covered3y === false || t.dividendsExceedProfit3y)) return midstreamFit("caution", t);
  if (t.waivedDividends) return fit("caution", waivedReason(t.waivedDividends));
  if (t.dividendsExceedProfit3y) return fit("caution", `${paidOverProfit3(t)}, so today's dividend may not last.`);
  if (t.dividendShareOfReturns3y !== null && t.dividendShareOfReturns3y !== undefined
      && t.dividendShareOfReturns3y < T.DIVIDEND_SHARE_BEST) {
    return fit("caution", BUYBACK_REASON);
  }
  return fit("best", r.reason + coveredByMeasure(t));
}

// A pipeline's dividends against the cash left after capital spending and
// against net income, with what each comparison shows.
const midstreamFit = (label, t) => ({ ...fit(label, midstreamText(t)), midstream: true });
function midstreamNumbers(t) {
  const c = t.midstreamCash;
  const cash = (v, ocf) => {
    const left = v > 0 ? `${money(v)} left after capital spending` : `a shortfall of ${money(-v)} after capital spending`;
    return typeof ocf === "number" ? `${ocf > 0 ? money(ocf) : `minus ${money(-ocf)}`} of operating cash flow, ${left}` : v > 0 ? `${money(v)} of cash after capital spending` : `a cash shortfall of ${money(-v)} after capital spending`;
  };
  const profit = (v) => (typeof v !== "number" ? "" : v > 0 ? ` and ${money(v)} of profit` : ` and a loss of ${money(-v)}`);
  const parts = [];
  if (c.cashTtm !== null) parts.push(`Over the last 12 months it paid ${money(c.dividendsTtm)} in dividends, against ${cash(c.cashTtm, c.operatingCashTtm)}${profit(t.profitTtm)}.`);
  if (c.cash3y !== null) parts.push(`Over the last three years it paid ${money(c.dividends3y)} in dividends, against ${cash(c.cash3y, c.operatingCash3y)}${profit(t.netIncome3y)}.`);
  return "Its dividends are compared with the cash its business brought in minus capital spending (building and maintaining its assets), as well as with profit, because pipelines wear out slowly and depreciation makes profit understate the cash available. " + parts.join(" ");
}
export const MIDSTREAM_BUILDING = "Its operations bring in enough cash to cover the dividend, but not the dividend and its new building projects together, so it relies on borrowing or selling shares for the rest.";
function midstreamText(t) {
  const c = t.midstreamCash;
  const end = c.coveredTtm === false && c.operatingCoversTtm ? MIDSTREAM_BUILDING
    : c.operatingCoversTtm === false ? "Its operations didn't bring in enough cash to cover the dividends over the last 12 months, even before capital spending."
    : c.coveredTtm === false && c.covered3y === false ? "That cash didn't cover the dividends in either period, so they may depend on borrowing or on spending less."
    : c.coveredTtm === false || c.covered3y === false ? `That cash didn't cover the dividends over the last ${c.coveredTtm === false ? "12 months" : "three years"}, so they may depend on borrowing or on spending less.`
    : "That cash covered the dividends but profit didn't always, so today's dividend needs care as a starting point.";
  return `${midstreamNumbers(t)} ${end}`;
}

// Dividends under this share of the most paid in any of the last three
// fiscal years have all but stopped (Hudson Pacific: $0.6M against $55M).
export const STOPPED_SHARE = 0.1;

// A REIT's dividends against its funds from operations and its operating
// cash flow over the last 12 months.
const takenOff = (c) => {
  const parts = [c.preferred > 0 && "preferred shares", (c.unitsTakenOff || c.others > 0) && "partnership units and minority owners"].filter(Boolean);
  return parts.length ? ` (after what goes to ${parts.join(", ")})` : "";
};
function reitCashText(t) {
  const ffo = t.profitTtm > 0 ? `${money(t.profitTtm)} of funds from operations` : `funds from operations of minus ${money(-t.profitTtm)}`;
  const how = typeof t.profitPartsTtm?.reported === "number" ? reportedHow([t.profitPartsTtm]) : " (our estimate)";
  return `Its funds from operations, the usual profit measure for property companies, doesn't cover the dividend, but the cash its operations bring in does. `
    + `Over the last 12 months it paid ${money(t.dividendsTtm)} in dividends, against ${ffo}${how} and ${money(t.reitCash.cashTtm)} of operating cash flow${takenOff(t.reitCash)}. `
    + "That cash also has to pay for upkeep of its properties, so today's dividend needs care as a starting point.";
}
function reitCashShort(t) {
  const c = t.reitCash;
  return `Its operations didn't bring in enough cash to cover them either: ${c.cashTtm > 0 ? money(c.cashTtm) : `minus ${money(-c.cashTtm)}`} of operating cash flow${takenOff(c)}.`;
}

const TIMES = { 2: "twice", 3: "three times", 4: "four times", 5: "five times", 6: "six times", 7: "seven times", 8: "eight times", 9: "nine times", 10: "ten times" };
const timesText = (x) => (x < 1.75 ? `${Math.round(x * 10) / 10} times` : TIMES[Math.round(x)] ?? `${Math.round(x)} times`);
const shareText = (s) => (s < 0.15 ? "under a sixth" : s < 0.3 ? "about a fifth" : s < 0.4 ? "about a third" : s < 0.6 ? "about half" : s < 0.7 ? "about two thirds" : "about three quarters");

// The dividend per share is more than the profit per share, but only some
// shares receive it (traits.waivedDividends).
function waivedReason(w) {
  return `Its dividend per share (${price(w.dividendPerShare)}) is ${timesText(w.dividendPerShare / w.earningsPerShare)} its profit per share (${price(w.earningsPerShare)}). `
    + `Only ${shareText(w.paidShare)} of its shares received it: it paid ${money(w.paid)} in dividends against ${money(w.netIncome)} of profit. `
    + "That usually means a large holder, such as a parent company, gives up its dividends. The dividend per share this method starts from depends on that continuing.";
}

// The profit measure a REIT's or BDC's dividends are compared with, in
// plain words; null for net income. Over three years from
// traits.profitMeasure3y and profitParts3y; with `{ ttm: true }`, the last
// 12 months' (payoutMeasure, profitPartsTtm).
export const FFO_FORMULA = "net income plus real estate depreciation, amortization and write-downs, minus gains on property sales";
// The same, naming preferred dividends when they were taken off.
const formulaText = (parts) => (parts.some((p) => p?.preferred > 0) ? FFO_FORMULA.replace("net income", "net income after preferred dividends") : FFO_FORMULA);
const yearList = (ys) => (ys.length <= 1 ? ys.join("") : `${ys.slice(0, -1).join(", ")} and ${ys[ys.length - 1]}`);
export const CASH_FLOW_TEXT = "operating cash flow (the cash its business brought in), used instead of funds from operations because its funds from operations is more than 1.5 times that cash, which can mean a one-time gain is included";
// A reported figure, and whether the part for partnership units and other
// shares was taken off to match dividends paid on common shares only.
const reportedHow = (parts) => (parts.some((p) => p.unitsTakenOff) ? " as the company reports it (counting only the shares that received these dividends)" : " as the company reports it");
export function profitMeasureText(t, { ttm = false } = {}) {
  const measure = ttm ? t.payoutMeasure : t.profitMeasure3y;
  if (measure === "ocf") return CASH_FLOW_TEXT;
  if (measure === "nii") {
    return "net investment income (interest and dividends earned, less expenses), the income business development companies pay their dividends from";
  }
  if (measure !== "ffo") return null;
  let how;
  if (ttm) {
    how = typeof t.profitPartsTtm?.reported === "number" ? reportedHow([t.profitPartsTtm]) : ` (our estimate: ${formulaText([t.profitPartsTtm])})`;
  } else {
    const parts = t.profitParts3y || [];
    const own = parts.filter((p) => typeof p.reported === "number").map((p) => p.fiscal_year);
    how = !own.length ? ` (our estimate: ${formulaText(parts)})`
      : own.length === parts.length ? reportedHow(parts)
      : ` (the company's own figure for ${yearList(own)}; our estimate for ${yearList(parts.filter((p) => typeof p.reported !== "number").map((p) => p.fiscal_year))}: ${formulaText(parts)})`;
  }
  return `funds from operations${how}, the usual profit measure for property companies`;
}
const MEASURE_SHORT = { ffo: "funds from operations", nii: "net investment income", ocf: "operating cash flow" };
// "profit", or the REIT's or BDC's measure ("funds from operations").
const profitWord = (t) => MEASURE_SHORT[t.payoutMeasure] ?? "profit";

// "Over the last three years it paid $3.01B in dividends, more than it earned ($2.07B of profit)"
// For a REIT or BDC the sentence names its measure first.
function paidOverProfit3(t) {
  const kind = t.profitMeasure3y === "nii" && t.supplementalDividends3y > 0 ? "in regular dividends" : "in dividends";
  const what = t.dividendsPaid3ySource === "paid" ? kind : `${kind} (dividends per share × shares where the cash paid isn't reported)`;
  const measure = profitMeasureText(t);
  if (measure) {
    const short = MEASURE_SHORT[t.profitMeasure3y];
    const profit = t.netIncome3y > 0 ? `its ${money(t.netIncome3y)} of ${short}` : `its ${short}, which was a combined shortfall of ${money(-t.netIncome3y)}`;
    return `Its dividends are compared with ${measure}. Over the last three years it paid ${money(t.dividendsPaid3y)} ${what}, more than ${profit}`;
  }
  const profit = t.netIncome3y > 0 ? `${money(t.netIncome3y)} of profit` : `a combined loss of ${money(-t.netIncome3y)}`;
  return `Over the last three years it paid ${money(t.dividendsPaid3y)} ${what}, more than it earned (${profit})`;
}

// A BDC's supplemental and special dividends, in plain words: what was
// left out of the comparison and why. "" when there were none, or the
// filings don't separate them.
export function supplementalText(t) {
  const why = "They come from gains on its investments or income above the regular rate and change from year to year, so they're treated like special dividends";
  if (t.supplementalDividendsTtm > 0 && t.dividendsTtm > 0) {
    return ` Over the last 12 months it also paid ${money(t.supplementalDividendsTtm)} in supplemental or special dividends on top of its regular ${money(t.dividendsTtm)}. ${why}: only the regular dividend is compared with net investment income and used as the starting dividend.`;
  }
  if (t.supplementalDividends3y > 0) {
    return ` Over the last three years it also paid ${money(t.supplementalDividends3y)} in supplemental or special dividends on top of its regular dividends. ${why}: only the regular dividends are compared with net investment income.`;
  }
  return "";
}

// For a REIT or BDC that passed the three-year check: which measure, and
// the figures. "" otherwise.
function coveredByMeasure(t) {
  const measure = profitMeasureText(t);
  if (!measure || !(t.dividendsPaid3y > 0) || typeof t.netIncome3y !== "number" || t.dividendsExceedProfit3y) return "";
  const kind = t.profitMeasure3y === "nii" && t.supplementalDividends3y > 0 ? " in regular dividends" : "";
  return ` Its dividends are compared with ${measure}: over the last three years it paid ${money(t.dividendsPaid3y)}${kind} against ${money(t.netIncome3y)}.`;
}

function ddmBaseRule(t, f) {
  if (t.dividendYearsPaid3 < 3) {
    const known = t.dividendYearsKnown3 ?? 3;
    if (known === 0) return fit("no", "There are no yearly figures for the last three years, so there's no dividend record to build on.");
    const few = `There are yearly figures for only ${num(known)} of the last three years${missingWhy(t)}`;
    if (t.dividendYearsPaid3 === 0) {
      return fit("no", known === 3
        ? "It hasn't paid dividends in the last three years, and this method values a company only by its dividends."
        : `${few}, and it paid no dividends in ${known === 1 ? "that year" : known === 2 ? "either" : "them"}; this method values a company only by its dividends.`);
    }
    if (known < 3 && t.dividendYearsPaid3 === known) return fit("no", `${few}, too few to show a steady dividend.`);
    return fit("no", known === 3
      ? "It hasn't paid dividends in each of the last three years, so there's no steady dividend to build on."
      : `${few}, and it paid dividends in only ${num(t.dividendYearsPaid3)} of them, so there's no steady dividend to build on.`);
  }
  if (t.dividendsExceedProfit || t.payoutRatio >= T.MAX_PAYOUT) {
    const measure = profitMeasureText(t, { ttm: true });
    if (measure && t.dividendsTtm > 0 && typeof t.profitTtm === "number") {
      const short = MEASURE_SHORT[t.payoutMeasure];
      const profit = t.profitTtm > 0 ? `its ${money(t.profitTtm)} of ${short}` : `its ${short}, which was a shortfall of ${money(-t.profitTtm)}`;
      const what = t.supplementalDividendsTtm > 0 ? "in regular dividends" : "in dividends";
      return fit("no", `Its dividends are compared with ${measure}. Over the last 12 months it paid ${money(t.dividendsTtm)} ${what}, more than ${profit}, so today's dividend may not be a reliable starting point.`);
    }
    return fit("no", "It's paying out more in dividends than it earns, so today's dividend may not be a reliable starting point.");
  }
  if (t.dividendBasis === "mixed") return fit("no", MIXED_DIVIDENDS);
  if (t.payoutRatio === null) return fit("no", `Its payout ratio (dividends as a share of ${profitWord(t)}) can't be measured from the latest figures.`);
  if (t.payoutRatio < T.MIN_PAYOUT) {
    // Only blame buybacks when they are most of what shareholders received.
    if (t.dividendShareOfReturns3y > 0.5) return fit("no", `It pays out only ${pct(t.payoutRatio)} of its ${profitWord(t)} as dividends, so dividends leave out most of what the business earns.`);
    return fit("no", `It pays out only ${pct(t.payoutRatio)} of its ${profitWord(t)} as dividends, so most of the value reaching shareholders comes through buybacks (the company repurchasing its own shares), which this method leaves out.`);
  }
  if (t.isFinancial && t.profitMeasure3y === "nii") return fit("best", "Business development companies must pay out most of their income as dividends to avoid corporate tax, so their dividends are a common way to value them.");
  if (t.isFinancial) return fit("best", "Banks and insurers return much of their profit as dividends, and their dividends are a common way to value them.");
  if (f.matureDividend) {
    const paid = t.dividendYearsPaid10, known = t.dividendYearsKnown10 ?? paid;
    const record = paid === known ? `every year for the last ${num(known)} years` : `in ${num(paid)} of the last ${num(known)} years`;
    const payout = t.payoutMeasure in MEASURE_SHORT ? `${pct(t.payoutRatio)} of its ${profitWord(t)} paid out` : `a ${pct(t.payoutRatio)} payout`;
    return fit("best", `It has paid a dividend ${record}, with ${payout} and steady profits, which is what this method needs.`);
  }
  if (f.cyclical) {
    return fit("caution", t.dividendCuts10 === 0 && t.dividendYearsPaid10 >= 10
      ? "It has paid a steady dividend, but its profits swing with the economic cycle, so future dividend growth is harder to judge."
      : "It pays dividends, but its profits swing with the economic cycle, and dividends can be cut in downturns.");
  }
  if (t.payoutRatio < T.LOW_PAYOUT) {
    return fit("caution", `It pays out only ${pct(t.payoutRatio)} of its ${profitWord(t)} as dividends, so dividends show only a small part of what the business earns.`);
  }
  return fit("caution", "It pays dividends, but its record isn't long or steady enough for this method to be the main guide.");
}

export const MIXED_DIVIDENDS = "Its payout can't be measured: its filings don't separate the dividends on its common shares from those on its preferred shares, and its profit here is what's left for common shares only.";

// Total payout model: dividends plus net buybacks.
function totalPayoutRule(t, f) {
  if (!t.buybacksReported) {
    return fit("no", "Its filings don't report buybacks or share sales, so there's no combined payout to build on; the dividend discount model covers its dividends.");
  }
  if (t.dividendBasis === "mixed") return fit("no", MIXED_DIVIDENDS);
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
  if (steady && f.consistentProfit && t.midstreamCash && (t.dividendsExceedProfit3y || t.midstreamCash.covered3y === false || t.midstreamCash.coveredTtm === false)) {
    return fit("caution", midstreamText(t));
  }
  if (steady && f.consistentProfit && t.dividendsExceedProfit3y) {
    return fit("caution", `${paidOverProfit3(t)}, so the dividends in the starting payout may not last.`);
  }
  if (steady && f.consistentProfit) {
    return fit("best", "It has returned a steady amount of cash through dividends and buybacks every year, backed by steady profits." + coveredByMeasure(t));
  }
  if (t.totalPayoutYearsPositive5 === null || t.totalPayoutYearsPositive5 === undefined) {
    return fit("caution", "There aren't figures for each of the last five years, so it's hard to tell whether the starting payout is typical.");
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
  if (!(t.roeAvg5 > 0)) return fit("no", "Its average return on equity isn't positive, so the model has nothing to build on.");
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
    // Missing years are unknown, never losses.
    if (lossYears5(t) >= 2) return fit("caution", `${lossText(t)}, so last year's profit may not be typical.`);
    if (profitKnown5(t) < 4) return fit("caution", fewProfitYears(t, "tell whether last year's profit is typical."));
    if (f.unsteadyMargins) return fit("caution", "Its profit margin has moved a lot over the years, so last year's profit may not be typical.");
    if (f.highGrowth) return fit("caution", "Its sales are growing fast, so last year's profit understates what it may earn soon.");
    const known = profitKnown5(t);
    return fit("best", t.profitableYears5 === 5
      ? "It has been profitable year after year, so its recent profit is a reasonable base for comparison."
      : `It was profitable in ${num(t.profitableYears5)} of the last five years${known < 5 ? ` (${num(5 - known)} without figures)` : ""}, so its recent profit is a reasonable base for comparison.`);
  },

  "forward-pe": (t, f) => {
    if (t.isFinancial) return fit("no", "It uses the DCF projection, which isn't used for banks and insurers.");
    if (f.unprofitable && !(t.operatingMarginTtm > 0)) return fit("no", "It has no operating profit yet, so a projection of next year's profit is unlikely to be positive.");
    if (f.cyclical) return fit("caution", "Its profits swing with the economic cycle, so a one-year projection is uncertain.");
    if (f.earlyGrowth || f.highGrowth) return fit("caution", "Its profits are still changing quickly, so a one-year projection is uncertain.");
    if (lossYears5(t) >= 2) return fit("caution", `${lossText(t)}, so a one-year projection is uncertain.`);
    if (profitKnown5(t) < 4) return fit("caution", fewProfitYears(t, "judge how steady its profits are, so a one-year projection is uncertain."));
    if (f.unsteadyMargins) return fit("caution", "Its profit margin has moved a lot over the years, so a one-year projection is uncertain.");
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
    return fit("caution", "Its profits are fairly steady, so averaging many years matters less than for a company whose profits swing.");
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
    if (lossYears5(t) > 0) return fit("caution", `${lossText(t)}, so the cash flow forecast is less certain.`);
    if (profitKnown5(t) < 5) return fit("caution", fewProfitYears(t, "judge how steady its profits are, so the cash flow forecast is less certain."));
    return fit("caution", "Its profit over the last twelve months isn't available, so the cash flow forecast is less certain.");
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
    return fit("best", "It shows what growth the current price assumes, which you can compare with how fast the company has actually grown.");
  },

  ddm: ddmRule,
  "total-payout": totalPayoutRule,
  "justified-pb": justifiedPbRule,
};

function shortHistoryFit(t) {
  const n = t.historyYears;
  if (!n) return fit("caution", "There are no yearly results available, so long-term trends can't be judged.");
  const what = t.spinOff?.recast
    ? `There are only ${num(n)} years of figures for the business as it is now (earlier years still include the business it separated)`
    : t.missingYears10 > 0
      ? `Figures are available for only ${num(n)} of the last ten years`
      : `There are only ${num(n)} ${n === 1 ? "year" : "years"} of results`;
  return fit("caution", `${what}, so long-term trends are uncertain.`);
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
