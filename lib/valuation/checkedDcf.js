// DCF results more than 5 times the closing price are hidden and logged on
// /admin/status until someone has checked the inputs. A checked result is
// listed here and shown again: cik → { on, upTo, why }, where upTo is the
// highest multiple of the price the check covered.
export const DCF_HIDE_RATIO = 5;
export const CHECKED_DCF = new Map([]);

// Results nobody has been able to explain from the filings yet: hidden until
// someone has. cik → what is still open (internal, not shown to users).
export const CHECKING_TEXT = "We're still checking this company's number.";
export const STILL_CHECKING = new Map([
  [1415404, "ECHO: DISH DBS was out of the accounts from June 30 to October 1, 2026 (bankruptcy), so its debt is missing from the balance sheet while nine months of its sales are in"],
  [1622536, "TLN: $607M of unrealized hedging losses sit in the last 12 months' operating profit, and the debt for plants bought in 2025 and 2026 counts in full against part of a year of their earnings"],
]);

// Net debt this close to the value of the whole business (or above it)
// leaves the shares a sliver: when debt is 90% of it, a 10% change in the
// business's value doubles or wipes out the value per share, and no forecast
// is that exact. The number isn't shown.
export const DEBT_SHARE_LIMIT = 0.9;
export const debtTakesValue = ({ enterpriseValue: ev, netDebt }) => ev > 0 && netDebt >= DEBT_SHARE_LIMIT * ev;

// Above this many times the price the DCF is never "Best fit" (fitAdjust.js).
// The label changes, never the number.
export const BEST_FIT_MAX_RATIO = 3;

export function dcfFarAbove(c, base) {
  if (!(c?.price > 0) || !(base > 0)) return null;
  const ratio = base / c.price;
  if (!(ratio > DCF_HIDE_RATIO)) return null;
  const seen = CHECKED_DCF.get(Number(c.cik));
  return seen && ratio <= seen.upTo ? null : { ratio, base, price: c.price };
}
