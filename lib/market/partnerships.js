// Who owns the value: outside owners of subsidiaries (every company), and
// for publicly traded partnerships what belongs to the common units.
//
//   unitShare  the common units' share of profit. A general partner with
//              incentive rights takes part of it (Cheniere Energy Partners:
//              $5.17 a unit × 484M units = $2.50B of $2.99B in 2025, 84%), so
//              the value of the business can't all be divided by the units.
//   minority   outside owners' part of subsidiaries, and
//   preferred  preferred units: both at their balance sheet amount, both
//              paid before the common units.
//   equity     partners' capital, which stands in for shareholders' equity.
// Partnerships pay almost no income tax themselves; unitholders do.

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const local = (tag) => tag.replace(/^[^_]*_/, "");
const PREFERRED = /preferred/i;
const facts = (cf, tag, unit = "USD") => cf?.facts?.["us-gaap"]?.[tag]?.units?.[unit] || [];
const latest = (list) => [...list].sort((a, b) => (a.end !== b.end ? (a.end < b.end ? 1 : -1) : a.filed < b.filed ? 1 : -1))[0] ?? null;
const year = (f) => f.start && (Date.parse(f.end) - Date.parse(f.start)) / 86400000 > 340;

// Lines below total assets on the balance sheet page (statedDebt.js).
export function ownershipLines(rows, i) {
  const out = { capital: null, minority: 0, preferred: 0, generalPartner: false };
  const seen = new Set();
  for (const r of rows) {
    const v = r.values[i], name = local(r.tag);
    if (typeof v !== "number" || v === 0 || /Axis$/.test(r.tag) || seen.has(`${r.tag}${v}`)) continue;
    seen.add(`${r.tag}${v}`);
    if (/Units?(Issued|Outstanding|Authorized)|Shares?(Issued|Outstanding|Authorized)|PerUnit|PerShare/.test(name)) continue;
    if (/^PartnersCapital$/.test(name)) out.capital ??= v;
    else if (/^(PartnersCapitalAttributableToNoncontrollingInterest|MinorityInterest|RedeemableNoncontrollingInterestEquity(Common|Other)?CarryingAmount)$/.test(name)) out.minority += Math.max(0, v);
    else if (PREFERRED.test(r.label) && !/^total|treasury|at cost/i.test(r.label) && v > 0) out.preferred += v;
    else if (/general partner/i.test(r.label) && !/limited/i.test(r.label)) out.generalPartner = true;
  }
  return out;
}

export const isPartnershipName = (name) => /\bL\.?\s?P\.?(\b|$)|PARTNERS\b/i.test(String(name || ""));

export function unitShare(cf, { generalPartner = false } = {}) {
  const ni = latest(facts(cf, "NetIncomeLoss").filter(year));
  if (!ni || !(ni.val > 0)) return null;
  const same = (tag, unit) => latest(facts(cf, tag, unit).filter((f) => f.end === ni.end && f.start === ni.start));
  const gp = same("NetIncomeLossAllocatedToGeneralPartners");
  let share = null, how = null;
  if (gp && gp.val > 0 && gp.val < ni.val) { share = 1 - gp.val / ni.val; how = "profit allocated to the general partner"; }
  else if (generalPartner) {
    const per = same("NetIncomeLossPerOutstandingLimitedPartnershipUnitBasicNetOfTax", "USD/shares") ?? same("NetIncomeLossPerOutstandingLimitedPartnershipAndGeneralPartnershipUnitBasicAndDiluted", "USD/shares");
    const units = same("WeightedAverageLimitedPartnershipUnitsOutstanding", "shares") ?? same("WeightedAverageNumberOfLimitedPartnershipAndGeneralPartnershipUnitOutstandingBasicAndDiluted", "shares");
    if (per && units) { share = (per.val * units.val) / ni.val; how = "profit per unit × units"; }
  }
  // Under 1.5%: rounding, or units that vest.
  return share > 0.4 && share < 0.985 ? { value: share, how, end: ni.end } : null;
}

// Preferred stock on the balance sheet of `date` (JPMorgan $20.0B): its
// holders are paid before common shareholders, so it isn't part of what a
// common share is worth. Liquidation value when the balance sheet has only
// the par value (MetLife, PNC). 0 when neither is tagged.
const PREFERRED_TAGS = ["PreferredStockValue", "PreferredStockValueOutstanding", "PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount", "PreferredStockLiquidationPreferenceValue"];
export function preferredStock(cf, date) {
  if (!date) return 0;
  const at = (t) => (cf?.facts?.["us-gaap"]?.[t]?.units?.USD || []).filter((f) => !f.start && f.end === date && f.val > 0).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0]?.val ?? 0;
  const [carrying, ...rest] = [Math.max(...PREFERRED_TAGS.slice(0, 3).map(at)), at(PREFERRED_TAGS[3])];
  return Math.max(carrying, ...rest);
}

// stated: the balance sheet page as read (statedDebt.js, with ownership).
// Stored as traits.owners. Companies that aren't partnerships: outside owners
// of subsidiaries only (Tenet's surgery centers, Cheniere's partnership).
export function owners(cf, stated, { name, isFinancial, industry, date = null } = {}) {
  const own = stated?.ownership;
  const preferred = preferredStock(cf, date);
  if (isFinancial || !own || industry === "REITs" || own.capital === null || !isPartnershipName(name)) {
    const minority = !isFinancial && own?.minority > 0 ? own.minority : 0;
    return minority || preferred ? { ...(minority ? { minority } : {}), ...(preferred ? { preferred } : {}) } : null;
  }
  const s = unitShare(cf, own);
  return { partnership: true, unitShare: s?.value ?? 1, how: s?.how ?? null, year: s?.end ?? null, minority: own.minority, preferred: own.preferred, equity: own.capital };
}
