// One-time costs and gains inside operating profit, read from companies'
// filings and taken out before the DCF projects from a margin: acquired
// research, deal and integration costs, restructuring, write-downs, legal
// settlements, and gains on selling a business. A forecast that carries them
// forward says they happen every year (Merck's $8.22 a share).
//
// oneTimeItems.json lists each item with its filing, by hand-checked company:
//   cik → { ticker, ttmEnd, items: [{ period, name, amount, url }], tax }
//   period  "TTM" (the 12 months to ttmEnd) or a fiscal year, "2025"
//   amount  dollars before tax; a cost is positive, a gain negative
//   tax     { rate, note, url }: the rate the company states without the items
// Amortization of bought intangibles, stock pay and normal research aren't
// one-time. Items outside operating profit aren't listed: they don't touch
// the margin.
//
// The list belongs to one set of 12 months. When newer figures arrive, the
// old amounts no longer match them, so the DCF is held back (staleItems)
// until the new filing has been read, rather than shown with those costs in.

import LIST from "./oneTimeItems.json" with { type: "json" };

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const sum = (l) => l.reduce((s, i) => s + i.amount, 0);
// Items smaller than this share of operating profit don't move a forecast.
export const ONE_TIME_MATERIAL = 0.05;
export const NORMAL_TAX = [0.05, 0.35];
const MIN_TAX_YEARS = 3;

export const itemsFor = (c, list = LIST) => list[String(Number(c?.cik))] ?? null;

// { items, total } for the last 12 months, or null.
export function ttmItems(c, list = LIST) {
  const e = itemsFor(c, list);
  if (!e || e.ttmEnd !== c.ttm?.period_end) return null;
  const items = e.items.filter((i) => i.period === "TTM");
  return items.length ? { items, total: sum(items) } : null;
}

// One fiscal year's total, 0 when none is listed (cycle averages).
export function yearItems(c, fiscalYear, list = LIST) {
  const e = itemsFor(c, list);
  return e ? sum(e.items.filter((i) => i.period === String(fiscalYear))) : 0;
}

// The list has large items for this company, but for older figures.
export function staleItems(c, list = LIST) {
  const e = itemsFor(c, list);
  if (!e || !c.ttm?.period_end || !(c.ttm.period_end > e.ttmEnd)) return false;
  return e.items.some((i) => i.period === "TTM");
}

// Income tax ÷ profit before tax for a year, or null.
export const taxOf = (r) => {
  const pretax = ok(r?.net_income) && ok(r?.income_tax) ? r.net_income + r.income_tax : null;
  return pretax > 0 ? r.income_tax / pretax : null;
};

// The tax rate the company states without its one-time items, or null:
// { rate, note, url }. Without one, the last 12 months' own rate is used
// unless it is unusual (assumptions.js), and then a middle year's.
export function normalTax(c, list = LIST) {
  const e = itemsFor(c, list);
  if (!e || e.ttmEnd !== c.ttm?.period_end) return null;
  if (ok(e.tax?.rate)) return { rate: e.tax.rate, note: e.tax.note, url: e.tax.url };
  return null;
}

// The middle rate of the last five fiscal years, leaving out years outside
// 5% to 35%, which hold items of their own. { rate, note }, or null.

export function middleTax(c) {
  const years = (c.fy || []).slice(-5).map((r) => ({ year: r.fiscal_year, rate: taxOf(r) })).filter((y) => ok(y.rate) && y.rate >= NORMAL_TAX[0] && y.rate <= NORMAL_TAX[1]);
  if (years.length < MIN_TAX_YEARS) return null;
  const s = years.map((y) => y.rate).sort((a, b) => a - b);
  const mid = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { rate: mid, note: `The middle tax rate of fiscal ${years.map((y) => y.year).join(", ")}. The last twelve months' rate is distorted by one-time items, and so is any year outside ${NORMAL_TAX[0] * 100}% to ${NORMAL_TAX[1] * 100}%, so those aren't used.` };
}
