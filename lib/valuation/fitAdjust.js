// Fit labels that depend on more than the traits (fit.js): the company's
// industry and cash flow, its peers, and the DCF's own result. Applied when
// a company is loaded (data.js attachChecks), over the trait-based labels.
// Rules are documented in docs/valuation.md; keep the two in sync.
//
// 1. Regulated utilities and REITs whose capital spending was larger than
//    their operating cash over the last 12 months: DCF and reverse DCF
//    don't fit (compute.js buildingCashDrain), and show no number.
// 2. A DCF that gives no positive value per share with the default
//    assumptions: "Use with caution" (never "Best fit"), with the reason.
// 3. Peer multiples: when the company's operating margin or sales growth is
//    above its peers' 90th percentile or below their 10th, "Best fit" becomes
//    "Use with caution": a typical peer's multiple likely misjudges it.
// 4. A large business spun off or sold in the last 3 years without recast
//    figures for the years before (lib/market/spinoffs.js): the DCF projects
//    from figures that include the business that left, so "Best fit"
//    becomes "Use with caution".

import { FIT } from "./fit.js";
import { buildingCashDrain, benchmarkFor, runDcf, NO_CASH_REASON } from "./compute.js";
import { defaultsFor } from "./assumptions.js";
import { money } from "./wording.js";
import { SPINOFF_MESSAGE } from "../market/spinoffs.js";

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
    const typical = `compared with an operating margin of ${pct0(margin.median)} for the typical similar company`;
    if (own > margin.p90) return { metric: "operating_margin", reason: `${keeps(own)}, ${typical}, so a typical peer's ${label} likely understates it.` };
    if (own < margin.p10) return { metric: "operating_margin", reason: `${keeps(own)}, ${typical}, so a typical peer's ${label} likely overstates it.` };
  }
  const growth = prof.revenue_growth;
  const g = m.revenue_growth;
  if (growth && ok(g) && far(g, growth)) {
    const typical = `compared with ${pct0(growth.median)} for the typical similar company`;
    if (g > growth.p90) return { metric: "revenue_growth", reason: `Its sales grew ${pct0(g)} last year, ${typical}, so a typical peer's ${label} likely understates it.` };
    if (g < growth.p10) return { metric: "revenue_growth", reason: `Its sales ${g < 0 ? `fell ${pct0(-g)}` : `grew ${pct0(g)}`} last year, ${typical}, so a typical peer's ${label} likely overstates it.` };
  }
  return null;
}

// The final labels: `base` is the trait and peer-group fit (data.js).
export function adjustFit(c, base) {
  if (!base) return base;
  const out = { ...base };
  const drain = buildingCashDrain(c);
  if (drain) {
    for (const id of ["dcf", "reverse-dcf"]) if (out[id]) out[id] = set("no", drain.reason);
  } else if (out.dcf && out.dcf.label !== "no" && c.price > 0) {
    let r = null;
    try { r = runDcf(c, { ...defaultsFor("dcf", c), source: "history" }); } catch { r = null; }
    if (r?.unavailable && r.reason === NO_CASH_REASON) out.dcf = set("caution", noValueReason(c));
    // A value only from after the forecast: the forecast years' cash flow
    // is negative in total (Oracle, building data centres).
    else if (!r?.unavailable && r?.extra?.terminalShare > 1) out.dcf = set("caution", afterForecastReason(c));
  }
  const spin = c.traits?.spinOff;
  if (spin && !spin.recast && out.dcf && out.dcf.label !== "no" && out.dcf.label !== "caution") {
    out.dcf = set("caution", `${SPINOFF_MESSAGE} The DCF projects from those figures.`);
  }
  for (const id of PEER_FIT_METHODS) {
    if (out[id]?.label !== "best") continue;
    const o = peerOutlier(c, id);
    if (o) out[id] = set("caution", o.reason);
  }
  return out;
}
