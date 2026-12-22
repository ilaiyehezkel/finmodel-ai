// Capital spending tagged PaymentsForCapitalImprovements.
//
// For most companies this is the whole "Capital expenditures" line of the
// cash flow statement under an unusual tag (Corning $1,282M in 2025,
// Gartner, Snap-on). For others it's only a part of the spending, beside
// lines for property, equipment or projects (Churchill Downs' maintenance
// spending beside its $205M of projects), and for property companies it's
// the improvements, beside development and buildings bought. So:
//
// - Banks and mortgage lenders: never (work on foreclosed property).
// - Property companies: improvements + development + property bought +
//   leasing costs, each line once. Not used for a period with a "productive
//   assets" line (CoreCivic's total), nor when the company reports more
//   property spending under its own tags, because the total would be short.
// - Everyone else: as the total, for periods without another line for
//   property, plant or equipment. A filing that gives a larger amount for
//   property and equipment for the same year shows it's a part (GoDaddy's
//   $7M beside $62M in 2016; Penn's maintenance spending beside its
//   projects until 2019): not used for that year, the years before it or
//   the year after. Beside the broad "productive assets" line
//   it's the total only when it's well above it (Ryan Specialty) or
//   when the company has reported it alone (Western Midstream, whose
//   "productive assets" are acquisitions).
//
// These rules work from tags alone. Where the pipeline has read the cash flow
// statement itself (statedSpending.js), its lines are used instead.
//
// The result is a synthetic tag, finmodel:CapitalSpending, whose facts name
// the filing the improvements line came from.
import { MORTGAGE_REITS } from "../valuation/mortgageReits.js";

export const CAPITAL_SPENDING_TAG = "finmodel:CapitalSpending";
const IMPROVEMENTS = "PaymentsForCapitalImprovements";
const PHYSICAL = [
  "PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireOtherPropertyPlantAndEquipment", "PaymentsToAcquireMachineryAndEquipment",
  "PaymentsToAcquireBuildings", "PaymentsToAcquireLand", "PaymentsToAcquireLandHeldForUse", "PaymentsToDevelopRealEstateAssets",
  "PaymentsToAcquireRealEstate", "PaymentsToAcquireCommercialRealEstate", "PaymentsToAcquireOilAndGasPropertyAndEquipment", "PaymentsToExploreAndDevelopOilAndGasProperties",
  "PaymentsToAcquireMiningAssets", "PaymentsToAcquireOilAndGasProperty",
];
const BROAD = ["PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherProductiveAssets"];
// One tag from each group: a filing can give the same amount two names
// (Welltower's $13,914M of properties).
const BUILDING = ["PaymentsToDevelopRealEstateAssets", "PaymentsForConstructionInProcess"];
const BOUGHT = ["PaymentsToAcquireRealEstate", "PaymentsToAcquireCommercialRealEstate", "PaymentsToAcquireResidentialRealEstate", "PaymentsToAcquireOtherRealEstate", "PaymentsToAcquireRealEstateHeldForInvestment",
  // "Real estate acquisitions and deposits", when that's the only line (Service Properties).
  "PaymentsForDepositsOnRealEstateAcquisitions",
  // Buildings (UDR); property bought and developed in one line (Realty
  // Income before 2017, Office Properties Income).
  "PaymentsToAcquireBuildings", "PaymentsToAcquireAndDevelopRealEstate"];
const LAND = ["PaymentsToAcquireLand", "PaymentsToAcquireLandHeldForUse"];
// UDR's "capital expenditures, non-real estate assets".
const FURNITURE = ["PaymentsToAcquireFurnitureAndFixtures"];
// Loans made or bought. A company that puts more into loans than into
// property is a lender (Ellington Financial, Rithm Property Trust): its
// improvements are to foreclosed property.
const LOANS = ["PaymentsToAcquireLoansReceivable", "PaymentsToAcquireLoansHeldForInvestment", "PaymentsForOriginationAndPurchasesOfLoansHeldForSale", "PaymentsForOriginationOfMortgageLoansHeldForSale", "PaymentsToAcquireMortgageNotesReceivable", "PaymentsToAcquireNotesReceivable"];
const OTHER = "PaymentsToAcquireOtherPropertyPlantAndEquipment";
export const BROAD_MULTIPLE = 1.5;
const LEASING = ["PaymentsForLeasingCostsCommissionsAndTenantImprovements"];
const STANDARD_BOUGHT = BOUGHT.slice(0, 2);

const same = (a, b) => Math.abs(a - b) <= 0.01 * Math.max(Math.abs(a), Math.abs(b));
const PERIODIC = /^10-[KQ]T?(\/A)?$/;
const key = (f) => `${f.start}|${f.end}`;
const isYear = (f) => { const d = (Date.parse(f.end) - Date.parse(f.start)) / 86400000; return d > 340 && d < 385; };

// Whether one filing gives both this improvements figure's period and a
// larger amount for property and equipment, or a later filing replaced it
// with a larger one (GoDaddy). A larger amount in an earlier filing doesn't
// count: it can be another company's (Magenta's, before it merged with
// Dianthus). Hotels bought beside improvements (Sunstone) don't either.
const EQUIPMENT = PHYSICAL.filter((t) => !/Land|RealEstate/.test(t));
// The same goes for a year split in two by a change of owner (Bally's 2025:
// $16.4M + $167.9M in the statement, $161.0M of improvements in a note), and
// for a net line that holds the purchases (GEE Group).
const NET_LINES = ["PaymentsForProceedsFromProductiveAssets"];
function besideLarger(g, f) {
  const sameLine = (tag) => (g[tag]?.units?.USD || []).filter((x) => x.start && x.end === f.end && (x.start === f.start || (isYear(f) && x.start > f.start)));
  const own = (g[IMPROVEMENTS]?.units?.USD || []).filter((x) => x.start === f.start && x.end === f.end);
  const filings = new Set(own.map((x) => x.accn));
  const last = own.reduce((d, x) => (String(x.filed) > d ? String(x.filed) : d), "");
  return [...EQUIPMENT, ...NET_LINES].some((t) => sameLine(t).some((x) => (filings.has(x.accn) || String(x.filed) > last) && x.val > f.val && !same(x.val, f.val)));
}

export const isPropertyCompany = ({ industry, sic } = {}) => industry === "REITs" || industry === "Real Estate Services" || Number(sic) === 6798;

// Beside figures read from the statement, the tag rules fill the periods no
// statement was read for (a predecessor's years), when they give the
// statement's own figure (within 1%) in every year both have.
export function withCapitalSpending(cf, opts = {}) {
  if (cf?.lender) return cf;
  const read = cf?.facts?.finmodel?.CapitalSpending?.units?.USD;
  if (!read) return fromTags(cf, opts);
  const { CapitalSpending: _, ...finmodel } = cf.facts.finmodel;
  const tags = fromTags({ ...cf, facts: { ...cf.facts, finmodel } }, opts).facts.finmodel?.CapitalSpending?.units.USD || [];
  const stated = new Map(read.map((f) => [key(f), f]));
  const both = tags.filter((f) => isYear(f) && stated.has(key(f)));
  if (!both.length || !both.every((f) => Math.abs(stated.get(key(f)).val - f.val) <= 0.01 * f.val)) return cf;
  const more = tags.filter((f) => !stated.has(key(f)));
  return more.length ? { ...cf, facts: { ...cf.facts, finmodel: { ...finmodel, CapitalSpending: { units: { USD: [...read, ...more] } } } } } : cf;
}

function fromTags(cf, { industry = null, sic = null, ownPropertyLines = false } = {}) {
  const g = cf?.facts?.["us-gaap"];
  if (!g?.[IMPROVEMENTS] || industry === "Banks" || MORTGAGE_REITS.has(Number(cf.cik))) return cf;
  const series = (tag) => {
    const m = new Map();
    for (const f of g[tag]?.units?.USD || []) {
      if (!f.start || !(PERIODIC.test(f.form) || f.recast) || typeof f.val !== "number") continue;
      const p = m.get(key(f));
      if (!p || String(f.filed) >= String(p.filed)) m.set(key(f), f);
    }
    return m;
  };
  const spent = [...series(IMPROVEMENTS).values()].filter((f) => f.val >= 0);
  const at = (tags, k) => { for (const t of tags) { const f = series1(t).get(k); if (f && f.val !== 0) return f; } return null; };
  const cache = new Map();
  const series1 = (t) => cache.get(t) || cache.set(t, series(t)).get(t);
  let out;
  if (isPropertyCompany({ industry, sic })) {
    if (ownPropertyLines) return cf;
    let lender = false;
    out = spent.flatMap((f) => {
      const k = key(f);
      if (at(BROAD, k)) return [];
      // Development and construction can be one line under two names or two
      // lines (Vornado 2018): the larger one, so nothing counts twice.
      const building = Math.max(0, ...BUILDING.map((t) => at([t], k)?.val ?? 0));
      const furniture = at(FURNITURE, k)?.val ?? 0, leasing = at(LEASING, k)?.val ?? 0, land = at(LAND, k)?.val ?? 0;
      let bought = at(BOUGHT, k)?.val ?? 0;
      // One amount under two names (Vornado's additions to real estate) is
      // one line.
      const twice = bought !== 0 && bought === f.val;
      if (twice) bought = 0;
      // Property under the "other property and equipment" name (Vornado's
      // purchases), unless it repeats what's already counted (Gaming and
      // Leisure Properties, UMH).
      const more = at([OTHER], k)?.val ?? 0;
      const repeats = [f.val, building, bought, f.val + building].some((v) => v && same(v, more));
      const other = more && !repeats ? more : 0;
      // The ordinary sums (concepts.js) already add everything up.
      if (at(STANDARD_BOUGHT, k) && !twice && !land && !furniture && !other && !(building && !at(BUILDING.slice(0, 1), k))) return [];
      if (isYear(f) && (at(LOANS, k)?.val ?? 0) > f.val + building + bought + more) lender = true;
      return [{ ...f, val: f.val + building + bought + leasing + land + furniture + other }];
    });
    if (lender) return cf;
  } else {
    const alone = (f) => !at(PHYSICAL, key(f)) && !at(BROAD, key(f));
    const everAlone = spent.some((f) => isYear(f) && f.val > 0 && alone(f));
    const partUntil = Math.max(...spent.filter((f) => isYear(f) && f.val > 0 && besideLarger(g, f)).map((f) => Date.parse(f.end)), -Infinity) + 370 * 86400000;
    out = spent.filter((f) => {
      if (Date.parse(f.end) <= partUntil) return false;
      if (at(PHYSICAL, key(f))) return false;
      const broad = at(BROAD, key(f));
      return !broad || f.val >= BROAD_MULTIPLE * broad.val || everAlone;
    });
  }
  if (!out.length) return cf;
  return { ...cf, facts: { ...cf.facts, finmodel: { ...cf.facts.finmodel, CapitalSpending: { units: { USD: out } } } } };
}

// Whether a property company's filing has property spending under its own
// tags (American Homes 4 Rent's development, Mid-America's purchases).
// `facts`: instanceFacts (xbrlInstance.js).
const OWN_LINE = /^(PaymentsTo|PaymentsFor|Investments?In)\w*(RealEstate|Propert(y|ies)|Development|CapitalExpenditure|Construction|InvestmentProperty)/;
const NOT_SPENDING = /JointVenture|Unconsolidated|Loan|Note|Securit|Deposit|Interest|Receivable|PriorPeriod|Subsidiar|Proceeds|Partnership|Affiliate|Management/;
// Building work stays spending even when the line also covers a loan
// (Douglas Emmett's development and note receivable).
const BUILDS = /^PaymentsForCapitalDevelopment/;
export function hasOwnPropertyLines(facts) {
  return facts.some((f) => !f.taxonomy && f.unit === "USD" && f.start && !f.dims.length && f.val !== 0 && isYear(f) && OWN_LINE.test(f.tag) && (!NOT_SPENDING.test(f.tag) || BUILDS.test(f.tag)));
}
