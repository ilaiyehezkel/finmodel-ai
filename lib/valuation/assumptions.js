// Forward assumptions for DCF, reverse DCF and Model Forward P/E.
//
// Every financial figure (revenue, debt, cash, shares) comes from SEC data.
// Claude only proposes rates (growth, margin, WACC, terminal growth), each
// with a one-line reason; anything outside sensible bounds, or any reason
// containing a dollar amount or wording we don't allow, is rejected and the
// history-based default is used instead.

import { revenueHistory } from "./compute.js";
import { hasForbiddenWords, pct } from "./wording.js";
import { resolveBenchmark } from "../market/sectors.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const BOUNDS = {
  revenueGrowth: [-0.3, 0.6],
  ebitdaMargin: [-0.5, 0.8],
  wacc: [0.05, 0.16],
  terminalGrowth: [0, 0.04],
};
export const DEFAULT_WACC = 0.09;
export const DEFAULT_TERMINAL_GROWTH = 0.025;
export const DEFAULT_NWC_PCT = 0.01;
export const STATUTORY_TAX = 0.21;

// Ratios from the last twelve months, used for the assumptions Claude does
// not propose (tax, D&A, CapEx) and as context for the ones it does.
export function historyRatios(c) {
  const m = c.m || {};
  const t = c.ttm || {};
  const rev = m.revenue_ttm;
  const share = (v) => (ok(v) && rev > 0 ? v / rev : null);
  const pretax = ok(m.net_income_ttm) && ok(t.income_tax) ? m.net_income_ttm + t.income_tax : null;
  const hist = revenueHistory(c);
  return {
    ebitdaMargin: share(m.ebitda_ttm),
    operatingMargin: m.operating_margin ?? share(m.operating_income_ttm),
    netMargin: m.net_margin ?? share(m.net_income_ttm),
    daPct: share(t.d_and_a),
    capexPct: share(t.capex),
    taxRate: pretax > 0 && ok(t.income_tax) ? t.income_tax / pretax : null,
    lastYearGrowth: m.revenue_growth ?? null,
    cagr5: hist.cagr5,
    cagr10: hist.cagr10,
    yearlyGrowth: hist.growth.slice(-10),
  };
}

// Assumptions built from the company's own history, with no AI. Used when
// the daily limit is reached, when Claude is unavailable, and to fill
// anything Claude's proposal leaves out or gets wrong.
export function historyDefaults(c) {
  const r = historyRatios(c);
  const start = clamp(ok(r.cagr5) ? r.cagr5 : ok(r.lastYearGrowth) ? r.lastYearGrowth : 0.05, -0.1, 0.3);
  const end = 0.03;
  const revenueGrowth = [0, 1, 2, 3, 4].map((i) => start + ((end - start) * i) / 4);
  const ebitdaMargin = clamp(ok(r.ebitdaMargin) ? r.ebitdaMargin : ok(r.operatingMargin) ? r.operatingMargin : 0.15, ...BOUNDS.ebitdaMargin);
  const taxRate = ok(r.taxRate) ? clamp(r.taxRate, 0, 0.35) : STATUTORY_TAX;
  const daPct = ok(r.daPct) ? clamp(r.daPct, 0, 0.3) : 0.03;
  // Capital spending far above depreciation (a building phase) can't last
  // forever in a model that holds it constant, so it moves halfway toward D&A.
  const capexHist = ok(r.capexPct) ? clamp(r.capexPct, 0, 0.4) : null;
  const capexPct = capexHist === null ? daPct : capexHist > daPct ? (capexHist + daPct) / 2 : capexHist;
  const assumptions = {
    revenueGrowth, ebitdaMargin, taxRate, daPct, capexPct,
    nwcPct: DEFAULT_NWC_PCT, wacc: DEFAULT_WACC, terminalGrowth: DEFAULT_TERMINAL_GROWTH,
  };
  const reasons = {
    revenueGrowth: ok(r.cagr5)
      ? `Starts at the ${pct(r.cagr5)} a year revenue grew over the last five years and eases to 3% by year five.`
      : "Starts from recent revenue growth and eases to 3% by year five.",
    ebitdaMargin: ok(r.ebitdaMargin) ? `The company's EBITDA margin over the last twelve months.` : "Estimated from operating margin, because EBITDA wasn't available.",
    taxRate: ok(r.taxRate) ? "The effective tax rate over the last twelve months (income tax ÷ profit before tax), capped at 35%." : "The 21% US federal rate, because the company's own rate wasn't available.",
    daPct: ok(r.daPct) ? "Depreciation and amortization as a share of revenue over the last twelve months." : "A typical 3%, because the company's figure wasn't available.",
    capexPct: capexHist === null
      ? "Set equal to D&A, because the company's figure wasn't available."
      : capexHist > daPct
        ? `Halfway between last year's capital spending (${pct(capexHist)} of revenue) and D&A, because spending far above wear and tear usually doesn't last forever.`
        : "Capital spending as a share of revenue over the last twelve months.",
    nwcPct: "A modest 1% of revenue each year for the extra stock and receivables a growing business needs.",
    wacc: "A typical 9% discount rate for a large US company.",
    terminalGrowth: "2.5%, close to long-run inflation and economic growth.",
  };
  return { assumptions, reasons, source: "history" };
}

// ── Claude's proposal ────────────────────────────────────────────

export const ASSUMPTION_SYSTEM_PROMPT = `You help a beginner-friendly educational tool estimate what a company may be worth with a discounted cash flow model.
You will receive the company's real historical ratios from SEC filings and its peer group's medians. Propose forward assumptions as decimal rates.

Rules:
- Propose ONLY these rates: revenueGrowth (an array of 5 yearly rates), ebitdaMargin, wacc, terminalGrowth.
- Never state any dollar amount, revenue, profit, share count, share price or other financial figure. Rates and percentages only.
- Base each rate on the history and peer data given. Growth usually moves toward the long-run rate over five years.
- wacc between 0.05 and 0.16; terminalGrowth between 0 and 0.04 and at least 0.02 below wacc.
- Give a one-sentence plain-English reason (max 25 words) for each, written for someone new to finance.
- Stay neutral: never say whether the stock is a good or bad deal, and never recommend any action.

Reply with JSON only, no other text:
{"revenueGrowth":[g1,g2,g3,g4,g5],"ebitdaMargin":m,"wacc":w,"terminalGrowth":t,"reasons":{"revenueGrowth":"...","ebitdaMargin":"...","wacc":"...","terminalGrowth":"..."}}`;

// The user message for Claude: ratios only, no dollar figures.
export function buildAssumptionContext(c) {
  const r = historyRatios(c);
  const stats = c.stats || [];
  const peer = (metric) => resolveBenchmark(stats, c, metric);
  const line = (label, v) => `${label}: ${ok(v) ? pct(v) : "not available"}`;
  const pg = peer("revenue_growth");
  const pm = peer("operating_margin");
  return [
    `Company: ${c.name} (${c.ticker})`,
    `Sector: ${c.sector}; industry: ${c.industry}`,
    line("Revenue growth, latest fiscal year", r.lastYearGrowth),
    line("Revenue growth per year, last 5 years", r.cagr5),
    line("Revenue growth per year, last 10 years", r.cagr10),
    `Yearly revenue growth history: ${r.yearlyGrowth.map((g) => `${g.year}: ${pct(g.growth)}`).join(", ") || "not available"}`,
    line("EBITDA margin, last 12 months", r.ebitdaMargin),
    line("Operating margin, last 12 months", r.operatingMargin),
    line("Net margin, last 12 months", r.netMargin),
    pg ? `Peer group (${pg.group_name}, ${pg.n} companies) median revenue growth: ${pct(pg.median)}` : "Peer revenue growth: not available",
    pm ? `Peer group (${pm.group_name}, ${pm.n} companies) median operating margin: ${pct(pm.median)}` : "Peer operating margin: not available",
  ].join("\n");
}

const DOLLAR_AMOUNT = /\$\s?\d|\b\d[\d,.]*\s?(million|billion|trillion|bn|mm)\b/i;

function cleanReason(text) {
  if (typeof text !== "string") return null;
  const t = text.trim().replace(/\s+/g, " ").slice(0, 220);
  if (!t || hasForbiddenWords(t) || DOLLAR_AMOUNT.test(t)) return null;
  return t;
}

const inBounds = (v, [lo, hi]) => ok(v) && v >= lo && v <= hi;

// Parses Claude's reply and merges it over the history defaults. Each rate
// is accepted only if it is within bounds; otherwise the default (and its
// reason) is kept. Returns null if nothing usable came back.
export function parseAssumptionReply(text, defaults) {
  let raw;
  try {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    raw = match ? JSON.parse(match[0]) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return null;
  const a = { ...defaults.assumptions };
  const reasons = { ...defaults.reasons };
  const accepted = [];
  const take = (key, value) => {
    const reason = cleanReason(raw.reasons?.[key]);
    a[key] = value;
    reasons[key] = reason || "Proposed by Claude.";
    accepted.push(key);
  };
  if (Array.isArray(raw.revenueGrowth) && raw.revenueGrowth.length === 5 && raw.revenueGrowth.every((g) => inBounds(g, BOUNDS.revenueGrowth))) {
    take("revenueGrowth", raw.revenueGrowth.map(Number));
  }
  if (inBounds(raw.ebitdaMargin, BOUNDS.ebitdaMargin)) take("ebitdaMargin", raw.ebitdaMargin);
  if (inBounds(raw.wacc, BOUNDS.wacc)) take("wacc", raw.wacc);
  if (inBounds(raw.terminalGrowth, BOUNDS.terminalGrowth) && raw.terminalGrowth <= a.wacc - 0.02) take("terminalGrowth", raw.terminalGrowth);
  if (!accepted.length) return null;
  return { assumptions: a, reasons, source: "ai", accepted };
}

// Runs the assumption step for one company. `consume` uses one AI message
// from the daily allowance ({ allowed, used, limit }); `ask(system, user)`
// calls Claude and returns the reply text. Falls back to history defaults
// (free) when the limit is reached or Claude's reply isn't usable.
export async function proposeAssumptions(c, { consume, ask }) {
  const defaults = historyDefaults(c);
  const usage = await consume();
  if (!usage.allowed) {
    return { ...defaults, usage, limitReached: true, notice: "You've used today's AI messages, so these assumptions come from the company's own history instead of Claude." };
  }
  let reply = null;
  try {
    reply = await ask(ASSUMPTION_SYSTEM_PROMPT, buildAssumptionContext(c));
  } catch {
    reply = null;
  }
  const parsed = parseAssumptionReply(reply, defaults);
  if (!parsed) return { ...defaults, usage, notice: "Claude's proposal couldn't be used, so these assumptions come from the company's own history." };
  return { ...parsed, usage };
}

// ── Dividend discount model ──────────────────────────────────────

export const DDM_BOUNDS = {
  growth: [-0.1, 0.25],
  longTermGrowth: [0, 0.04],
  costOfEquity: [0.05, 0.16],
};
export const DEFAULT_COST_OF_EQUITY = 0.085;
export const DEFAULT_DDM_LONG_TERM_GROWTH = 0.025;

// History-based DDM assumptions (no AI).
export function ddmDefaults(c) {
  const t = c.traits || {};
  const g5 = c.m?.dividend_growth_5y ?? t.dividendGrowth5y ?? null;
  const growth = ok(g5) ? clamp(g5, 0, 0.12) : 0.04;
  return {
    assumptions: { growth, longTermGrowth: DEFAULT_DDM_LONG_TERM_GROWTH, costOfEquity: DEFAULT_COST_OF_EQUITY },
    reasons: {
      growth: ok(g5)
        ? `The ${pct(g5)} a year its dividend per share grew over the last five years, kept between 0% and 12%.`
        : "A modest 4%, because five years of dividend history weren't available.",
      longTermGrowth: "2.5%, close to long-run inflation and economic growth.",
      costOfEquity: "8.5%, a typical return shareholders expect from a large US company.",
    },
    source: "history",
  };
}

export const DDM_SYSTEM_PROMPT = `You help a beginner-friendly educational tool estimate what a company may be worth with a two-stage dividend discount model.
You will receive the company's real dividend history and payout ratio from SEC filings. Propose assumptions as decimal rates.

Rules:
- Propose ONLY these rates: growth (dividend growth per year for years 1-5), longTermGrowth (forever after year 5), costOfEquity.
- Never state any dollar amount, dividend amount, profit, share price or other financial figure. Rates and percentages only.
- Base growth on the dividend history and payout ratio: a high payout leaves less room for dividends to grow faster than profit.
- costOfEquity between 0.05 and 0.16; longTermGrowth between 0 and 0.04 and at least 0.02 below costOfEquity.
- Give a one-sentence plain-English reason (max 25 words) for each, written for someone new to finance.
- Stay neutral: never say whether the stock is a good or bad deal, and never recommend any action.

Reply with JSON only, no other text:
{"growth":g,"longTermGrowth":t,"costOfEquity":r,"reasons":{"growth":"...","longTermGrowth":"...","costOfEquity":"..."}}`;

export function buildDdmContext(c) {
  const t = c.traits || {};
  const line = (label, v) => `${label}: ${ok(v) ? pct(v) : "not available"}`;
  const annual = (c.m?.dividend_history?.annual || []).slice(-10);
  const growth = [];
  for (let i = 1; i < annual.length; i++) if (annual[i - 1].value > 0) growth.push(`${annual[i].end.slice(0, 4)}: ${pct(annual[i].value / annual[i - 1].value - 1)}`);
  return [
    `Company: ${c.name} (${c.ticker})`,
    `Sector: ${c.sector}; industry: ${c.industry}${c.is_financial ? " (bank or insurer)" : ""}`,
    line("Dividend growth per share per year, last 5 years", c.m?.dividend_growth_5y ?? t.dividendGrowth5y),
    line("Dividend growth per share per year, last 10 years", c.m?.dividend_growth_10y ?? t.dividendGrowth10y),
    `Yearly dividend growth history (not adjusted for stock splits): ${growth.join(", ") || "not available"}`,
    line("Payout ratio (dividends ÷ net income), last 12 months", c.m?.payout_ratio ?? t.payoutRatio),
    `Years with a dividend in the last 10: ${t.dividendYearsPaid10 ?? "not available"}; dividend cuts of more than 10%: ${t.dividendCuts10 ?? "not available"}`,
    line("Revenue growth per year, last 5 years", t.revenueGrowth5y),
    line("Average net margin, last 10 years", t.netMarginAvg10),
  ].join("\n");
}

export function parseDdmReply(text, defaults) {
  let raw;
  try {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    raw = match ? JSON.parse(match[0]) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return null;
  const a = { ...defaults.assumptions };
  const reasons = { ...defaults.reasons };
  const accepted = [];
  for (const key of ["costOfEquity", "growth", "longTermGrowth"]) {
    const v = raw[key];
    if (!inBounds(v, DDM_BOUNDS[key])) continue;
    if (key === "longTermGrowth" && v > a.costOfEquity - 0.02) continue;
    a[key] = v;
    reasons[key] = cleanReason(raw.reasons?.[key]) || "Proposed by Claude.";
    accepted.push(key);
  }
  return accepted.length ? { assumptions: a, reasons, source: "ai", accepted } : null;
}

export async function proposeDdmAssumptions(c, { consume, ask }) {
  const defaults = ddmDefaults(c);
  const usage = await consume();
  if (!usage.allowed) {
    return { ...defaults, usage, limitReached: true, notice: "You've used today's AI messages, so these assumptions come from the company's own dividend history instead of Claude." };
  }
  let reply = null;
  try {
    reply = await ask(DDM_SYSTEM_PROMPT, buildDdmContext(c));
  } catch {
    reply = null;
  }
  const parsed = parseDdmReply(reply, defaults);
  if (!parsed) return { ...defaults, usage, notice: "Claude's proposal couldn't be used, so these assumptions come from the company's own dividend history." };
  return { ...parsed, usage };
}
