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

// The latest 10-K's reported FFO, as company facts for mergeCompanyFacts
// ([{ cik, cf }], empty when the filing doesn't tag it).
export async function reportedFfo(sec, cik, sub) {
  const tenK = ownPeriodicFilings(sub).find((f) => /^10-K/.test(f.form) && f.primaryDocument);
  if (!tenK) return [];
  const xml = await sec.document(instanceUrl(cik, tenK.accession, tenK.primaryDocument));
  return ffoCompanyFacts(cik, tenK, xml ? reportedFfoFromInstance(xml) : []);
}

export function ffoCompanyFacts(cik, filing, list) {
  if (!list.length) return [];
  const [ns, name] = FFO_REPORTED_TAG.split(":");
  const USD = list.map((f) => ({ start: f.start, end: f.end, val: f.val, accn: filing.accession, form: filing.form, filed: filing.filed, sourceTag: f.tag }));
  return [{ cik: Number(cik), cf: { facts: { [ns]: { [name]: { units: { USD } } } } } }];
}
