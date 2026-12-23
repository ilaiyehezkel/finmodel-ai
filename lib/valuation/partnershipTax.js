// Partnerships that pay no company income tax: their owners pay it on their
// share of the profit, so a DCF from the partnership's cash flow is before
// that tax and reads high next to a corporation's. Known by the legal form in
// the name (L.P.), except those that chose to be taxed as a corporation,
// checked in their 10-Ks.
export const TAXED_AS_CORPORATION = new Set([
  1581990, // PAGP Plains GP Holdings
  1789832, // HESM Hess Midstream
  1657788, // KRP Kimbell Royalty Partners
  1002590, // SGU Star Group
  1603145, // XIFR XPLR Infrastructure
]);

export const OWNERS_PAY_TAX = "This partnership doesn't pay income tax itself. Its owners pay it, so this value is before their tax.";

export const ownersPayTax = ({ cik, name } = {}) => /\bL\.?\s?P\.?(?=\W|$)/i.test(String(name || "")) && !TAXED_AS_CORPORATION.has(Number(cik));
