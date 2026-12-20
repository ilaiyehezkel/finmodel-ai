// Earnings without one-time items, for P/E comparisons with similar
// companies. Net income can hold large items from outside the business:
// a gain on selling a stake or a division, results of discontinued
// operations, write-downs of investments. FIS's net income over the 12
// months to 2026-09-30 was $3.46B against $2.12B of operating profit (a
// gain on its Worldpay stake), which gave a P/E of 3.6.
//
// Rule, for every company and every peer:
//   operating earnings = (operating profit − interest expense) × (1 − tax rate)
//   tax rate = the company's effective rate, income tax ÷ (net income +
//   income tax), kept between 0% and 35% (21%, the US rate, when that
//   can't be worked out). Dividing by operating profit instead would count
//   the tax on a one-time gain as a tax on the business (Alphabet: 34%).
// When net income differs from operating earnings by more than half of
// operating earnings, the difference is treated as one-time items and
// operating earnings are used. Otherwise net income is kept: interest
// earned on cash and other regular items stay in.
// Banks and insurers report no operating profit line: net income is kept.
// With no interest expense figure, operating earnings (no interest taken
// off) are an upper bound: only net income more than half above them is
// treated as holding one-time gains.

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export const ONE_TIME_SHARE = 0.5;
export const FALLBACK_TAX = 0.21;
export const MAX_TAX = 0.35;
// Operating earnings under 2% of sales: the ratio test can't tell interest
// earned on cash from a one-time gain (Marqeta: $0.13B of net income on
// near-zero operating profit, mostly interest on its cash), so net income
// is kept.
export const MIN_OPERATING_MARGIN = 0.02;

export function coreEarnings({ netIncome, operatingIncome, interestExpense, incomeTax, revenue = null }) {
  if (!ok(netIncome)) return null;
  const keep = { value: netIncome, reported: netIncome, adjusted: false, checked: true };
  if (!ok(operatingIncome)) return { ...keep, checked: false };
  const knownInterest = ok(interestExpense);
  const pretax = operatingIncome - (knownInterest ? Math.abs(interestExpense) : 0);
  const before = ok(incomeTax) ? netIncome + incomeTax : null;
  const taxRate = before > 0 ? Math.min(MAX_TAX, Math.max(0, incomeTax / before)) : FALLBACK_TAX;
  const operating = pretax > 0 ? pretax * (1 - taxRate) : pretax;
  if (ok(revenue) && revenue > 0 && Math.abs(operating) < MIN_OPERATING_MARGIN * revenue) return { ...keep, checked: false };
  const oneTime = netIncome - operating;
  // Without an interest figure, operating earnings are an upper bound, so
  // only net income far above them (a one-time gain) can be found.
  if (!knownInterest && !(oneTime > ONE_TIME_SHARE * Math.abs(operating))) return { ...keep, checked: false };
  if (Math.abs(oneTime) <= ONE_TIME_SHARE * Math.abs(operating)) return keep;
  return { value: operating, reported: netIncome, adjusted: true, checked: true, oneTime, taxRate, operatingIncome, interestExpense: knownInterest ? Math.abs(interestExpense) : null };
}

// A peer's or company's metrics row with P/E earnings replaced when
// one-time items are found: net income set to operating earnings and EPS
// cleared, so P/E = market cap ÷ operating earnings. `ttm` holds
// income_tax and interest_expense (last 12 months).
export function withCoreEarnings(fund = {}, ttm = {}) {
  const core = coreEarnings({ netIncome: fund.net_income_ttm, operatingIncome: fund.operating_income_ttm, revenue: fund.revenue_ttm, interestExpense: ttm.interest_expense, incomeTax: ttm.income_tax });
  if (!core?.adjusted) return { fund, core };
  return { fund: { ...fund, net_income_ttm: core.value, eps_ttm: null, reported_net_income_ttm: core.reported, one_time_ttm: core.oneTime }, core };
}
