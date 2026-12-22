// Figures a company tags only under its own name as a legal entity.
//
// A parent and its operating partnership or main subsidiary often file one
// report. Usually the parent's figures carry no dimension and only the
// subsidiary's do. Some reports put the parent's under a legal-entity
// dimension too: every figure in Tanger's 10-Ks (Tanger Inc. beside Tanger
// Properties LP), the balance sheet in Cinemark's reports. SEC company facts
// leaves out every fact with a dimension, so those figures are missing.
//
// They are read from the filing itself. The filing's cover page says which
// entity is which: the company's own cover facts carry no dimension, and
// each other registrant's carry its member. So the parent's member is never
// another registrant's, must give at least MIN_KINDS of the four statements'
// totals, and must be either named like the company, the taxonomy's "parent
// company" in a combined report, or an entity whose figures equal nearly
// all of those the filing gives without a dimension (Cinemark's CnkMember).
// Mid-America's 2017 and 2018 reports put the parent company on the
// consolidated-entities axis instead, where the parent-only schedule also
// lives: used only when the filing gives no total assets without a dimension.
// When it isn't clear, nothing is read.
//
// Its figures replace the same filing's undimensioned ones for the same
// line and period: those come from notes and the parent-only schedule
// (Cinemark's $0 of cash).
import { instanceFacts } from "./xbrlInstance.js";
import { instanceUrl } from "./shareClasses.js";

export const MIN_KINDS = 3;
export const MIN_AGREE = 10;
export const MIN_AGREE_SHARE = 0.9;
export const MAX_ENTITY_FILINGS = 24;
export const MAX_MISSES = 2;
// Amendments often repeat only a part of the report, so they aren't gaps.
const FILING = /^10-[KQ]T?$/;

// What every full report has. A filing in company facts without one of
// these is worth reading.
const EXPECTED = {
  income: ["NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "IncomeLossFromContinuingOperations"],
  assets: ["Assets", "LiabilitiesAndStockholdersEquity"],
  equity: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "PartnersCapital", "PartnersCapitalIncludingPortionAttributableToNoncontrollingInterest", "MembersEquity", "AssetsNet"],
  cashFlow: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
};
const KIND = new Map(Object.entries(EXPECTED).flatMap(([k, tags]) => tags.map((t) => [t, k])));

// 10-K and 10-Q filings in the facts without one of those figures, newest first.
export function filingsWithGaps(cf) {
  const seen = new Map();
  for (const [ns, tags] of Object.entries(cf?.facts || {})) {
    for (const [tag, def] of Object.entries(tags)) {
      for (const list of Object.values(def.units || {})) {
        for (const f of list) {
          if (!FILING.test(f.form)) continue;
          let r = seen.get(f.accn);
          if (!r) seen.set(f.accn, r = { accession: f.accn, form: f.form, filed: f.filed, has: new Set() });
          if (ns === "us-gaap" && KIND.has(tag)) r.has.add(KIND.get(tag));
        }
      }
    }
  }
  return [...seen.values()].filter((r) => r.has.size < Object.keys(EXPECTED).length).sort((a, b) => (a.filed < b.filed ? 1 : -1))
    .map(({ has, ...r }) => ({ ...r, missing: Object.keys(EXPECTED).filter((k) => !has.has(k)) }));
}

const keyOf = (f) => `${f.taxonomy}|${f.tag}|${f.unit}|${f.start ?? ""}|${f.end}`;

const plainName = (s) => String(s).replace(/&amp;/g, "and").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/member$/, "").replace(/(incorporated|inc|corporation|corp|company|co|ltd|limited|plc|trust)$/, "");

// The cover page's registrants: [{ name, member }], member null for the
// filing's own company.
export function registrants(xml) {
  const text = String(xml || "");
  const members = new Map();
  for (const m of text.matchAll(/<(?:[\w-]+:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?context>/g)) {
    const dims = [...m[2].matchAll(/<(?:[\w-]+:)?explicitMember\b[^>]*\bdimension="([^"]+)"[^>]*>([^<]+)</g)];
    if (!dims.length) members.set(m[1], null);
    else if (dims.length === 1) members.set(m[1], dims[0][2].trim().replace(/^[^:]*:/, ""));
  }
  const out = [];
  for (const m of text.matchAll(/<dei:EntityRegistrantName\b([^>]*)>([^<]*)</g)) {
    const c = m[1].match(/\bcontextRef="([^"]+)"/)?.[1];
    if (members.has(c)) out.push({ name: m[2].trim(), member: members.get(c) });
  }
  return out;
}

// Equal apart from the sign and from rounding in the text ("$79.8 million").
const ENTITY_AXES = new Set(["LegalEntityAxis", "ConsolidatedEntitiesAxis"]);
const entityOf = (f) => (f.dims.length === 1 && f.taxonomy && ENTITY_AXES.has(f.dims[0][0]) ? f.dims[0].join("=") : null);
const agrees = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= 0.002 * Math.abs(a);

// The filing's own company as "axis=member", or null.
export function parentEntity(facts, names) {
  const own = names.find((r) => r.member === null)?.name;
  const others = new Set(names.filter((r) => r.member !== null).map((r) => r.member));
  const plain = new Map();
  for (const f of facts) if (!f.dims.length && f.taxonomy) plain.set(keyOf(f), [...(plain.get(keyOf(f)) || []), f.val]);
  const found = new Map();
  for (const f of facts) {
    const m = entityOf(f);
    if (!m || others.has(f.dims[0][1])) continue;
    const s = found.get(m) || { kinds: new Set(), agree: new Set(), differ: new Set() };
    if (KIND.has(f.tag)) s.kinds.add(KIND.get(f.tag));
    const vals = plain.get(keyOf(f));
    if (vals && f.val !== 0) (vals.some((v) => agrees(f.val, v)) ? s.agree : s.differ).add(keyOf(f));
    found.set(m, s);
  }
  const total = facts.some((f) => !f.dims.length && KIND.get(f.tag) === "assets");
  const fit = [...found].filter(([id, s]) => {
    const [axis, m] = id.split("=");
    if (s.kinds.size < MIN_KINDS) return false;
    if (axis !== "LegalEntityAxis") return others.size > 0 && !total && m === "ParentCompanyMember";
    if (own && plainName(m) === plainName(own)) return true;
    if (!others.size) return false;
    return m === "ParentCompanyMember" || (s.agree.size >= MIN_AGREE && s.agree.size >= MIN_AGREE_SHARE * (s.agree.size + s.differ.size));
  });
  // The parent-only schedule sits on the other axis (Cinemark's 10-Ks).
  const legal = fit.filter(([id]) => id.startsWith("LegalEntityAxis="));
  const pick = legal.length ? legal : fit;
  return pick.length === 1 ? pick[0][0] : null;
}

// The parent's facts tagged under its legal entity, in the shape of company
// facts. {} when there are none.
export function parentEntityFacts(xml, filing) {
  const all = instanceFacts(xml);
  const member = parentEntity(all, registrants(xml));
  const facts = {};
  if (!member) return { member: null, facts };
  const seen = new Set();
  for (const f of all) {
    if (entityOf(f) !== member) continue;
    const k = `${keyOf(f)}|${f.val}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const list = ((((facts[f.taxonomy] ||= {})[f.tag] ||= { units: {} }).units[f.unit]) ||= []);
    list.push({ ...(f.start ? { start: f.start } : {}), end: f.end, val: f.val, accn: filing.accession, form: filing.form, filed: filing.filed, legalEntity: member });
  }
  return { member, facts };
}

// A filing's XBRL instance. Filings before 2019 name it after the company
// (skt-20171231.xml), so it's looked up in the filing's index.
export async function instanceXml(sec, cik, filing, primaryDocument = null) {
  if (primaryDocument && /\.html?$/.test(primaryDocument)) {
    const xml = await sec.document(instanceUrl(cik, filing.accession, primaryDocument));
    if (xml) return xml;
  }
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.accession.replace(/-/g, "")}/`;
  const index = await sec.document(`${base}${filing.accession}-index.htm`);
  const name = [...String(index || "").matchAll(/href="[^"]*\/([^"\/]+\.xml)"/g)].map((m) => m[1]).find((n) => !/_(cal|def|lab|pre)\.xml$/.test(n));
  return name ? sec.document(base + name) : null;
}

// Company facts with the parent's figures added, in place of the same
// filing's undimensioned figures for the same line and period.
export function mergeLegalEntity(cf, list) {
  const taken = new Set();
  const each = (facts, fn) => { for (const [ns, tags] of Object.entries(facts)) for (const [tag, def] of Object.entries(tags)) for (const [u, l] of Object.entries(def.units)) for (const f of l) fn(ns, tag, u, f); };
  const id = (ns, tag, u, f) => `${ns}|${tag}|${u}|${f.accn}|${f.start ?? ""}|${f.end}`;
  for (const facts of list) each(facts, (ns, tag, u, f) => taken.add(id(ns, tag, u, f)));
  if (!taken.size) return cf;
  const facts = {};
  const put = (ns, tag, u, f) => ((((facts[ns] ||= {})[tag] ||= { units: {} }).units[u]) ||= []).push(f);
  each(cf.facts, (ns, tag, u, f) => { if (!taken.has(id(ns, tag, u, f))) put(ns, tag, u, f); });
  for (const add of list) each(add, (ns, tag, u, f) => put(ns, tag, u, { ...f, cik: Number(cf.cik) }));
  return { ...cf, facts };
}

// The parent's figures from every filing with a gap, newest first. Stops
// after MAX_MISSES filings in a row that don't tag them this way, so a
// company without the problem costs two filings at most.
export async function legalEntityFacts(sec, cik, sub, cf) {
  const r = sub?.filings?.recent || {};
  const doc = new Map((r.accessionNumber || []).map((a, i) => [a, r.primaryDocument?.[i] ?? null]));
  const add = [], read = [];
  let misses = 0;
  for (const filing of filingsWithGaps(cf).slice(0, MAX_ENTITY_FILINGS)) {
    const xml = await instanceXml(sec, cik, filing, doc.get(filing.accession));
    const { member, facts } = xml ? parentEntityFacts(xml, filing) : { member: null };
    if (!member) { if (++misses >= MAX_MISSES) break; else continue; }
    misses = 0;
    add.push(facts);
    read.push(filing.accession);
  }
  return { add, read };
}
