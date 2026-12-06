import { computeUnitEconomics, computeSensitivity, validateAssumptions } from "../unitEconomics.js";
import { money, pct, mult, fixed, count } from "./format.js";
import { collectAll } from "./common.js";

export const kind = "unitEconomics";
export const title = "Unit economics";

export function context(raw) {
  const a = validateAssumptions(raw);
  const r = computeUnitEconomics(a);
  const s = computeSensitivity(a);
  return { a, r, s };
}

export function numbers(c) {
  return collectAll(c.a, c.r, c.s);
}

export const inputs = [
  { path: "arpu", label: "monthly revenue per customer", fmt: money },
  { path: "grossMargin", label: "gross margin", fmt: pct },
  { path: "monthlyChurn", label: "monthly churn", fmt: pct },
  { path: "cac", label: "CAC", fmt: money },
  { path: "monthlyDiscountRate", label: "monthly discount rate", fmt: pct },
  { path: "projectionMonths", label: "projection months", fmt: count },
];

export function result(c) {
  return { label: "LTV/CAC", value: c.r.ltvToCac, fmt: (v) => mult(v, 2) };
}

function marginNote(m) {
  if (m >= 0.7) return "That's high, typical of software, where serving one more customer costs little.";
  if (m >= 0.4) return "That's moderate, common for services and marketplaces.";
  return "That's low, typical of physical products with real costs per sale.";
}

function churnNote(ch) {
  if (ch === 0) return "Zero churn means no customer ever leaves, which is unrealistic, so the model caps lifetime at the projection period.";
  if (ch <= 0.02) return "That's low, a sign customers stick around for years.";
  if (ch <= 0.05) return "That's typical for subscriptions sold to small businesses.";
  return "That's high: customers leave quickly, which makes each one worth less.";
}

function ratioNote(x) {
  if (x === null) return "With no acquisition cost, every customer is pure profit, which is rare in practice.";
  if (x >= 3) return "A healthy business usually earns several times what it spends to win a customer, and this does.";
  if (x >= 1) return "Each customer earns back more than they cost, but only just, leaving little room for overhead.";
  return "Each customer earns less than they cost, so growth loses money.";
}

function paybackNote(p) {
  if (p === null) return "The cost of winning a customer is never earned back in this period, which is a warning sign.";
  if (p <= 12) return "Earning back the cost within a year is strong.";
  if (p <= 24) return "That's acceptable for many subscription businesses.";
  return "That's slow: cash spent on growth stays tied up for years.";
}

export function steps(c) {
  const { a, r, s } = c;
  const m2 = r.months[1];
  const ratios = s.grid.flat().filter((cell) => !cell.error && cell.ltvToCac !== null).map((cell) => cell.ltvToCac);

  const list = [
    {
      id: "intro",
      title: "What unit economics are",
      rows: ["in.companyName", "in.projectionMonths"],
      body: () => ({
        lead: `Unit economics asks one question about ${a.companyName}: is a customer worth more than it costs to win them?`,
        assumptions: `we follow a single customer month by month for up to ${count(a.projectionMonths)} months.`,
        reasonable: "looking at one customer keeps the math simple and shows whether growth creates or destroys value.",
        calculated: "nothing yet. We'll build each number one step at a time.",
        matters: "if one customer loses money, more customers just lose more money.",
      }),
    },
    {
      id: "grossProfit",
      title: "Gross profit per customer",
      rows: ["in.arpu", "in.grossMargin", "gp"],
      body: () => ({
        assumptions: `each customer pays ${money(a.arpu)} a month (ARPU) and the gross margin is ${pct(a.grossMargin)}, the share of revenue left after the direct cost of serving them.`,
        reasonable: marginNote(a.grossMargin),
        calculated: `Gross profit per month = ${money(a.arpu)} × ${pct(a.grossMargin)} = ${money(r.grossProfitPerMonth)}.`,
        matters: "gross profit, not revenue, is what pays back the cost of winning the customer.",
      }),
      practice: () => ({
        question: `What is gross profit per customer per month? ARPU is ${money(a.arpu)} and gross margin is ${pct(a.grossMargin)}.`,
        label: "gross profit per month",
        answer: r.grossProfitPerMonth,
        unit: "money",
        formula: `${money(a.arpu)} × ${pct(a.grossMargin)} = ${money(r.grossProfitPerMonth)}`,
      }),
      headline: () => [{ label: "gross profit per month", value: r.grossProfitPerMonth, fmt: money }],
    },
    {
      id: "ltv",
      title: "Customer lifetime and LTV",
      rows: ["in.monthlyChurn", "lifetime", "simpleLtv"],
      body: () => ({
        assumptions: `monthly churn of ${pct(a.monthlyChurn)}: the share of customers who cancel each month.`,
        reasonable: churnNote(a.monthlyChurn),
        calculated: a.monthlyChurn > 0
          ? `Average lifetime = 1 ÷ ${pct(a.monthlyChurn)} = ${fixed(r.avgLifetimeMonths)} months. LTV = ${money(r.grossProfitPerMonth)} ÷ ${pct(a.monthlyChurn)} = ${money(r.simpleLTV)}.`
          : `LTV = ${money(r.grossProfitPerMonth)} × ${count(a.projectionMonths)} months = ${money(r.simpleLTV)}.`,
        matters: "LTV is the total gross profit you expect from one customer over their whole lifetime.",
      }),
      practice: () => (a.monthlyChurn > 0 ? {
        question: `What is LTV? Gross profit is ${money(r.grossProfitPerMonth)} a month and monthly churn is ${pct(a.monthlyChurn)}.`,
        label: "LTV",
        answer: r.simpleLTV,
        unit: "money",
        formula: `${money(r.grossProfitPerMonth)} ÷ ${pct(a.monthlyChurn)} = ${money(r.simpleLTV)}`,
      } : null),
      headline: () => [{ label: "LTV", value: r.simpleLTV, fmt: money }],
    },
    {
      id: "ltvCac",
      title: "LTV compared with CAC",
      rows: ["in.cac", "ltvCac"],
      body: () => ({
        assumptions: `CAC of ${money(a.cac)}: the full cost of winning one customer, including ads and sales salaries.`,
        reasonable: ratioNote(r.ltvToCac),
        calculated: r.ltvToCac !== null
          ? `LTV/CAC = ${money(r.simpleLTV)} ÷ ${money(a.cac)} = ${mult(r.ltvToCac, 2)}.`
          : "LTV/CAC can't be calculated because CAC is zero.",
        matters: "this ratio tells you whether spending money to grow is a good idea.",
      }),
      practice: () => (r.ltvToCac !== null ? {
        question: `What is LTV/CAC? LTV is ${money(r.simpleLTV)} and CAC is ${money(a.cac)}.`,
        label: "LTV/CAC",
        answer: r.ltvToCac,
        unit: "multiple",
        formula: `${money(r.simpleLTV)} ÷ ${money(a.cac)} = ${mult(r.ltvToCac, 2)}`,
      } : null),
      headline: () => [{ label: "LTV/CAC", value: r.ltvToCac, fmt: (v) => mult(v, 2) }],
    },
    {
      id: "payback",
      title: "CAC payback",
      rows: ["payback", "survival", "expectedGp", "cumulativeGp", "paybackReached"],
      body: () => ({
        assumptions: "no new ones. Each month some customers leave, so expected gross profit shrinks a little every month.",
        reasonable: paybackNote(r.cacPaybackMonths),
        calculated: (m2
          ? `In month 2, ${pct(m2.survival)} of customers remain, earning ${money(m2.expectedGrossProfit)}. `
          : "") +
          (r.cacPaybackMonths !== null
            ? `Adding each month up, gross profit passes the ${money(a.cac)} CAC after ${fixed(r.cacPaybackMonths)} months.`
            : `Even after ${count(a.projectionMonths)} months, gross profit doesn't reach the ${money(a.cac)} CAC.`),
        matters: "payback shows how long your cash is tied up before a customer becomes profitable.",
      }),
      practice: () => (m2 ? {
        question: `What share of customers remain in month 2? Monthly churn is ${pct(a.monthlyChurn)}.`,
        label: "the share remaining in month 2",
        answer: m2.survival,
        unit: "pct",
        formula: `1 − ${pct(a.monthlyChurn)} = ${pct(m2.survival)}`,
      } : null),
      headline: () => [{ label: "CAC payback (months)", value: r.cacPaybackMonths, fmt: (v) => fixed(v) }],
    },
    {
      id: "discounting",
      title: "Discounted LTV",
      rows: ["in.monthlyDiscountRate", "discountedLtv"],
      body: () => ({
        assumptions: `a monthly discount rate of ${pct(a.monthlyDiscountRate, 2)}: how much less a dollar is worth each month it's delayed.`,
        reasonable: "a small monthly rate reflects that money now is worth a bit more than money later.",
        calculated: `each month's expected gross profit is divided by (1 + ${pct(a.monthlyDiscountRate, 2)}) once per month of delay, then added up: discounted LTV = ${money(r.discountedLTV)}, compared with ${money(r.simpleLTV)} undiscounted.`,
        matters: "discounting gives a more honest LTV when customers stay for years.",
      }),
      headline: () => [{ label: "discounted LTV", value: r.discountedLTV, fmt: money }],
    },
    {
      id: "sensitivity",
      title: "The sensitivity grid",
      rows: ["sensitivity"],
      body: () => ({
        assumptions: `the grid tests monthly churn from ${pct(s.churnSteps[0])} to ${pct(s.churnSteps[s.churnSteps.length - 1])} and CAC from ${money(s.cacSteps[0])} to ${money(s.cacSteps[s.cacSteps.length - 1])}.`,
        reasonable: "churn and CAC are the hardest numbers to predict, so it helps to see a range.",
        calculated: ratios.length
          ? `each cell reruns the model. LTV/CAC ranges from ${mult(Math.min(...ratios), 2)} to ${mult(Math.max(...ratios), 2)}` +
            (r.ltvToCac !== null ? `, with your base case at ${mult(r.ltvToCac, 2)}.` : ".")
          : "each cell reruns the model.",
        matters: "it shows whether your business still works if customers leave faster or cost more to win.",
      }),
    },
  ];
  return list;
}

export function summary(c) {
  const { a, r } = c;
  const bullets = [
    `Each customer brings ${money(r.grossProfitPerMonth)} of gross profit a month.`,
    `With ${pct(a.monthlyChurn)} monthly churn, LTV is ${money(r.simpleLTV)}.`,
  ];
  if (r.ltvToCac !== null) bullets.push(`Compared with a ${money(a.cac)} CAC, LTV/CAC is ${mult(r.ltvToCac, 2)}.`);
  bullets.push(r.cacPaybackMonths !== null
    ? `The cost of winning a customer is paid back after ${fixed(r.cacPaybackMonths)} months.`
    : "The cost of winning a customer isn't paid back within the projection period.");
  return {
    bullets,
    next: "Raise monthly churn in the Model panel to see how fast LTV falls, or start a new chat and learn a cap table.",
  };
}
