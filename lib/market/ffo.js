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
import { hasOwnPropertyLines } from "./capitalSpending.js";
import { ffoFromTables, MAX_UNITS } from "./ffoTables.js";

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
// { add, flow, ownPropertyLines }: flow is what reportedFfo proves its tables
// with; ownPropertyLines, whether the 10-K has property spending under the
// company's own tags (capitalSpending.js).
export async function reitOwnFacts(sec, cik, sub) {
  const own = ownPeriodicFilings(sub).filter((f) => f.primaryDocument);
  const tenK = own.find((f) => /^10-K/.test(f.form));
  const tenQ = own.find((f) => /^10-Q/.test(f.form) && (!tenK || f.filed > tenK.filed));
  const out = [], flow = [];
  let ownPropertyLines = false;
  for (const filing of [tenK, tenQ].filter(Boolean)) {
    const xml = await sec.document(instanceUrl(cik, filing.accession, filing.primaryDocument));
    if (!xml) continue;
    if (filing === tenK) out.push(...ffoCompanyFacts(cik, tenK, reportedFfoFromInstance(xml)));
    out.push(...ownGainFacts(cik, filing, ownGainsFromInstance(xml)));
    flow.push(...flowFactsFromInstance(xml));
    if (filing === tenK) ownPropertyLines = hasOwnPropertyLines(instanceFacts(xml));
  }
  return { add: out, flow, ownPropertyLines };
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

// ── Reported FFO from the text of the filings ────────────────────

const months = (f) => durationMonths(toDay(f.end) - toDay(f.start));
const flowFacts = (cf) => Object.entries(cf?.facts?.["us-gaap"] || {}).flatMap(([tag, def]) => Object.entries(def.units || {})
  .filter(([u]) => u === "USD" || u === "shares").flatMap(([, list]) => list.filter((f) => f.start).map((f) => ({ tag, start: f.start, end: f.end, val: f.val }))));

// A filing's own tagged amounts over a period, for the whole company:
// without a dimension or, for a figure the filing only gives by legal
// entity (Tanger's 10-K puts every figure under Tanger Inc. or its
// partnership), with only that dimension.
export function flowFactsFromInstance(xml) {
  const facts = instanceFacts(xml).filter((f) => f.start && (f.unit === "USD" || f.unit === "shares")
    && (!f.dims.length || (f.dims.length === 1 && /LegalEntityAxis$/.test(f.dims[0][0]))));
  const key = (f) => `${f.tag}|${f.start}|${f.end}`;
  const whole = new Set(facts.filter((f) => !f.dims.length).map(key));
  return facts.filter((f) => !f.dims.length || !whole.has(key(f))).map((f) => ({ tag: f.tag, start: f.start, end: f.end, val: f.val }));
}

// Fourth quarters aren't tagged; a Q4 release's net income is proved by the
// year less its first nine months.
function withFourthQuarters(facts) {
  const ni = facts.filter((f) => /^(NetIncomeLoss|ProfitLoss|NetIncomeLossAvailableToCommonStockholdersBasic)$/.test(f.tag));
  const nine = new Map(ni.filter((f) => months(f) === 9).map((f) => [`${f.tag}|${f.start}`, f]));
  const out = ni.filter((f) => months(f) === 12).flatMap((f) => {
    const n = nine.get(`${f.tag}|${f.start}`);
    return n ? [{ tag: f.tag, start: n.end, end: f.end, val: f.val - n.val, derived: true }] : [];
  });
  return out.length ? [...facts, ...out] : facts;
}

// Earnings releases: 8-Ks reporting results (item 2.02), newest first.
export function earningsReleases(sub) {
  const r = sub?.filings?.recent || {};
  const out = [];
  for (let i = 0; i < (r.form || []).length; i++) {
    if (r.form[i] === "8-K" && /2\.02/.test(r.items?.[i] || "")) out.push({ accession: r.accessionNumber[i], form: "8-K", filed: r.filingDate[i] });
  }
  return out;
}

// An earnings release's exhibits (EX-99.x), as one text.
async function releaseText(sec, cik, filing) {
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.accession.replace(/-/g, "")}/`;
  const index = await sec.document(`${base}${filing.accession}-index.htm`);
  const names = [...String(index || "").matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].filter((r) => /EX-99/i.test(r[0]))
    .map((r) => r[0].match(/href="[^"]*\/([^"\/]+\.html?)"/i)?.[1]).filter(Boolean).slice(0, 3);
  const docs = [];
  for (const n of names) docs.push(await sec.document(base + n));
  return docs.filter(Boolean).join("\n");
}

// Whether two figures cover the same shares: both with partnership units or
// both without, or share counts within 2% of each other's when compared
// with the common shares (Public Storage names its units only in 10-Qs).
const sameBasis = (a, b) => a.units === b.units || (a.ratio && b.ratio && Math.abs(a.ratio / b.ratio - 1) <= 0.02);

// The 12 months to the latest quarter from one filing's or several filings'
// periods: the last fiscal year + the year to date − the same part of last
// year; else the four quarters. null without all the pieces.
export function ffoTtm(periods, end) {
  if (!end) return null;
  const at = (e, m) => periods.find((p) => p.end === e && months(p) === m) ?? null;
  const shift = (e, y) => periods.map((p) => p.end).find((x) => Math.abs(toDay(x) - (toDay(e) - Math.round(365.25 * y))) <= 8) ?? null;
  const year = at(end, 12);
  if (year) return { ...year, how: "12 months" };
  const before = shift(end, 1);
  for (const m of [9, 6, 3]) {
    const now = at(end, m), then = before ? at(before, m) : null;
    const fy = now && periods.find((p) => months(p) === 12 && Math.abs(toDay(p.end) + 1 - toDay(now.start)) <= 8);
    if (!now || !then || !fy) continue;
    const count = (k) => (now[k] && fy[k] ? (now[k] * m + fy[k] * (12 - m)) / 12 : now[k] ?? fy[k] ?? null);
    // One figure for common shares only and another with units can't be added.
    if (!sameBasis(now, fy) || !sameBasis(then, fy)) continue;
    return { ...now, start: then.end, end, val: fy.val + now.val - then.val, ratio: count("ratio"), how: "year + year to date − the same part of last year" };
  }
  const q = [0, 0.25, 0.5, 0.75].map((y) => (y ? shift(end, y) : end)).map((e) => (e ? at(e, 3) : null));
  if (q.every(Boolean) && q.every((x) => sameBasis(x, q[0]))) {
    return { ...q[0], start: q[3].start, val: q.reduce((s, x) => s + x.val, 0), how: "four quarters" };
  }
  return null;
}

// A REIT's own reported FFO for the last three fiscal years and the 12
// months to the latest quarter: { years: [...], ttm, tried }. Each has the
// filing it came from. The 10-K and 10-Q first; when they don't give it, the
// earnings releases filed with the SEC (Realty Income's peers NNN and
// CareTrust only give the table there).
export async function reportedFfo(sec, cik, sub, cf, docs = {}) {
  const own = ownPeriodicFilings(sub).filter((f) => f.primaryDocument);
  const tenKs = own.filter((f) => f.form === "10-K").slice(0, 3);
  const latest = own.find((f) => /^10-[KQ]$/.test(f.form));
  if (!tenKs.length || !latest) return { years: [], ttm: null };
  const facts = withFourthQuarters(flowFacts(cf));
  const fromInstances = docs.facts || [];
  const periods = [];
  const add = (list, filing) => {
    for (const p of list) if (!periods.some((x) => x.end === p.end && months(x) === months(p))) periods.push({ ...p, accession: filing.accession, form: filing.form, filed: filing.filed });
  };
  const url = (f) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${f.accession.replace(/-/g, "")}/${f.primaryDocument}`;
  // The filings' own tagged figures first: over every period the company ever
  // reported, a net income in millions can match two of them by chance.
  const parse = (html, f) => {
    if (fromInstances.length) add(ffoFromTables(html, fromInstances), f);
    add(ffoFromTables(html, [...facts, ...fromInstances]), f);
  };
  const read = async (f) => parse(String(await sec.document(url(f)) || ""), f);
  // The last three fiscal year ends, from the 10-Ks themselves.
  const ends = [0, 1, 2].map((y) => toDay(tenKs[0].period) - Math.round(365.25 * y));
  const has = (e) => periods.some((p) => months(p) === 12 && Math.abs(toDay(p.end) - e) <= 8);
  const end = latest.period;
  const ttm = () => ffoTtm(periods, end);

  if (latest.form === "10-Q") await read(latest);
  await read(tenKs[0]);
  const inPeriodic = periods.length > 0;
  if (inPeriodic && !ends.every(has) && tenKs[1]) await read(tenKs[1]);
  if (!ends.every(has) || !ttm()) {
    const releases = earningsReleases(sub);
    // The release that goes with a period end: the first one filed after it.
    const after = (e) => releases.filter((r) => toDay(r.filed) > e && toDay(r.filed) <= e + 100).at(-1);
    const want = [ttm() ? null : after(toDay(end)), ...ends.map((e) => (has(e) ? null : after(e)))];
    if (!ttm() && latest.form === "10-Q") for (const y of [0.25, 0.5]) want.push(after(toDay(end) - Math.round(365.25 * y)));
    const seen = new Set();
    for (const r of want) {
      if (!r || seen.has(r.accession) || (ends.every(has) && ttm())) continue;
      seen.add(r.accession);
      parse(await releaseText(sec, cik, r), r);
    }
  }
  // Quarterly figures only (SBA): each year is its four quarters, from the
  // releases of the 13 quarters that cover them.
  const near = (e) => periods.find((p) => months(p) === 12 && Math.abs(toDay(p.end) - e) <= 8);
  const quarters = (e) => ffoTtm(periods.filter((p) => months(p) === 3), periods.find((p) => Math.abs(toDay(p.end) - e) <= 8)?.end);
  if (!ends.some(has) && periods.some((p) => months(p) === 3)) {
    const releases = earningsReleases(sub);
    for (let i = 3; i < 13 && !ends.every(quarters); i++) {
      const e = toDay(end) - Math.round(91.31 * i);
      const r = releases.filter((x) => toDay(x.filed) > e + 5 && toDay(x.filed) <= e + 90).at(-1);
      if (r && !periods.some((p) => p.accession === r.accession)) parse(await releaseText(sec, cik, r), r);
    }
  }
  const years = ends.map((e) => near(e) ?? quarters(e)).filter(Boolean);
  return steadyRatio({ years, ttm: ttm() });
}

// Shares and units per common share barely change in three years. A split of
// net income or distributions is only a stand-in for a count, and a weak
// year inflates it (Iron Mountain's 5% in 2025 against 1.6% in 2023), so the
// smallest is used for every period; so too when counts disagree by more
// than 10%. A period without one takes the smallest.
function steadyRatio(read) {
  const list = [...read.years, read.ttm].filter(Boolean);
  const known = list.map((p) => p.ratio).filter((r) => r >= 0.95 && r <= MAX_UNITS);
  if (!known.length) return { years: read.years.map((p) => ({ ...p, ratio: null })), ttm: read.ttm && { ...read.ttm, ratio: null } };
  const low = Math.min(...known), apart = Math.max(...known) / low > 1.1 || list.some((p) => p.ratioFrom === "split");
  const fix = (p) => p && { ...p, ratio: apart || !known.includes(p.ratio) ? low : p.ratio };
  return { years: read.years.map(fix), ttm: fix(read.ttm) };
}

// The reported figures put on the profitInputs rows (xbrl.js) they belong
// to: ffo, ffoTag (the label in the filing), ffoUnits (shares and units per
// common share) and ffoSource { form, accession, filed }.
export function withReportedFfo(inputs, read, ttmEnd = null) {
  const rows = (inputs || []).map((x) => ({ ...x }));
  const put = (p, ttm) => {
    if (!p || !Number.isFinite(p.val)) return;
    let row = rows.find((x) => !!x.ttm === ttm && Math.abs(Date.parse(x.end) - Date.parse(p.end)) <= 20 * 864e5);
    if (!row) rows.push(row = { end: ttm && ttmEnd ? ttmEnd : p.end, ...(ttm ? { ttm: true } : {}) });
    Object.assign(row, { ffo: p.val, ffoTag: p.label, ffoUnits: p.ratio ?? null, ffoShares: p.common ?? null, ffoSource: { form: p.form, accession: p.accession, filed: p.filed } });
  };
  for (const y of read?.years || []) put(y, false);
  put(read?.ttm, true);
  return rows;
}
