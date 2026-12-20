// Reads a 10-K or 10-Q's own XBRL instance (the "_htm.xml" file the SEC
// extracts from every inline XBRL filing) into the same shape as the SEC
// company facts API, for filings the API doesn't have yet (see
// lib/market/coRegistrants.js and pipeline/run.mjs).
//
// Like the API, only facts about the whole company are kept: a fact whose
// context has a segment (a dimension such as a business segment, a share
// class or a subsidiary) is left out. Each fact gets the filing's accession
// number, form and filing date.

const TAXONOMIES = [
  [/fasb\.org\/us-gaap\//, "us-gaap"],
  [/xbrl\.sec\.gov\/dei\//, "dei"],
  [/fasb\.org\/srt\//, "srt"],
  [/xbrl\.ifrs\.org\/taxonomy\/[^/]+\/ifrs-full/, "ifrs-full"],
];

const decode = (s) => String(s).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
const local = (qname) => String(qname).replace(/^[^:]*:/, "");

// Namespace prefix → company facts taxonomy name, from the xmlns declarations.
function prefixes(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/xmlns:([\w-]+)\s*=\s*"([^"]+)"/g)) {
    const hit = TAXONOMIES.find(([re]) => re.test(m[2]));
    if (hit) out.set(m[1], hit[1]);
  }
  return out;
}

// Contexts: id → { start, end, dims }. dims lists [axis, member] pairs
// (local names); [] for a fact about the whole company.
function contexts(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<(?:[\w-]+:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?context>/g)) {
    const body = m[2];
    const dims = [...body.matchAll(/<(?:[\w-]+:)?explicitMember\b[^>]*\bdimension="([^"]+)"[^>]*>([^<]+)</g)].map((d) => [local(d[1]), local(d[2].trim())]);
    // A typed dimension or a scenario: never about the whole company.
    const other = /<(?:[\w-]+:)?typedMember\b/.test(body) || /<(?:[\w-]+:)?scenario\b/.test(body);
    if (other || (/<(?:[\w-]+:)?segment\b/.test(body) && !dims.length)) continue;
    const instant = body.match(/<(?:[\w-]+:)?instant>([^<]+)</);
    const start = body.match(/<(?:[\w-]+:)?startDate>([^<]+)</);
    const end = body.match(/<(?:[\w-]+:)?endDate>([^<]+)</);
    if (instant) out.set(m[1], { end: instant[1].trim().slice(0, 10), dims });
    else if (start && end) out.set(m[1], { start: start[1].trim().slice(0, 10), end: end[1].trim().slice(0, 10), dims });
  }
  return out;
}

// Units: id → company facts unit name ("USD", "shares", "USD/shares", "pure").
function units(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<(?:[\w-]+:)?unit\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?unit>/g)) {
    const measures = [...m[2].matchAll(/<(?:[\w-]+:)?measure>([^<]+)</g)].map((x) => local(x[1].trim()));
    const divide = /<(?:[\w-]+:)?divide\b/.test(m[2]);
    out.set(m[1], divide && measures.length === 2 ? `${measures[0]}/${measures[1]}` : measures[0]);
  }
  return out;
}

// Every numeric fact: { prefix, taxonomy (null for the company's own
// extension tags), tag, unit, start, end, dims, val }.
export function instanceFacts(xml) {
  const text = String(xml || "");
  const pre = prefixes(text);
  const ctx = contexts(text);
  const unit = units(text);
  const out = [];
  const re = /<([\w-]+):([\w-]+)\b([^>]*?)(?:\/>|>([^<]*)<\/\1:\2>)/g;
  for (const m of text.matchAll(re)) {
    const attrs = m[3];
    const contextRef = attrs.match(/\bcontextRef="([^"]+)"/)?.[1];
    const period = contextRef && ctx.get(contextRef);
    if (!period || m[4] === undefined || /\bxsi:nil="true"/.test(attrs)) continue;
    const unitRef = attrs.match(/\bunitRef="([^"]+)"/)?.[1];
    if (!unitRef) continue; // text facts (dei:DocumentType and the like)
    const val = Number(decode(m[4]));
    const u = unit.get(unitRef);
    if (!Number.isFinite(val) || !u) continue;
    out.push({ prefix: m[1], taxonomy: pre.get(m[1]) ?? null, tag: m[2], unit: u, start: period.start ?? null, end: period.end, dims: period.dims, val });
  }
  return out;
}

// filing: { accession, form, filed }. Returns { facts: { taxonomy: { tag: { units: { unit: [fact] } } } } }.
export function parseInstance(xml, filing) {
  const facts = {};
  const seen = new Set();
  for (const f of instanceFacts(xml)) {
    if (!f.taxonomy || f.dims.length) continue;
    const { taxonomy, tag, unit: u, val } = f;
    const period = { start: f.start, end: f.end };
    const key = `${taxonomy}|${tag}|${u}|${period.start ?? ""}|${period.end}|${val}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = ((((facts[taxonomy] ||= {})[tag] ||= { units: {} }).units[u]) ||= []);
    list.push({ ...(period.start ? { start: period.start } : {}), end: period.end, val, accn: filing.accession, form: filing.form, filed: filing.filed });
  }
  return { facts };
}
