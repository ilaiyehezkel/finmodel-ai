// Stored figures that don't match the company's own 10-K and 10-Q, or
// couldn't be confirmed there: the methods that use one are hidden.
//
// factChecks.json, from the check of every S&P 500 company against its
// filings: cik → { ticker, facts: [{ field, stored, filed, period, end, why }] }
//   field    revenue, net_income, operating_income, ocf, capex, d_and_a,
//            debt, cash, equity, shares, dividends, buybacks
//   stored   the wrong figure. The methods come back by themselves once a
//            data update replaces it.
//   filed    the figure in the filings
//   period   a fiscal year's end, when that year is wrong rather than the
//            last 12 months or the latest balance sheet
//   end      for a figure that can't be confirmed: hidden while the stored
//            figures end on this date, whatever they are
import LIST from "./factChecks.json" with { type: "json" };
import { money } from "./checks.js";

const DCF = ["dcf", "reverse-dcf"];
const EV = [...DCF, "ev-ebitda", "ev-sales"];
export const USES = {
  revenue: [...DCF, "forward-pe", "ev-sales", "cycle-pe"],
  operating_income: [...DCF, "ev-ebitda"],
  net_income: ["pe", "forward-pe", "cycle-pe"],
  ocf: DCF,
  capex: DCF,
  d_and_a: [...DCF, "ev-ebitda"],
  debt: EV,
  cash: EV,
  equity: ["pb", "justified-pb"],
  shares: [...EV, "pe", "forward-pe", "cycle-pe", "ddm", "total-payout", "pb", "justified-pb"],
  dividends: ["total-payout"],
  buybacks: ["total-payout"],
};
export const NAMES = {
  revenue: "sales", operating_income: "operating profit", net_income: "net income", ocf: "operating cash flow", capex: "capital spending",
  d_and_a: "depreciation and amortization", debt: "debt", cash: "cash", equity: "shareholders' equity", shares: "shares", dividends: "dividends", buybacks: "buybacks",
};
const YEARLY = { revenue: "revenue", net_income: "net_income", ocf: "operating_cash_flow", capex: "capex", dividends: "dividends_paid", buybacks: "share_repurchases" };

function current(c, f) {
  const m = c.m || {};
  if (f.period) return (c.fy || []).find((r) => r.period_end === f.period)?.[YEARLY[f.field]] ?? null;
  return {
    revenue: m.revenue_ttm, net_income: m.net_income_ttm, operating_income: m.operating_income_ttm, ocf: c.ttm?.operating_cash_flow, capex: c.ttm?.capex,
    d_and_a: c.ttm?.d_and_a, debt: m.total_debt, cash: m.cash, equity: m.total_equity, shares: m.shares_outstanding,
  }[f.field] ?? null;
}

const same = (a, b) => a === b || (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.002 * Math.max(Math.abs(a), Math.abs(b)));

// Hiding flags for a loaded company (lib/valuation/checks.js dataChecks).
export function factFlags(c, list = LIST) {
  const out = [];
  for (const f of list[String(Number(c.cik))]?.facts || []) {
    const methods = f.methods || USES[f.field];
    if (f.end) {
      if (c.ttm?.period_end !== f.end) continue;
      out.push({ methods, message: `The ${NAMES[f.field]} figure couldn't be confirmed in the company's latest 10-K and 10-Q${f.why ? ` (${f.why})` : ""}, so methods that use it are hidden.`, details: f });
      continue;
    }
    if (!same(current(c, f), f.stored ?? null)) continue;
    const had = f.stored == null ? "is missing" : `(${money(f.stored)}) doesn't match`;
    const where = f.period ? ` for the year to ${f.period}` : "";
    out.push({
      methods,
      message: `The stored ${NAMES[f.field]} figure${where} ${f.stored == null ? `is missing; the company's filings give ${money(f.filed)}` : `${had} the company's filings (${money(f.filed)})`}. Methods that use it are hidden until the next data update.`,
      details: f,
    });
  }
  return out;
}
