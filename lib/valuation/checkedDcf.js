// DCF results more than 5 times the closing price are hidden and logged on
// /admin/status until someone has checked the inputs. A checked result is
// listed here and shown again: cik → { on, upTo, why }, where upTo is the
// highest multiple of the price the check covered.
export const DCF_HIDE_RATIO = 5;
export const CHECKED_DCF = new Map([]);

export function dcfFarAbove(c, base) {
  if (!(c?.price > 0) || !(base > 0)) return null;
  const ratio = base / c.price;
  if (!(ratio > DCF_HIDE_RATIO)) return null;
  const seen = CHECKED_DCF.get(Number(c.cik));
  return seen && ratio <= seen.upTo ? null : { ratio, base, price: c.price };
}
