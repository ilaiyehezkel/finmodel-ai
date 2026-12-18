// Plain-language pieces for the Valuation page: "What this means", the
// 10-year growth the price implies, and the sensitivity grid. Pure, code only.

import { computeSensitivity } from "../dcf.js";
import { solveImpliedGrowth, dcfBase, fcfMargin, methodAvailability } from "./compute.js";
import { defaultsFor } from "./assumptions.js";
import { validateAssumptions } from "../dcf.js";
import { position, price, pct } from "./wording.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export const IMPLIED_YEARS = 10;

// The yearly revenue growth, held for 10 years, at which a discounted cash
// flow value equals today's price. Uses the company's history defaults (no
// AI), or the given assumptions. null when it can't be worked out.
export function impliedGrowth10(c, assumptions = null) {
  if (!c || !ok(c.price) || c.price <= 0) return null;
  if (!methodAvailability(c, "reverse-dcf").ok) return null;
  let a;
  try {
    a = validateAssumptions({ ...(assumptions || defaultsFor("dcf", c).assumptions), ...dcfBase(c) });
  } catch { return null; }
  if (!(fcfMargin(a) > 0)) return null;
  const { growth, bound } = solveImpliedGrowth(a, c.price, { years: IMPLIED_YEARS });
  if (growth === null) return null;
  return { growth, bound, wacc: a.wacc, terminalGrowth: a.terminalGrowth };
}

export function impliedGrowthLine(g) {
  if (!g) return null;
  const v = pct(g.growth);
  return g.bound === "above" ? `The current price assumes more than ${v} yearly growth for ${IMPLIED_YEARS} years.`
    : g.bound === "below" ? `The current price assumes less than ${v} yearly growth for ${IMPLIED_YEARS} years.`
    : `The current price assumes about ${v} yearly growth for ${IMPLIED_YEARS} years.`;
}

export function impliedGrowthTip(g) {
  if (!g) return "";
  return `A reverse discounted cash flow: instead of guessing growth to get a value, it starts from today's price and finds the revenue growth rate, held for ${IMPLIED_YEARS} years, that makes the company's future cash flows worth exactly that price. It uses the company's own margins and capital spending, a ${pct(g.wacc)} discount rate, and ${pct(g.terminalGrowth)} growth after year ${IMPLIED_YEARS}. Compare it with how fast the company has actually grown. It's what the price implies, not a forecast.`;
}

const HOW = {
  comparison: "The range comes from the prices of similar companies. It takes how many times their profit (or sales) investors pay for them, leaves out the highest and lowest quarter, and applies the rest to this company's own figures.",
  dcf: "The range comes from estimating the cash the company will make in future years and working out what that cash is worth today. It moves most with the discount rate and long-term growth (see Sensitivity).",
  dividend: "The range comes from the cash the company will pay its shareholders in future years, worked out in today's money. It moves most with the return shareholders expect and long-term growth (see Sensitivity).",
  book: "The range comes from the company's book value (what it owns minus what it owes) and how much it earns on that compared with what shareholders expect (see Sensitivity).",
};
const HOW_BY_METHOD = {
  pe: "comparison", "ev-ebitda": "comparison", "ev-sales": "comparison", pb: "comparison", "cycle-pe": "comparison", "forward-pe": "comparison",
  dcf: "dcf", ddm: "dividend", "total-payout": "dividend", "justified-pb": "book",
};

// Two or three plain sentences under the range. Neutral: says where the
// price sits and what the range rests on, never what to do about it.
export function meaningSentences(result) {
  if (!result || result.unavailable) return [];
  if (result.kind === "growth") {
    return [result.summary, "If the company grows faster than that, the price would look low next to its cash. If it grows slower, the price would look high.", "It rests on the margin and spending assumptions in the Assumptions tab."].filter(Boolean);
  }
  const out = [];
  const pos = position(result.price, result.low, result.high);
  if (pos === "within") out.push(`The share price of ${price(result.price)} sits inside the range this method gives, ${price(result.low)} to ${price(result.high)}.`);
  else if (pos === "below") out.push(`The share price of ${price(result.price)} is below the range this method gives, ${price(result.low)} to ${price(result.high)}.`);
  else if (pos === "above") out.push(`The share price of ${price(result.price)} is above the range this method gives, ${price(result.low)} to ${price(result.high)}.`);
  const how = HOW[HOW_BY_METHOD[result.method]];
  if (how) out.push(how);
  out.push("It's one method's estimate built on assumptions you can change, not a forecast of the share price. Other methods can give different ranges.");
  return out;
}

// The scenario grid behind the range, when the method has one:
// { rowLabel, colLabel, rows: [label], cols: [label], cells: [[price|null]] }.
export function sensitivityGrid(result) {
  const e = result?.extra || {};
  const fmtPct = (v) => pct(v);
  if (result?.method === "dcf" && e.assumptions) {
    const s = computeSensitivity(e.assumptions);
    return { rowLabel: "Discount rate", colLabel: "Growth after the projection", rows: s.waccSteps.map(fmtPct), cols: s.growthSteps.map(fmtPct), cells: s.grid.map((r) => r.map((x) => (x.error || !ok(x.price) ? null : Math.max(0, x.price)))) };
  }
  if ((result?.method === "ddm" || result?.method === "total-payout") && e.sens) {
    const s = e.sens;
    return { rowLabel: "Return shareholders expect", colLabel: "Long-term growth", rows: s.costOfEquitySteps.map(fmtPct), cols: s.growthSteps.map(fmtPct), cells: s.grid.map((r) => r.map((x) => (x.error || !ok(x.price) ? null : Math.max(0, x.price)))) };
  }
  if (result?.method === "justified-pb" && e.jpb?.sens) {
    const s = e.jpb.sens;
    return { rowLabel: "Cost of equity", colLabel: "Long-run return on equity", rows: s.rs.map(fmtPct), cols: s.roes.map(fmtPct), cells: s.grid.map((r) => r.map((x) => (ok(x) ? Math.max(0, x) : null))) };
  }
  return null;
}
