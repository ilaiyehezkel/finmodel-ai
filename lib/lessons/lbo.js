import { computeLBO, computeSensitivity, validateAssumptions } from "../lbo.js";
import { money, pct, mult, count } from "./format.js";
import { growthTrend, collectAll } from "./common.js";

export const kind = "lbo";
export const title = "LBO";

export function context(raw) {
  const a = validateAssumptions(raw);
  const r = computeLBO(a);
  const s = computeSensitivity(a);
  return { a, r, s, y1: r.years[0], y5: r.years[r.years.length - 1], n: r.years.length, su: r.sourcesUses };
}

export function numbers(c) {
  return collectAll(c.a, c.r, c.s);
}

export const inputs = [
  { path: "entryRevenue", label: "entry revenue", fmt: money },
  { path: "revenueGrowth.0", label: "Year 1 growth", fmt: pct },
  { path: "revenueGrowth.1", label: "Year 2 growth", fmt: pct },
  { path: "revenueGrowth.2", label: "Year 3 growth", fmt: pct },
  { path: "revenueGrowth.3", label: "Year 4 growth", fmt: pct },
  { path: "revenueGrowth.4", label: "Year 5 growth", fmt: pct },
  { path: "ebitdaMargin", label: "EBITDA margin", fmt: pct },
  { path: "daPct", label: "D&A", fmt: pct },
  { path: "capexPct", label: "CapEx", fmt: pct },
  { path: "nwcPct", label: "working capital", fmt: pct },
  { path: "taxRate", label: "tax rate", fmt: pct },
  { path: "entryMultiple", label: "entry multiple", fmt: mult },
  { path: "exitMultiple", label: "exit multiple", fmt: mult },
  { path: "holdingPeriod", label: "holding period (years)", fmt: count },
  { path: "feePct", label: "transaction fees", fmt: pct },
  { path: "minCash", label: "minimum cash", fmt: money },
  { path: "seniorDebt.multiple", label: "senior debt multiple", fmt: mult },
  { path: "seniorDebt.rate", label: "senior interest rate", fmt: pct },
  { path: "seniorDebt.amortPct", label: "mandatory repayment", fmt: pct },
  { path: "subDebt.multiple", label: "sub debt multiple", fmt: mult },
  { path: "subDebt.rate", label: "sub debt interest rate", fmt: pct },
  { path: "sweepPct", label: "cash sweep", fmt: pct },
];

export function result(c) {
  return { label: "the sponsor's IRR", value: c.r.valid ? c.r.returns.irr : null, fmt: pct };
}

function entryNote(m) {
  if (m < 6) return "That's a low price, typical of slower-growing or cyclical businesses.";
  if (m <= 10) return "That's a common price range for buyouts of established companies.";
  return "That's expensive: the business needs strong growth to justify it.";
}

function leverageNote(total) {
  if (total <= 4) return "That's moderate borrowing, leaving room for error if profits dip.";
  if (total <= 6) return "That's typical buyout borrowing.";
  return "That's aggressive borrowing, with little room for error if profits dip.";
}

function irrNote(irr) {
  if (irr >= 0.25) return "That's strong, above what many buyout funds aim for.";
  if (irr >= 0.15) return "That's in the range buyout funds typically aim for.";
  if (irr >= 0) return "That's below what most buyers would accept for the risk of a deal paid for mostly with debt.";
  return "That's a loss: the sponsor gets back less than it put in.";
}

export function steps(c) {
  const { a, r, s, y1, n, su } = c;
  const exit = r.exit;
  const hold = a.holdingPeriod;
  const irrs = s.grid.flat().filter((cell) => !cell.error).map((cell) => cell.irr);

  return [
    {
      id: "intro",
      title: "What an LBO is",
      rows: ["in.companyName", "in.holdingPeriod"],
      body: () => ({
        lead: `In a leveraged buyout (LBO), an investor called the sponsor buys ${a.companyName} using mostly borrowed money, runs it for a few years, then sells it. The company's own cash repays the debt.`,
        assumptions: `the sponsor holds the company for ${count(hold)} years before selling.`,
        reasonable: "sponsors usually hold for several years: long enough to pay down debt and improve the business.",
        calculated: "nothing yet. We'll build the deal one step at a time.",
        matters: "LBOs show how borrowing can multiply an investor's return, and its risk.",
      }),
    },
    {
      id: "entry",
      title: "The purchase price",
      rows: ["in.entryRevenue", "in.ebitdaMargin", "in.entryMultiple", "su.entryEbitda", "su.entryEV"],
      body: () => ({
        assumptions: `revenue of ${money(a.entryRevenue)}, an EBITDA margin of ${pct(a.ebitdaMargin)}, and a purchase price of ${mult(a.entryMultiple)} EBITDA (the multiple).`,
        reasonable: entryNote(a.entryMultiple),
        calculated: `Entry EBITDA = ${money(a.entryRevenue)} × ${pct(a.ebitdaMargin)} = ${money(su.entryEbitda)}. Purchase price (enterprise value) = ${mult(a.entryMultiple)} × ${money(su.entryEbitda)} = ${money(su.entryEV)}.`,
        matters: "what you pay is one of the biggest drivers of what you earn back.",
      }),
      practice: () => ({
        question: `What is the purchase price? Entry EBITDA is ${money(su.entryEbitda)} and the multiple is ${mult(a.entryMultiple)}.`,
        label: "the purchase price",
        answer: su.entryEV,
        unit: "money",
        formula: `${mult(a.entryMultiple)} × ${money(su.entryEbitda)} = ${money(su.entryEV)}`,
      }),
      headline: () => [{ label: "the purchase price", value: su.entryEV, fmt: money }],
    },
    {
      id: "sources",
      title: "Sources and uses",
      rows: ["in.feePct", "in.minCash", "in.seniorMultiple", "in.subMultiple", "su.fees", "su.minCash", "su.uses", "su.senior", "su.sub", "su.equity"],
      body: () => ({
        assumptions: `fees of ${pct(a.feePct)} of the price, ${money(a.minCash)} of minimum cash, senior debt (repaid first, so cheaper) of ${mult(a.seniorDebt.multiple)} EBITDA and sub debt (repaid after it, so pricier) of ${mult(a.subDebt.multiple)} EBITDA.`,
        reasonable: leverageNote(a.seniorDebt.multiple + a.subDebt.multiple),
        calculated: `Uses = ${money(su.entryEV)} + ${money(su.transactionFees)} fees + ${money(su.minCash)} cash = ${money(su.uses)}. ` +
          (r.valid
            ? `Sponsor equity = ${money(su.uses)} − ${money(su.seniorDebt)} senior − ${money(su.subDebt)} sub = ${money(su.sponsorEquity)}.`
            : `The debt (${money(su.seniorDebt)} + ${money(su.subDebt)}) covers more than the uses, so this structure doesn't work. Lower the debt multiples.`),
        matters: "the sponsor's equity is the money at risk, and the base its return is measured on.",
      }),
      practice: () => (r.valid ? {
        question: `How much equity does the sponsor put in? Uses are ${money(su.uses)}, senior debt is ${money(su.seniorDebt)} and sub debt is ${money(su.subDebt)}.`,
        label: "sponsor equity",
        answer: su.sponsorEquity,
        unit: "money",
        formula: `${money(su.uses)} − ${money(su.seniorDebt)} − ${money(su.subDebt)} = ${money(su.sponsorEquity)}`,
      } : null),
      headline: () => [{ label: "sponsor equity", value: su.sponsorEquity, fmt: money }],
    },
    {
      id: "operations",
      title: "Growing the business",
      rows: ["growth", "revenue", "ebitda", "in.daPct", "da", "ebit"],
      body: () => ({
        assumptions: `revenue growth of ${pct(a.revenueGrowth[0])} in Year 1 and ${pct(a.revenueGrowth[n - 1])} by Year ${n}, with D&A (the yearly write-down for wear on equipment) of ${pct(a.daPct)} of revenue.`,
        reasonable: growthTrend(a.revenueGrowth),
        calculated: `Year 1 revenue = ${money(a.entryRevenue)} × (1 + ${pct(a.revenueGrowth[0])}) = ${money(y1.revenue)}. Year 1 EBITDA = ${money(y1.revenue)} × ${pct(a.ebitdaMargin)} = ${money(y1.ebitda)}.`,
        matters: "higher EBITDA both repays debt faster and raises the eventual sale price.",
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
      id: "debt",
      title: "Paying down the debt",
      rows: [
        "in.seniorRate", "in.subRate", "in.seniorAmortPct", "in.sweepPct", "in.taxRate", "in.capexPct", "in.nwcPct",
        "interest", "taxes", "netIncome", "capex", "nwc", "fcf", "seniorBegin", "amort", "sweep", "seniorEnd",
        "subBalance", "cash", "netDebt", "leverage", "coverage",
      ],
      body: () => ({
        assumptions: `senior debt costs ${pct(a.seniorDebt.rate)} and sub debt ${pct(a.subDebt.rate)} a year; ${pct(a.seniorDebt.amortPct)} of senior debt is repaid yearly, plus ${pct(a.sweepPct)} of spare cash (the sweep).`,
        reasonable: a.subDebt.rate > a.seniorDebt.rate
          ? "Sub debt costs more than senior debt because it's repaid last, so lenders take more risk."
          : "Sub debt usually costs more than senior debt because it's repaid last; check these rates.",
        calculated: `Year 1 interest = ${money(y1.seniorBeginBalance)} × ${pct(a.seniorDebt.rate)} + ${money(y1.subBeginBalance)} × ${pct(a.subDebt.rate)} = ${money(y1.interestExpense)}. After taxes, CapEx and working capital, ${money(y1.fcfForDebtPaydown)} is free to repay debt, so senior debt falls from ${money(y1.seniorBeginBalance)} to ${money(y1.seniorEndBalance)}.`,
        matters: "every dollar of debt repaid becomes value for the sponsor when the company is sold.",
      }),
      practice: () => ({
        question: `What is Year 1 interest? Senior debt is ${money(y1.seniorBeginBalance)} at ${pct(a.seniorDebt.rate)}; sub debt is ${money(y1.subBeginBalance)} at ${pct(a.subDebt.rate)}.`,
        label: "Year 1 interest",
        answer: y1.interestExpense,
        unit: "money",
        formula: `${money(y1.seniorBeginBalance)} × ${pct(a.seniorDebt.rate)} + ${money(y1.subBeginBalance)} × ${pct(a.subDebt.rate)} = ${money(y1.interestExpense)}`,
      }),
      headline: () => [{ label: "senior debt at the end of Year 1", value: y1.seniorEndBalance, fmt: money }],
    },
    {
      id: "exit",
      title: "Selling the company",
      rows: ["in.exitMultiple", "exit.exitEbitda", "exit.exitEV", "exit.exitNetDebt", "exit.exitEquity", "exit.proceeds"],
      body: () => ({
        assumptions: `the sponsor sells after ${count(hold)} years at ${mult(a.exitMultiple)} EBITDA.`,
        reasonable: a.exitMultiple <= a.entryMultiple
          ? "Selling at or below the purchase multiple is conservative: the return doesn't depend on buyers paying more later."
          : "Selling at a higher multiple than you paid adds return, but it's a bet that buyers will pay more later.",
        calculated: `Sale price = ${mult(a.exitMultiple)} × ${money(exit.exitEbitda)} = ${money(exit.exitEV)}. ` +
          (exit.exitNetDebt >= 0
            ? `Minus net debt of ${money(exit.exitNetDebt)} leaves equity of ${money(exit.exitEquityValue)}.`
            : `Plus net cash of ${money(-exit.exitNetDebt)} gives equity of ${money(exit.exitEquityValue)}.`),
        matters: "this equity is what the sponsor walks away with.",
      }),
      practice: () => ({
        question: `What is the sale price? Exit EBITDA is ${money(exit.exitEbitda)} and the exit multiple is ${mult(a.exitMultiple)}.`,
        label: "the sale price",
        answer: exit.exitEV,
        unit: "money",
        formula: `${mult(a.exitMultiple)} × ${money(exit.exitEbitda)} = ${money(exit.exitEV)}`,
      }),
      headline: () => [{ label: "equity at exit", value: exit.exitEquityValue, fmt: money }],
    },
    {
      id: "returns",
      title: "MOIC and IRR",
      rows: ["exit.moic", "exit.irr"],
      body: () => (r.valid ? {
        assumptions: "nothing new. Returns compare what the sponsor put in with what it gets back.",
        reasonable: irrNote(r.returns.irr),
        calculated: `MOIC = ${money(exit.sponsorProceeds)} ÷ ${money(su.sponsorEquity)} = ${mult(r.returns.moic, 2)}. IRR = ${pct(r.returns.irr)} a year: the yearly rate that turns ${money(su.sponsorEquity)} into ${money(exit.sponsorProceeds)} over ${count(hold)} years.`,
        matters: "MOIC (multiple on invested capital) shows how many times over the sponsor got its money back. IRR (internal rate of return) shows the yearly return, so it also counts how fast.",
      } : {
        assumptions: "nothing new. Returns compare what the sponsor put in with what it gets back.",
        reasonable: "returns need positive sponsor equity, and this structure has none.",
        calculated: "not possible: the debt covers more than the whole purchase. Lower the debt multiples in the panel.",
        matters: "MOIC (multiple on invested capital) shows how many times over the sponsor got its money back. IRR (internal rate of return) shows the yearly return, so it also counts how fast.",
      }),
      practice: () => (r.valid ? {
        question: `What is the MOIC? The sponsor puts in ${money(su.sponsorEquity)} and gets back ${money(exit.sponsorProceeds)}.`,
        label: "the MOIC",
        answer: r.returns.moic,
        unit: "multiple",
        formula: `${money(exit.sponsorProceeds)} ÷ ${money(su.sponsorEquity)} = ${mult(r.returns.moic, 2)}`,
      } : null),
      headline: () => [{ label: "MOIC", value: r.valid ? r.returns.moic : null, fmt: (v) => mult(v, 2) }],
    },
    {
      id: "sensitivity",
      title: "The sensitivity grid",
      rows: ["sensitivity"],
      body: () => ({
        assumptions: `the grid tests entry multiples from ${mult(s.entrySteps[0])} to ${mult(s.entrySteps[s.entrySteps.length - 1])} and exit multiples from ${mult(s.exitSteps[0])} to ${mult(s.exitSteps[s.exitSteps.length - 1])}.`,
        reasonable: "purchase and sale prices are the least certain inputs, so testing a range shows how much they matter.",
        calculated: irrs.length
          ? `each cell reruns the whole LBO. IRRs range from ${pct(Math.min(...irrs))} to ${pct(Math.max(...irrs))}` +
            (r.valid ? `, with your base case at ${pct(r.returns.irr)}.` : ".")
          : "each cell reruns the whole LBO, but none of these combinations leaves the sponsor with positive equity.",
        matters: "the grid shows how much of the return depends on buying cheaply and selling well.",
      }),
    },
  ];
}

export function summary(c) {
  const { a, r, su } = c;
  const bullets = [
    `The purchase price is ${mult(a.entryMultiple)} EBITDA: ${money(su.entryEV)}.`,
    `Debt pays for most of it; the sponsor's equity is ${money(su.sponsorEquity)}.`,
    "The company's cash flow repays debt each year, which increases the sponsor's share of the value.",
  ];
  if (r.valid) {
    bullets.push(`Selling at ${mult(a.exitMultiple)} EBITDA gives a ${mult(r.returns.moic, 2)} MOIC and a ${pct(r.returns.irr)} IRR.`);
  }
  return {
    bullets,
    next: "Raise the debt multiples in the Model panel to see how borrowing changes the IRR, or start a new chat and learn a DCF.",
  };
}
