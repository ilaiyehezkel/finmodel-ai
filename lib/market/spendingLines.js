// Capital spending a company puts on a line of its own, beside property and
// equipment:
//
// - Software it builds or buys (Mastercard 2025: $726M beside $489M of
//   property and equipment; IBM, ICE, Akamai, DoorDash). The write-off of
//   that software is in depreciation and amortization, which a cash-flow
//   forecast adds back, so leaving the spending out counts the cash twice.
// - Equipment bought to lease out (Caterpillar $1,465M beside $2,821M,
//   Deere, PACCAR), for the same reason.
// - Wells, for an oil and gas producer whose property line is only its other
//   equipment (EOG: $6,115M of oil and gas properties beside $479M).
//
// Each amount is added to the property line of the same filing and period,
// so a company that moves software into its property line isn't counted
// twice. An amount only 10-Qs give is left out, as is one a 10-K gives
// only in a note, where the property line already holds it
// (NOTE_ONLY).
//
// Lines a company tags with its own tags come from pipeline/extension-tags.json
// (IBM's software, United Rentals' rental equipment) as finmodel:SpendingLine.
//
// Property companies have their own rules (capitalSpending.js,
// statedSpending.js).
import { isPropertyCompany } from "./capitalSpending.js";

export const SOFTWARE_TAGS = ["PaymentsToDevelopSoftware", "PaymentsForSoftware", "PaymentsToAcquireSoftware"];
export const LEASED_EQUIPMENT_TAGS = ["PaymentsToAcquireEquipmentOnLease"];
// The whole line of a utility, beside a smaller one for plants it bought
// (American Electric Power: $8,453M beside $3,453M).
const CONSTRUCTION = ["PaymentsForConstructionInProcess"];
export const DRILLING_TAGS = ["PaymentsToExploreAndDevelopOilAndGasProperties", "PaymentsToAcquireOilAndGasPropertyAndEquipment"];
const OTHER_PPE = "PaymentsToAcquireOtherPropertyPlantAndEquipment";
const BASE = ["finmodel:CapitalSpending", "PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", OTHER_PPE, "PaymentsToAcquireOtherProductiveAssets", "PaymentsToAcquireMachineryAndEquipment"];
const OIL = "Oil & Gas Exploration & Production";

// Companies whose software or leased equipment is a note's figure, not a line
// of the cash flow statement, so the property line already holds it. From
// every company's latest 10-K, December 2026 (339 print the line, General
// Dynamics doesn't; Monolithic Power tags bought intangibles that way). cik → ticker.
export const NOTE_ONLY = new Map([[40533, "GD"], [1280452, "MPWR"]]);

const same = (a, b) => Math.abs(a - b) <= 0.005 * Math.max(Math.abs(a), Math.abs(b));
const isYear = (f) => { const d = (Date.parse(f.end) - Date.parse(f.start)) / 86400000; return d > 340 && d < 385; };
const key = (f) => `${f.accn}|${f.start}|${f.end}`;

export function withSpendingLines(cf, { industry = null, sic = null } = {}) {
  const g = cf?.facts?.["us-gaap"];
  if (!g || isPropertyCompany({ industry, sic })) return cf;
  const at = (tags) => {
    const m = new Map();
    const list = (t) => (t.startsWith("finmodel:") ? cf.facts.finmodel?.[t.slice(9)] : g[t])?.units?.USD || [];
    const all = tags.flatMap(list);
    const lastYear = all.filter((f) => f.start && isYear(f) && f.val > 0).reduce((d, f) => (f.end > d ? f.end : d), "");
    for (const t of tags) {
      for (const f of list(t)) {
        if (!lastYear || Date.parse(f.end) > Date.parse(lastYear) + 385 * 86400000) continue;
        if (!f.start || !(f.val > 0)) continue;
        const seen = m.get(key(f)) || [];
        // One amount under two names is one line.
        if (!seen.some((x) => same(x, f.val))) seen.push(f.val);
        m.set(key(f), seen);
      }
    }
    return m;
  };
  const extra = NOTE_ONLY.has(Number(cf.cik)) ? new Map() : at(SOFTWARE_TAGS);
  const leased = NOTE_ONLY.has(Number(cf.cik)) ? new Map() : at(LEASED_EQUIPMENT_TAGS);
  const wells = industry === OIL ? at(DRILLING_TAGS) : new Map();
  const own = at(["finmodel:SpendingLine"]);
  const construction = /utilit/i.test(industry || "") ? at(CONSTRUCTION) : new Map();
  if (![extra, leased, wells, own, construction].some((m) => m.size)) return cf;
  const facts = { ...cf.facts, "us-gaap": { ...g } };
  let changed = false;
  for (const name of BASE) {
    const [ns, tag] = name.includes(":") ? name.split(":") : ["us-gaap", name];
    const def = facts[ns]?.[tag];
    if (!def?.units?.USD) continue;
    const list = def.units.USD.map((f) => {
      if (!f.start || !(f.val >= 0)) return f;
      const k = key(f);
      const built = construction.get(k)?.[0];
      if (built > f.val && name !== "finmodel:CapitalSpending") { changed = true; return { ...f, val: built, propertyLine: f.val }; }
      const parts = [...(extra.get(k) || []), ...(leased.get(k) || []), ...(own.get(k) || [])].filter((v) => !same(v, f.val));
      // The property line is smaller than the wells: it can't hold them.
      const drilled = Math.max(0, ...(wells.get(k) || []));
      if (drilled > f.val) parts.push(drilled);
      if (!parts.length) return f;
      changed = true;
      return { ...f, val: f.val + parts.reduce((t, v) => t + v, 0), propertyLine: f.val };
    });
    facts[ns] = { ...facts[ns], [tag]: { ...def, units: { ...def.units, USD: list } } };
  }
  return changed ? { ...cf, facts } : cf;
}
