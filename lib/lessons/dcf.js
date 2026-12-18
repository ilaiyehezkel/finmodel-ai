import { computeDCF, computeSensitivity, validateAssumptions } from "../dcf.js";
import { money, price, pct, fixed, count } from "./format.js";
import { growthTrend, collectAll } from "./common.js";

export const kind = "dcf";
export const title = "DCF";

export function context(raw) {
  const a = validateAssumptions(raw);
  const r = computeDCF(a);
  const s = computeSensitivity(a);
  return { a, r, s, y1: r.years[0], y5: r.years[r.years.length - 1], n: r.years.length };
}

export function numbers(c) {
  return collectAll(c.a, c.r, c.s);
}

export const inputs = [
  { path: "baseRevenue", label: "starting revenue", fmt: money },
  { path: "revenueGrowth.0", label: "Year 1 growth", fmt: pct },
  { path: "revenueGrowth.1", label: "Year 2 growth", fmt: pct },
  { path: "revenueGrowth.2", label: "Year 3 growth", fmt: pct },
  { path: "revenueGrowth.3", label: "Year 4 growth", fmt: pct },
  { path: "revenueGrowth.4", label: "Year 5 growth", fmt: pct },
  { path: "ebitdaMargin", label: "EBITDA margin", fmt: pct },
  { path: "taxRate", label: "tax rate", fmt: pct },
  { path: "daPct", label: "D&A", fmt: pct },
  { path: "capexPct", label: "CapEx", fmt: pct },
  { path: "nwcPct", label: "working capital", fmt: pct },
  { path: "wacc", label: "WACC", fmt: pct },
  { path: "terminalGrowth", label: "terminal growth", fmt: pct },
  { path: "netDebt", label: "net debt", fmt: money },
  { path: "sharesOutstanding", label: "shares outstanding", fmt: count },
];

export function result(c) {
  return { label: "the implied share price", value: c.r.terminalValid ? c.r.impliedSharePrice : null, fmt: price };
}

function marginNote(m) {
  if (m < 0) return "A negative margin means the business loses money on operations, which is common for early startups.";
  if (m < 0.1) return "That's a thin margin, like retail or a young company still investing heavily.";
  if (m <= 0.3) return "That's a healthy, common margin for an established business.";
  return "That's a high margin, typical of software or companies with strong pricing power.";
}

function waccNote(w) {
  if (w < 0.07) return "That's low, which fits only large, very stable companies.";
  if (w < 0.11) return "That's a typical level for an established company.";
  if (w < 0.16) return "That's on the higher side, fitting a smaller or riskier company.";
  return "That's very high, used for early-stage, high-risk businesses.";
}

function terminalNote(g) {
  if (g < 0) return "Negative growth assumes the business slowly shrinks forever.";
  if (g <= 0.04) return "Long-run growth near the pace of the overall economy is a sensible ceiling, since no company outgrows the economy forever.";
  return "That's high for growth that lasts forever; long-run growth faster than the economy usually overstates value.";
}

export function steps(c) {
  const { a, r, s, y1, y5, n } = c;
  const valid = r.terminalValid;
  const prices = s.grid.flat().filter((cell) => !cell.error).map((cell) => cell.price);

  return [
    {
      id: "intro",
      title: "What a DCF is",
      rows: ["in.companyName"],
      body: () => ({
        lead: `A discounted cash flow (DCF) values ${a.companyName} by forecasting the cash it will generate, then working out what that future cash is worth today.`,
        assumptions: `we forecast ${n} years in detail, then assume steady growth after that. Every input in the Model panel is an assumption you can change.`,
        reasonable: `${n} years is long enough to see the business mature, but short enough to forecast with some confidence.`,
        calculated: "nothing yet. We'll build each number one step at a time.",
        matters: "a DCF estimates what a business is fundamentally worth, rather than what someone happens to pay for it today.",
      }),
    },
    {
      id: "revenue",
      title: "Revenue projection",
      rows: ["in.baseRevenue", "growth", "revenue"],
      body: () => ({
        assumptions: `starting revenue of ${money(a.baseRevenue)}, growing ${pct(a.revenueGrowth[0])} in Year 1 and ${pct(a.revenueGrowth[n - 1])} by Year ${n}. Growth rates are guesses about how fast sales will rise.`,
        reasonable: growthTrend(a.revenueGrowth),
        calculated: `Year 1 revenue = ${money(a.baseRevenue)} × (1 + ${pct(a.revenueGrowth[0])}) = ${money(y1.revenue)}. Each year grows from the year before, reaching ${money(y5.revenue)} in Year ${n}.`,
        matters: "revenue is the starting point; every later number in the model is built from it.",
      }),
      practice: () => ({
        question: `What is Year 1 revenue? Starting revenue is ${money(a.baseRevenue)} and Year 1 growth is ${pct(a.revenueGrowth[0])}.`,
        label: "Year 1 revenue",
        answer: y1.revenue,
        unit: "money",
        formula: `${money(a.baseRevenue)} × (1 + ${pct(a.revenueGrowth[0])}) = ${money(y1.revenue)}`,
      }),
      headline: () => [{ label: "Year 1 revenue", value: y1.revenue, fmt: money }],
    },
    {
      id: "ebitda",
      title: "EBITDA and margins",
      rows: ["in.ebitdaMargin", "ebitda"],
      body: () => ({
        assumptions: `an EBITDA margin of ${pct(a.ebitdaMargin)}: the share of revenue left as profit before interest, taxes and the yearly write-down for wear on equipment (depreciation and amortization).`,
        reasonable: marginNote(a.ebitdaMargin),
        calculated: `Year 1 EBITDA = ${money(y1.revenue)} × ${pct(a.ebitdaMargin)} = ${money(y1.ebitda)}. By Year ${n} it reaches ${money(y5.ebitda)}.`,
        matters: "EBITDA shows how profitable the core business is before financing and accounting choices.",
      }),
      practice: () => ({
        question: `What is Year 1 EBITDA? Year 1 revenue is ${money(y1.revenue)} and the EBITDA margin is ${pct(a.ebitdaMargin)}.`,
        label: "Year 1 EBITDA",
        answer: y1.ebitda,
        unit: "money",
        formula: `${money(y1.revenue)} × ${pct(a.ebitdaMargin)} = ${money(y1.ebitda)}`,
      }),
      headline: () => [{ label: "Year 1 EBITDA", value: y1.ebitda, fmt: money }],
    },
    {
      id: "fcf",
      title: "From EBITDA to free cash flow",
      rows: ["in.taxRate", "in.daPct", "in.capexPct", "in.nwcPct", "da", "ebit", "taxes", "nopat", "capex", "nwc", "ufcf"],
      body: () => ({
        assumptions: `a ${pct(a.taxRate)} tax rate and three shares of revenue: D&A ${pct(a.daPct)} (wear on equipment), CapEx ${pct(a.capexPct)} (new equipment) and working capital ${pct(a.nwcPct)} (cash tied up in stock and unpaid bills).`,
        reasonable: a.capexPct >= a.daPct
          ? "CapEx at or above D&A means the company keeps reinvesting enough to maintain its equipment and grow."
          : "CapEx below D&A means equipment wears out faster than it's replaced, which can't last forever.",
        calculated: `Year 1 EBIT = ${money(y1.ebitda)} − ${money(y1.da)} = ${money(y1.ebit)}. ` +
          (y1.ebit > 0
            ? `Taxes = ${money(y1.ebit)} × ${pct(a.taxRate)} = ${money(y1.taxes)}. `
            : "Taxes are $0 because EBIT isn't positive. ") +
          `Free cash flow = ${money(y1.ebit)} − ${money(y1.taxes)} + ${money(y1.da)} − ${money(y1.capex)} − ${money(y1.nwcChange)} = ${money(y1.ufcf)}.`,
        matters: "free cash flow is the cash investors could actually take out, and it's what a DCF values.",
      }),
      practice: () => ({
        question: `What is Year 1 EBIT? Year 1 EBITDA is ${money(y1.ebitda)} and D&A is ${money(y1.da)}.`,
        label: "Year 1 EBIT",
        answer: y1.ebit,
        unit: "money",
        formula: `${money(y1.ebitda)} − ${money(y1.da)} = ${money(y1.ebit)}`,
      }),
      headline: () => [{ label: "Year 1 free cash flow", value: y1.ufcf, fmt: money }],
    },
    {
      id: "discount",
      title: "Discounting and WACC",
      rows: ["in.wacc", "discountFactor", "pv", "sumPV"],
      body: () => ({
        assumptions: `a WACC of ${pct(a.wacc)}: the yearly return investors expect for the risk they take, blending the cost of debt and equity.`,
        reasonable: waccNote(a.wacc),
        calculated: `Year 1 discount factor = 1 ÷ (1 + ${pct(a.wacc)}) = ${fixed(y1.discountFactor, 3)}. Present value = ${money(y1.ufcf)} × ${fixed(y1.discountFactor, 3)} = ${money(y1.pv)}. Adding all ${n} years gives ${money(r.sumPV)}.`,
        matters: "money received later is worth less than money today, so discounting turns future cash into today's value.",
      }),
      practice: () => ({
        question: `What is the present value of Year 1 free cash flow? Cash flow is ${money(y1.ufcf)} and WACC is ${pct(a.wacc)}.`,
        label: "the present value of Year 1 cash flow",
        answer: y1.pv,
        unit: "money",
        formula: `${money(y1.ufcf)} ÷ (1 + ${pct(a.wacc)}) = ${money(y1.pv)}`,
      }),
      headline: () => [{ label: "the sum of present values", value: r.sumPV, fmt: money }],
    },
    {
      id: "terminal",
      title: "Terminal value",
      rows: ["in.terminalGrowth", "terminalValue", "pvTerminal"],
      body: () => ({
        assumptions: `terminal growth of ${pct(a.terminalGrowth)}: how fast cash flow grows every year after Year ${n}, forever.`,
        reasonable: terminalNote(a.terminalGrowth),
        calculated: valid
          ? `Terminal value = ${money(y5.ufcf)} × (1 + ${pct(a.terminalGrowth)}) ÷ (${pct(a.wacc)} − ${pct(a.terminalGrowth)}) = ${money(r.terminalValue)}. In today's money: ${money(r.terminalValue)} × ${fixed(y5.discountFactor, 3)} = ${money(r.pvTerminalValue)}.`
          : `nothing yet: WACC (${pct(a.wacc)}) must be higher than terminal growth (${pct(a.terminalGrowth)}), or the formula breaks. Lower the growth or raise WACC in the panel.`,
        matters: "terminal value is often most of a DCF's value, so small changes here move the result a lot.",
      }),
      practice: () => (valid ? {
        question: `What is the terminal value? Year ${n} cash flow is ${money(y5.ufcf)}, terminal growth is ${pct(a.terminalGrowth)} and WACC is ${pct(a.wacc)}.`,
        label: "the terminal value",
        answer: r.terminalValue,
        unit: "money",
        formula: `${money(y5.ufcf)} × (1 + ${pct(a.terminalGrowth)}) ÷ (${pct(a.wacc)} − ${pct(a.terminalGrowth)}) = ${money(r.terminalValue)}`,
      } : null),
      headline: () => [{ label: "the present value of the terminal value", value: valid ? r.pvTerminalValue : null, fmt: money }],
    },
    {
      id: "equity",
      title: "Enterprise value to share price",
      rows: ["in.netDebt", "in.sharesOutstanding", "ev", "lessNetDebt", "equity", "shares", "price"],
      body: () => ({
        assumptions: `net debt of ${money(a.netDebt)} (debt minus cash) and ${count(a.sharesOutstanding)} shares outstanding.`,
        reasonable: a.netDebt > 0
          ? "Lenders get paid before shareholders, so their claim comes off the value."
          : a.netDebt < 0
            ? "More cash than debt (net cash) adds to what shareholders own."
            : "No net debt means cash covers debt, so nothing is subtracted.",
        calculated: valid
          ? `Enterprise value = ${money(r.sumPV)} + ${money(r.pvTerminalValue)} = ${money(r.enterpriseValue)}. Equity value = ${money(r.enterpriseValue)} − ${money(a.netDebt)} = ${money(r.equityValue)}. Share price = ${money(r.equityValue)} ÷ ${count(a.sharesOutstanding)} = ${price(r.impliedSharePrice)}.`
          : "not possible until WACC is higher than terminal growth (see the previous step).",
        matters: "shareholders own what's left after debt, so this is the number to compare with a market price.",
      }),
      practice: () => (valid ? {
        question: `What is the implied share price? Equity value is ${money(r.equityValue)} and there are ${count(a.sharesOutstanding)} shares.`,
        label: "the implied share price",
        answer: r.impliedSharePrice,
        unit: "price",
        formula: `${money(r.equityValue)} ÷ ${count(a.sharesOutstanding)} = ${price(r.impliedSharePrice)}`,
      } : null),
      headline: () => [{ label: "enterprise value", value: valid ? r.enterpriseValue : null, fmt: money }],
    },
    {
      id: "sensitivity",
      title: "The sensitivity grid",
      rows: ["sensitivity"],
      body: () => ({
        assumptions: `the grid tests WACC from ${pct(s.waccSteps[0])} to ${pct(s.waccSteps[s.waccSteps.length - 1])} and terminal growth from ${pct(s.growthSteps[0])} to ${pct(s.growthSteps[s.growthSteps.length - 1])}.`,
        reasonable: "both inputs are uncertain, so testing a range around your base case shows how far the answer could move.",
        calculated: prices.length
          ? `each cell reruns the whole DCF. Share prices range from ${price(Math.min(...prices))} to ${price(Math.max(...prices))}` +
            (valid ? `, with your base case at ${price(r.impliedSharePrice)}.` : ".")
          : "each cell reruns the whole DCF, but every combination here has WACC at or below terminal growth.",
        matters: "a valuation is a range, not one number, and the grid shows which assumptions you most need to get right.",
      }),
    },
  ];
}

export function summary(c) {
  const { a, r, y1, y5, n } = c;
  const bullets = [
    `Revenue grows from ${money(a.baseRevenue)} to ${money(y5.revenue)} over ${n} years.`,
    `Free cash flow is what's left after taxes and reinvestment: ${money(y1.ufcf)} in Year 1.`,
    `Discounting at a ${pct(a.wacc)} WACC turns future cash into today's value.`,
  ];
  if (r.terminalValid) {
    bullets.push(`Enterprise value of ${money(r.enterpriseValue)} becomes equity value of ${money(r.equityValue)} and a share price of ${price(r.impliedSharePrice)}.`);
    bullets.push("Terminal value and WACC move the answer the most, as the sensitivity grid shows.");
  } else {
    bullets.push("Terminal value only works when WACC is higher than long-run growth.");
  }
  return {
    bullets,
    next: "Change WACC or terminal growth in the Model panel and watch the share price move, or start a new chat and learn an LBO.",
  };
}
