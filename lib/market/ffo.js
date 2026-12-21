// Funds from operations (FFO) as a REIT reports it. FFO is the usual profit
// measure for property companies: net income with real estate depreciation
// and amortization added back and gains on property sales taken out. It
// has no standard XBRL tag, and the SEC company facts API leaves out
// companies' own tags, so it's read from the latest 10-K's own XBRL.
//
// Most REITs give FFO only in the text of their 10-K, untagged. A few tag
// it, some in the segment note of a company with one business segment
// (Farmland Partners 2025: fpi:FundsFromOperations, $18.3M, on its single
// reportable segment). Only plain FFO counts: "adjusted", "core" and
// "normalized" FFO add back more, and per-share figures aren't totals.

import { instanceFacts } from "./xbrlInstance.js";
import { instanceUrl } from "./shareClasses.js";
import { ownPeriodicFilings } from "./lateFilings.js";
import { durationMonths, toDay } from "./xbrl.js";
import { FFO_REPORTED_TAG } from "./concepts.js";

// ── Gains tagged only with the company's own tags ────────────────
//
// FFO takes gains on property sales out of net income. Many large REITs tag
// them with their own tags, which the company facts API leaves out, so the
// gain stayed in (Prologis has no standard gain tag after 2017). The names
// say what they are:
// - property: gains on selling real estate or properties. Development
//   properties and land are left in, as Nareit's definition does.
// - net: one line of gains less write-downs.
// - control: gains on taking control of a property or forming a venture.
const DISPOSAL = /^(Total)?(Net)?Gains?(Loss(es)?)?(On|From)(Other)?(Sales?|Dispositions?|Disposals?|SaleTransfer)Of\w*(RealEstate|Propert)/;
const INSURED = /^GainLossOnInsuranceSettlementAndDispositionOfAssets$/;
const NOT_PROPERTY = /Development|Undepreciated|LandNet|HeldForSale|EquityMethod|Impairment|WriteDown|IntangibleAsset|NonControlling|Noncontrolling|Loans?|Tax|PerShare|CashFlowImpact|NonCash/;
const NET = /^(Gains?(Loss(es)?)?On(Sales?|Disposals?)\w*(Impairment|WriteDown)|AcquisitionOfControllingInterest\w*GainOrLossAndImpairmentNet$)/;
const CONTROL = /^((BusinessCombination)?Gains?(Loss(es)?)?(On|From)(ChangeOfControl|ChangeInControl|JointVentureFormation)|PurchasePriceFairValueAdjustmentGainLoss)$/;
export const GAIN_KINDS = {
  "finmodel:PropertySaleGains": (t) => (DISPOSAL.test(t) && !NOT_PROPERTY.test(t)) || INSURED.test(t),
  "finmodel:GainsNetOfImpairments": (t) => NET.test(t),
  "finmodel:ControlGains": (t) => CONTROL.test(t),
};

// [{ to, start, end, val, tag }]: whole-company gains under the company's
// own tags. When several names match, the shortest (the income statement
// line; longer ones are cash flow variants of it).
export function ownGainsFromInstance(xml) {
  const facts = instanceFacts(xml).filter((f) => !f.taxonomy && f.unit === "USD" && f.start && !f.dims.length);
  const out = [];
  for (const [to, is] of Object.entries(GAIN_KINDS)) {
    const names = [...new Set(facts.filter((f) => is(f.tag)).map((f) => f.tag))].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    if (!names.length) continue;
    for (const f of facts) if (f.tag === names[0]) out.push({ to, start: f.start, end: f.end, val: f.val, tag: `${f.prefix}:${f.tag}` });
  }
  return out;
}

// The tag's local name: FundsFromOperations, optionally "attributable to
// common shareholders" or the like.
const FFO_NAME = /^FundsFromOperations(Attributable\w*|Available\w*|ToCommon\w*)?$/;
const SEGMENT_AXIS = "StatementBusinessSegmentsAxis";

// [{ start, end, val, tag }] of 12-month FFO for the whole company: facts
// without a dimension, or on the segment axis when the filing has only one
// segment member for that tag (a company with a single segment).
export function reportedFfoFromInstance(xml) {
  const facts = instanceFacts(xml).filter((f) => !f.taxonomy && FFO_NAME.test(f.tag) && f.unit === "USD" && f.start
    && durationMonths(toDay(f.end) - toDay(f.start)) === 12);
  const byTag = new Map();
  for (const f of facts) (byTag.get(f.tag) || byTag.set(f.tag, []).get(f.tag)).push(f);
  // Prefer the plain name, then the longer ones.
  const tags = [...byTag.keys()].sort((a, b) => a.length - b.length);
  for (const tag of tags) {
    const list = byTag.get(tag);
    const whole = list.filter((f) => !f.dims.length);
    const segs = list.filter((f) => f.dims.length === 1 && f.dims[0][0] === SEGMENT_AXIS);
    const members = new Set(segs.map((f) => f.dims[0][1]));
    const pick = whole.length ? whole : members.size === 1 ? segs : [];
    if (!pick.length) continue;
    const byPeriod = new Map();
    for (const f of pick) byPeriod.set(`${f.start}|${f.end}`, f);
    return [...byPeriod.values()].map((f) => ({ start: f.start, end: f.end, val: f.val, tag: `${f.prefix}:${f.tag}` }));
  }
  return [];
}

// What a REIT's own tags add, as company facts for mergeCompanyFacts: the
// latest 10-K's reported FFO, and gains from the latest 10-K and 10-Q.
export async function reitOwnFacts(sec, cik, sub) {
  const own = ownPeriodicFilings(sub).filter((f) => f.primaryDocument);
  const tenK = own.find((f) => /^10-K/.test(f.form));
  const tenQ = own.find((f) => /^10-Q/.test(f.form) && (!tenK || f.filed > tenK.filed));
  const out = [];
  for (const filing of [tenK, tenQ].filter(Boolean)) {
    const xml = await sec.document(instanceUrl(cik, filing.accession, filing.primaryDocument));
    if (!xml) continue;
    if (filing === tenK) out.push(...ffoCompanyFacts(cik, tenK, reportedFfoFromInstance(xml)));
    out.push(...ownGainFacts(cik, filing, ownGainsFromInstance(xml)));
  }
  return out;
}

export function ownGainFacts(cik, filing, list) {
  if (!list.length) return [];
  const facts = {};
  for (const f of list) {
    const [ns, name] = f.to.split(":");
    const tag = ((facts[ns] ||= {})[name] ||= { units: { USD: [] } });
    tag.units.USD.push({ start: f.start, end: f.end, val: f.val, accn: filing.accession, form: filing.form, filed: filing.filed, sourceTag: f.tag });
  }
  return [{ cik: Number(cik), cf: { facts } }];
}

export function ffoCompanyFacts(cik, filing, list) {
  if (!list.length) return [];
  const [ns, name] = FFO_REPORTED_TAG.split(":");
  const USD = list.map((f) => ({ start: f.start, end: f.end, val: f.val, accn: filing.accession, form: filing.form, filed: filing.filed, sourceTag: f.tag }));
  return [{ cik: Number(cik), cf: { facts: { [ns]: { [name]: { units: { USD } } } } } }];
}
