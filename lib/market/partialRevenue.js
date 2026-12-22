// A small part of revenue tagged as "Revenues".
//
// Some filings tag one line of a note (a segment, sales to one region,
// rental income) as Revenues, the tag for total revenue, beside the real
// total under "revenue from contracts with customers": General Mills' 2024
// $2,038M beside $19,857M, Verra Mobility's 2025 $133M beside $979M.
// Contract revenue is part of total revenue, so the total can't be a small
// fraction of it, and that Revenues figure is left out.
//
// Kept: a total pushed below contract revenue by hedging losses (EQT 2021:
// $3,065M beside $6,804M), so only a figure under MAX_SHARE of it counts, and
// oil and gas producers, whose losses can go further in one quarter, are left
// alone; a contract figure 1,000 times too large (Tigo Energy's scale error); banks,
// whose contract revenue is only their fees.
export const MAX_SHARE = 0.25;
const TOTAL = "Revenues";
const CONTRACT = ["RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax"];
const PERIODIC = /^10-[KQ]T?(\/A)?$/;
const period = (f) => `${f.start}|${f.end}`;
const scaleError = (share) => Math.abs(share * 1000 - 1) < 0.02 || Math.abs(share * 1e6 - 1) < 0.02;

export function dropPartialRevenues(cf, { industry = null, sic = null } = {}) {
  const g = cf?.facts?.["us-gaap"];
  const total = g?.[TOTAL]?.units?.USD;
  if (!total || g.Deposits || industry === "Oil & Gas Exploration & Production" || Number(sic) === 1311) return cf;
  const contract = new Map();
  for (const t of CONTRACT) {
    for (const f of g[t]?.units?.USD || []) {
      if (f.start && PERIODIC.test(f.form)) contract.set(`${f.accn}|${period(f)}`, Math.max(f.val, contract.get(`${f.accn}|${period(f)}`) ?? 0));
    }
  }
  // Periods where one filing gives both, with the part's amount.
  const parts = new Map();
  for (const f of total) {
    const c = f.start && contract.get(`${f.accn}|${period(f)}`);
    if (!(c > 0) || !(f.val > 0)) continue;
    const share = f.val / c;
    if (share < MAX_SHARE && !scaleError(share)) parts.set(period(f), [...(parts.get(period(f)) || []), f.val]);
  }
  if (!parts.size) return cf;
  // Other filings repeat the same amount without the contract figure.
  const same = (f) => (parts.get(period(f)) || []).some((v) => Math.abs(f.val - v) <= 0.01 * v);
  return { ...cf, facts: { ...cf.facts, "us-gaap": { ...g, [TOTAL]: { ...g[TOTAL], units: { ...g[TOTAL].units, USD: total.filter((f) => !same(f)) } } } } };
}
