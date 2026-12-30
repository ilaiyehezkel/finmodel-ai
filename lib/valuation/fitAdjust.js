// Fit labels that depend on more than the traits (fit.js): the company's
// industry and cash flow, its peers, and the DCF's own result. Applied when
// a company is loaded (data.js attachChecks), over the trait-based labels.
// Rules are documented in docs/valuation.md; keep the two in sync.
//
// 1. Utilities, REITs and pipeline companies whose capital spending took more
//    than 80% of their operating cash over the last 12 months: DCF and
//    reverse DCF don't fit (compute.js buildingCashDrain), and show no number.
// 2. A DCF that gives no positive value per share with the default
//    assumptions: "Use with caution" (never "Best fit"), with the reason.
// 3. Peer multiples: when the company's operating margin or sales growth is
//    above its peers' 90th percentile or below their 10th, "Best fit" becomes
//    "Use with caution": a typical peer's multiple likely misjudges it.
// 4. A large business spun off or sold in the last 3 years without recast
//    figures for the years before (lib/market/spinoffs.js): the DCF projects
//    from figures that include the business that left, so "Best fit"
//    becomes "Use with caution".
// 6. A large acquisition in the last two years (deals.js): the DCF and the
//    other projections are at most "Use with caution", naming the deal; while
//    under a year of its sales is reported, so are the peer multiples.
// 7. A result with a "Check this result" flag is never "Best fit" (data.js
//    cautionFlagged, compute.js makeResult).
// 8. Partnerships whose owners pay the income tax (partnershipTax.js): the
//    DCF is at most "Use with caution", because it is before that tax.
// 9. Negative free cash flow over the last 12 months (operating cash flow
//    minus capital spending): the DCF is at most "Use with caution", with the
//    amounts. A caution for another reason says both.
// 10. A DCF of more than 3 times the closing price with the default
//    assumptions is never "Best fit". The number doesn't change.
// 11. Debt of 90% or more of the business's value (checkedDcf.js): no
//    number, "Use with caution".
// 5. A good part of the debt pays for loans to customers (financeArms.js:
//    Caterpillar, Ford, Marriott Vacations): the methods that subtract debt
//    go from "Best fit" to "Use with caution", and one already there
//    gives this reason too. Never "Doesn't fit".

import { FIT } from "./fit.js";
import { buildingCashDrain, benchmarkFor, cycleAverages, runDcf, NO_CASH_REASON } from "./compute.js";
import { defaultsFor } from "./assumptions.js";
import { money } from "./wording.js";
import { customerLoans } from "./financeArms.js";
import { SPINOFF_MESSAGE } from "../market/spinoffs.js";
import { activeDeal, dealCaution, dealGap } from "./deals.js";
import { OWNERS_PAY_TAX } from "./partnershipTax.js";
import { isMemoryMaker } from "./memoryMakers.js";
import { STILL_CHECKING, CHECKING_TEXT, BEST_FIT_MAX_RATIO } from "./checkedDcf.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const pct0 = (v) => `${Math.round(v * 100)}%`;
const set = (label, reason) => ({ label, labelText: FIT[label], reason });

export const PEER_FIT_METHODS = ["pe", "forward-pe", "cycle-pe", "ev-ebitda", "ev-sales", "pb"];
const MULTIPLE = { pe: "P/E", "forward-pe": "P/E", "cycle-pe": "P/E", "ev-ebitda": "EV/EBITDA", "ev-sales": "EV/Sales", pb: "price-to-book" };

// Why the default DCF gives no positive value, in plain words.
export function noValueReason(c) {
  const t = c.ttm || {};
  const m = c.m || {};
  const tail = "so with assumptions from its own figures the DCF gives no positive value per share. The result depends heavily on what you assume about the years ahead.";
  if (ok(m.operating_income_ttm) && m.operating_income_ttm < 0) {
    return `It lost ${money(-m.operating_income_ttm)} from operations over the last 12 months, and a forecast from those figures keeps it losing money, ${tail}`;
  }
  if (ok(t.capex) && ok(t.operating_cash_flow) && t.capex > t.operating_cash_flow) {
    return `It spent ${money(t.capex)} on equipment and facilities over the last 12 months, more than the ${money(t.operating_cash_flow)} its operations brought in, and a forecast from those figures carries that spending forward, ${tail}`;
  }
  return `Its projected cash flow doesn't cover its debt, ${tail}`;
}

export function afterForecastReason(c) {
  const t = c.ttm || {};
  const tail = "so with assumptions from its own figures the forecast years' cash flow is negative in total and all of the DCF value comes from the years after them. The result depends heavily on what you assume about the years ahead.";
  if (ok(t.capex) && ok(t.operating_cash_flow) && t.capex > t.operating_cash_flow) {
    return `It spent ${money(t.capex)} on equipment and facilities over the last 12 months, more than the ${money(t.operating_cash_flow)} its operations brought in, ${tail}`;
  }
  return `Its projected cash flow is negative through the forecast years, ${tail.replace(/^so with assumptions from its own figures the forecast years' cash flow is negative in total and /, "so ")}`;
}

// Free cash flow over the last 12 months was negative (Amazon: $168.30B of
// operating cash flow, $215.19B of capital spending), in plain words, or null.
// Capital spending is what was paid, before any money back from property sales
// or incentives, so it can be lower than the company's own figure. Not
// reported counts as none.
export function negativeCashReason(c) {
  const t = c.ttm || {};
  const ocf = t.operating_cash_flow, capex = t.capex > 0 ? t.capex : 0;
  if (!ok(ocf) || !(ocf - capex < 0)) return null;
  const spent = `${money(capex)} on equipment and facilities`;
  const lead = ocf > 0 ? `It spent ${spent} over the last 12 months, more than the ${money(ocf)} its operations brought in`
    : ocf < 0 ? `Its operations used ${money(-ocf)} of cash over the last 12 months${capex ? `, and it spent ${spent}` : ""}`
    : `Its operations brought in no cash over the last 12 months, and it spent ${spent}`;
  return `${lead}, so its free cash flow was ${money(ocf - capex)}. A DCF adds up future cash flow, so the result depends heavily on when, and how far, you assume that turns around.`;
}

// The DCF with default assumptions is more than 3 times the closing price
// (shown, or hidden above 5 times): why it isn't "Best fit", or null.
export function dcfTooHigh(r, price) {
  const base = r?.base ?? r?.flags?.find((f) => f.code === "dcf_far_above_price")?.details?.base;
  if (!(price > 0) || !(base > BEST_FIT_MAX_RATIO * price)) return null;
  return `With assumptions from its own figures the DCF comes out at more than ${BEST_FIT_MAX_RATIO} times the closing price. A gap that large often means something about the company isn't captured by a forecast from its past figures.`;
}

// The company's operating margin or sales growth far outside the peers the
// multiple comes from: above their 90th percentile or below their 10th, and
// at least PEER_OUTLIER_MIN_GAP from their median (in a group of 6 the 10th
// percentile is almost the lowest peer, so a 1-point gap, Costco's 3.9%
// margin against 4.2%, would count). { metric, reason } or null.
export const PEER_OUTLIER_MIN_GAP = 0.05;
const keeps = (v) => (v < 0 ? `It loses ${pct0(-v)} of its revenue at the operating level` : `It keeps ${pct0(v)} of its revenue as operating profit`);
export function peerOutlier(c, methodId) {
  const b = benchmarkFor(c, methodId === "cycle-pe" ? "pe" : methodId);
  const prof = b?.profile;
  if (!prof) return null;
  const m = c.m || {};
  const label = MULTIPLE[methodId];
  const far = (v, p) => Math.abs(v - p.median) >= PEER_OUTLIER_MIN_GAP;
  const margin = prof.operating_margin;
  const own = m.operating_margin;
  if (margin && ok(own) && far(own, margin)) {
    const typical = `compared with an operating margin of ${pct0(margin.median)} for the typical company its price is compared with`;
    if (own > margin.p90) return { metric: "operating_margin", reason: `${keeps(own)}, ${typical}, so a typical peer's ${label} is a poor match for it.` };
    if (own < margin.p10) return { metric: "operating_margin", reason: `${keeps(own)}, ${typical}, so a typical peer's ${label} likely overstates it.` };
  }
  const growth = prof.revenue_growth;
  const g = m.revenue_growth;
  if (growth && ok(g) && far(g, growth)) {
    const typical = `compared with ${pct0(growth.median)} for the typical company its price is compared with`;
    if (g > growth.p90) return { metric: "revenue_growth", reason: `Its sales grew ${pct0(g)} last year, ${typical}, so a typical peer's ${label} is a poor match for it.` };
    if (g < growth.p10) return { metric: "revenue_growth", reason: `Its sales ${g < 0 ? `fell ${pct0(-g)}` : `grew ${pct0(g)}`} last year, ${typical}, so a typical peer's ${label} likely overstates it.` };
  }
  return null;
}

// The methods that subtract debt, and why they are less exact when a good
// part of it pays for loans to customers.
export const DEBT_METHODS = ["dcf", "reverse-dcf", "ev-ebitda", "ev-sales"];
const longDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
export function customerLoanReason(x) {
  const tail = "All of it is subtracted as debt here, but what customers owe the company isn't added back, so this method can be further off than usual.";
  if (!x.debt) return `Part of its debt pays for ${x.what}. ${tail}`;
  return `${money(x.debt)} of its debt${x.asOf ? ` (${longDate(x.asOf)})` : ""} pays for ${x.what}. ${tail}`;
}

// The final labels: `base` is the trait and peer-group fit (data.js).
export function adjustFit(c, base) {
  if (!base) return base;
  const out = { ...base };
  const drain = buildingCashDrain(c);
  let explained = null; // a reason that already says why cash flow is negative
  if (drain) {
    for (const id of ["dcf", "reverse-dcf"]) if (out[id]) out[id] = set("no", drain.reason);
  } else if (out.dcf && out.dcf.label !== "no" && c.price > 0) {
    let r = null;
    try { r = runDcf(c, { ...defaultsFor("dcf", c), source: "history" }); } catch { r = null; }
    const checking = STILL_CHECKING.has(Number(c.cik));
    const far = dcfTooHigh(r, c.price);
    if (checking) out.dcf = set("caution", CHECKING_TEXT);
    else if (r?.debtTakesValue) out.dcf = set("caution", "Its debt takes nearly all of the value of the business, so a small change in the forecast would double the value of its shares or wipe it out.");
    // Far above the price: the label changes, never the number.
    else if (far && out.dcf.label === "best") out.dcf = set("caution", far);
    else if (r?.unavailable && r.reason === NO_CASH_REASON) out.dcf = set("caution", (explained = noValueReason(c)));
    // A value only from after the forecast: the forecast years' cash flow
    // is negative in total (Oracle, building data centres).
    else if (!r?.unavailable && r?.extra?.terminalShare > 1) out.dcf = set("caution", (explained = afterForecastReason(c)));
  }
  const spin = c.traits?.spinOff;
  if (spin && !spin.recast && out.dcf && out.dcf.label !== "no" && out.dcf.label !== "caution") {
    out.dcf = set("caution", `${SPINOFF_MESSAGE} The DCF projects from those figures.`);
  }
  const deal = activeDeal(c);
  if (deal) {
    const why = dealGap(c) ?? dealCaution(c);
    for (const id of ["dcf", "reverse-dcf", "forward-pe", ...(deal.partial ? ["pe", "ev-ebitda", "ev-sales"] : [])]) {
      if (out[id] && out[id].label !== "no") out[id] = set("caution", why);
    }
  }
  if (isMemoryMaker(c) && !cycleAverages(c)) {
    for (const id of ["dcf", "reverse-dcf", "forward-pe"]) if (out[id] && out[id].label !== "no") out[id] = set("caution", "It makes memory chips, whose profits swing between losses and records, and there are too few years of results to average a full cycle.");
  }
  const negative = negativeCashReason(c);
  if (negative && out.dcf && out.dcf.label !== "no" && !(explained && out.dcf.reason === explained && /^It (spent|lost) /.test(explained))) {
    out.dcf = set("caution", `${out.dcf.label === "caution" && out.dcf.reason ? `${out.dcf.reason} ` : ""}${negative}`);
  }
  if (c.ownersPayTax && out.dcf && out.dcf.label !== "no") {
    out.dcf = set("caution", `${OWNERS_PAY_TAX}${out.dcf.label === "caution" && out.dcf.reason ? ` ${out.dcf.reason}` : ""}`);
  }
  for (const id of PEER_FIT_METHODS) {
    if (out[id]?.label !== "best") continue;
    const o = peerOutlier(c, id);
    if (o) out[id] = set("caution", o.reason);
  }
  const loans = customerLoans(c);
  if (loans) {
    const why = customerLoanReason(loans);
    for (const id of DEBT_METHODS) {
      if (out[id]?.label === "best") out[id] = set("caution", why);
      // Already "Use with caution" for another reason: both are said.
      else if (out[id]?.label === "caution") out[id] = set("caution", `${out[id].reason ? `${out[id].reason} ` : ""}${why}`);
    }
  }
  return out;
}
