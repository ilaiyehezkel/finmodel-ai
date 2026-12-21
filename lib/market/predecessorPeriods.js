// Which split years really are a predecessor and a successor period.
//
// lib/market/xbrl.js can add two back-to-back pieces of a year into one
// (combinedStubs), but the dates alone don't say why a year is split. Oramed
// moved its year end from August to December: its filing gives January to
// August 2021 and September to December 2021, which are parts of two
// different fiscal years, not a year split by a reorganization. So a pair is
// combined only when the filing it comes from labels both periods: the first
// "Predecessor", the second "Successor". XBRL company facts don't carry those
// labels, so they're read from the filing's own text.

import { splitPairs } from "./xbrl.js";
import { htmlToText } from "./successors.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

// How far (characters of text) from a period's date its label may be: a
// table heading holds the label, then the period's dates.
export const LABEL_DISTANCE = 400;

// Whether `label` appears near `date` anywhere in the text.
function labelled(text, date, label) {
  const needle = longDate(date).toLowerCase();
  const lower = text.toLowerCase();
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + 1)) {
    if (label.test(text.slice(Math.max(0, i - LABEL_DISTANCE), i + LABEL_DISTANCE))) return true;
  }
  return false;
}

// predecessor's and the second (starting `next`) the successor's. A day
// either way: Diebold tags a few 2023 figures to August 12 instead of 11.
const shift = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
export function labelsPeriods(text, { cut, next }) {
  const t = String(text || "");
  return [0, -1, 1].some((d) => labelled(t, shift(cut, d), /\bpredecessor\b/i) && labelled(t, shift(next, d), /\bsuccessor\b/i));
}

// The filing's main document, found through the company's filing history.
async function filingText(sec, ciks, accn, subs) {
  for (const cik of ciks) {
    const sub = subs.get(cik) ?? await sec.submissions(cik);
    subs.set(cik, sub);
    const find = (r) => {
      const i = (r?.accessionNumber || []).indexOf(accn);
      return i >= 0 ? r.primaryDocument?.[i] : null;
    };
    let doc = find(sub?.filings?.recent);
    for (const f of doc ? [] : sub?.filings?.files || []) {
      doc = find(await sec.submissionsPage(f.name));
      if (doc) break;
    }
    if (doc) {
      const html = await sec.document(`https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accn.replace(/-/g, "")}/${doc}`);
      // Not read: better to keep the stored figures than to drop the year.
      if (!html) throw new Error(`couldn't read filing ${accn} to check its predecessor and successor periods`);
      return htmlToText(html);
    }
  }
  return null;
}

// The company facts with `predecessorPairs` set: the pairs whose filing
// labels them. Companies without a split year (almost all) need no request.
export async function withPredecessorPairs(sec, ciks, cf, { sub = null } = {}) {
  const pairs = splitPairs(cf);
  if (!pairs.length) return { cf, confirmed: [], rejected: [] };
  const subs = new Map(sub ? [[ciks[0], sub]] : []);
  const texts = new Map();
  const confirmed = [], rejected = [];
  for (const p of pairs) {
    if (!texts.has(p.accn)) texts.set(p.accn, await filingText(sec, ciks, p.accn, subs));
    (labelsPeriods(texts.get(p.accn), p) ? confirmed : rejected).push(p);
  }
  return { cf: { ...cf, predecessorPairs: new Set(confirmed.map((p) => p.key)) }, confirmed, rejected };
}
