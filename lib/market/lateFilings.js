// 10-K and 10-Q filings the SEC company facts API doesn't have.
//
// Three causes, seen in December 2026:
// - Joint filers: a parent and its subsidiaries file one combined report
//   (NextEra with Florida Power & Light, Duke Energy with its utilities,
//   Prologis with Prologis LP, most utilities and REITs with an operating
//   partnership). The API files that report's figures under ONE of the
//   filers' CIKs, since 2026 often a subsidiary's, so the parent's company
//   facts stop at an older quarter although it keeps filing.
// - Delay: some filings (Citigroup's 2026 10-Qs, and reports filed in
//   December) aren't in the API weeks after they were filed.
//
// - A single report left out while newer ones are in: Clorox's 10-K for June
//   2026 is missing beside its September 10-Q, which left its 12 months at
//   March 2026.
//
// In each case the figures are in the filing itself: each missing filing's
// XBRL instance is read with lib/market/xbrlInstance.js, which keeps the
// same facts the API would (checked: NextEra's Q3 2026 10-Q gives the same
// 436 facts the API filed under Florida Power & Light), and they are added
// to the company's facts. A combined filing's whole-company figures are the
// parent's: subsidiaries' own figures carry a legal-entity dimension and
// are left out.

import { parseInstance } from "./xbrlInstance.js";
import { instanceUrl } from "./shareClasses.js";

const PERIODIC = /^10-[KQ](\/A)?$|^10-[KQ]T$/;
// At most this many missing filings are read (newest first): a year of 10-Qs.
export const MAX_LATE_FILINGS = 4;

// The company's own 10-K and 10-Q filings, newest first.
export function ownPeriodicFilings(sub) {
  const r = sub?.filings?.recent || {};
  const out = [];
  for (let i = 0; i < (r.form || []).length; i++) {
    if (PERIODIC.test(r.form[i])) {
      out.push({ accession: r.accessionNumber[i], form: r.form[i], filed: r.filingDate[i], period: r.reportDate?.[i] ?? null, primaryDocument: r.primaryDocument?.[i] ?? null });
    }
  }
  return out;
}

// Every accession number with at least one fact.
export function accessionsInFacts(cf) {
  const seen = new Set();
  for (const tags of Object.values(cf?.facts || {})) {
    for (const def of Object.values(tags)) {
      for (const facts of Object.values(def.units || {})) for (const f of facts) seen.add(f.accn);
    }
  }
  return seen;
}

// Filings newer than the newest one the facts have, and the 10-Ks and 10-Qs
// missing among the last GAP_DAYS before it (newest first). Older gaps are
// history the facts never had. An amendment left out isn't a gap: many carry
// no figures. A company with no facts at all isn't handled here.
export const GAP_DAYS = 400;
export function missingPeriodicFilings(sub, cf) {
  const own = ownPeriodicFilings(sub);
  const have = accessionsInFacts(cf);
  if (!have.size) return [];
  const newestPresent = own.findIndex((f) => have.has(f.accession));
  if (newestPresent < 0) return [];
  const since = Date.parse(own[newestPresent].filed) - GAP_DAYS * 86400000;
  return own.filter((f, i) => i < newestPresent || (!have.has(f.accession) && !/A$/.test(f.form) && Date.parse(f.filed) >= since));
}

// Facts from the missing filings' own XBRL, ready for mergeCompanyFacts.
// Returns { add, missing, read }: add is [] when nothing was missing or no
// instance could be read; read lists the accessions that were.
export async function lateFilingFacts(sec, cik, sub, cf) {
  const missing = missingPeriodicFilings(sub, cf).filter((f) => f.primaryDocument).slice(0, MAX_LATE_FILINGS);
  const add = [];
  const read = [];
  for (const f of missing) {
    const xml = await sec.document(instanceUrl(cik, f.accession, f.primaryDocument));
    if (!xml) continue;
    const parsed = parseInstance(xml, f);
    if (!Object.keys(parsed.facts).length) continue;
    add.push({ cik: Number(cik), cf: parsed });
    read.push(f.accession);
  }
  return { add, missing: missing.map((f) => f.accession), read };
}
