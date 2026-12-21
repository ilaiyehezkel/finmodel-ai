// Predecessor companies.
//
// When a company reorganizes under a new holding company (e.g. Exxon Mobil
// Corp → ExxonMobil Holdings Corp in 2026), the new registrant gets a new CIK
// and its SEC data starts almost from scratch. This links the new CIK to its
// predecessor and combines their XBRL history.
//
// Automatic detection:
//   1. The company filed a successor form (8-K12B, 8-K12G3, 8-K15D5).
//   2. That filing's document cites an Exchange Act file number (001-xxxxx or
//      000-xxxxx) other than the company's own.
//   3. EDGAR maps that file number to a company that files 10-Ks.
//   Only an unambiguous result is linked: if the document cites more than one
//   other company (e.g. a merger of equals), nothing is linked and the case
//   is reported for the manual mapping file (pipeline/predecessors.json),
//   which always takes precedence.

export const SUCCESSOR_FORMS = new Set(["8-K12B", "8-K12B/A", "8-K12G3", "8-K12G3/A", "8-K15D5", "8-K15D5/A"]);

// Only filings from this year on can affect a 12-year history window.
export const SUCCESSOR_SINCE = "2013-01-01";

// "1-2256", "001-02256", "0-12345", "000-12345" → "001-02256" / "000-12345"
export function normalizeFileNumber(raw) {
  const m = String(raw).match(/^(0{0,2}[01])-(\d{4,6})$/);
  if (!m) return null;
  return `${m[1].padStart(3, "0")}-${m[2].padStart(5, "0")}`;
}

export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#8209;|&#8211;|&#8212;|&ndash;|&mdash;/gi, "-")
    .replace(/\s+/g, " ");
}

// Exchange Act file numbers in a document, in order of first mention.
export function extractFileNumbers(text) {
  const out = [];
  for (const m of String(text).matchAll(/\b0{0,2}[01]-\d{4,6}\b/g)) {
    const n = normalizeFileNumber(m[0]);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

// The company's own Exchange Act file numbers, from its submissions.
export function ownFileNumbers(sub, pages = []) {
  const nums = new Set();
  for (const r of [sub?.filings?.recent, ...pages]) {
    for (const f of r?.fileNumber || []) {
      const n = normalizeFileNumber(f);
      if (n) nums.add(n);
    }
  }
  return nums;
}

// Successor filings from submissions (recent filings plus older pages).
export function successorFilings(sub, pages = []) {
  const out = [];
  for (const r of [sub?.filings?.recent, ...pages]) {
    (r?.form || []).forEach((form, i) => {
      if (!SUCCESSOR_FORMS.has(form) || r.filingDate[i] < SUCCESSOR_SINCE) return;
      out.push({ form, filed: r.filingDate[i], accession: r.accessionNumber[i], primaryDocument: r.primaryDocument?.[i] });
    });
  }
  return out.sort((a, b) => b.filed.localeCompare(a.filed));
}

// Older submission pages that may hold successor filings in the window.
export function olderPagesToCheck(sub) {
  return (sub?.filings?.files || []).filter((f) => !f.filingTo || f.filingTo >= SUCCESSOR_SINCE).map((f) => f.name);
}

// EDGAR company search (atom) for a file number → the CIK filing under it.
export function parseFileNumberLookup(atom) {
  const m = String(atom || "").match(/<cik>\s*0*(\d+)\s*<\/cik>/i);
  return m ? Number(m[1]) : null;
}

export function documentUrl(cik, accession, primaryDocument) {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/${primaryDocument}`;
}

// sec: { submissionsPage(name), document(url), lookupFileNumber(fileNumber) }
// Returns { status: "linked" | "ambiguous" | "none", predecessorCiks, evidence }.
export async function detectPredecessor(sec, cik, sub, { checkOlderPages = true } = {}) {
  const pages = [];
  if (checkOlderPages) {
    for (const name of olderPagesToCheck(sub)) {
      const page = await sec.submissionsPage(name);
      if (page) pages.push(page);
    }
  }
  const filings = successorFilings(sub, pages);
  if (!filings.length) return { status: "none", predecessorCiks: [], evidence: null };

  const own = ownFileNumbers(sub, pages);
  for (const filing of filings) {
    if (!filing.primaryDocument) continue;
    const html = await sec.document(documentUrl(cik, filing.accession, filing.primaryDocument));
    if (!html) continue;
    const candidates = extractFileNumbers(htmlToText(html)).filter((n) => !own.has(n));
    const predecessors = [];
    for (const fileNumber of candidates) {
      const pc = parseFileNumberLookup(await sec.lookupFileNumber(fileNumber));
      if (pc && pc !== Number(cik) && !predecessors.some((p) => p.cik === pc)) predecessors.push({ cik: pc, fileNumber });
    }
    const evidence = { form: filing.form, filed: filing.filed, accession: filing.accession, predecessors };
    if (predecessors.length === 1) return { status: "linked", predecessorCiks: [predecessors[0].cik], evidence };
    if (predecessors.length > 1) return { status: "ambiguous", predecessorCiks: [], evidence };
  }
  return { status: "none", predecessorCiks: [], evidence: { filings: filings.map((f) => f.accession) } };
}

// Verifying a detected predecessor: after a real reorganization the
// successor's first reports repeat the predecessor's figures as prior-period
// comparatives. A cited company is accepted only when those figures agree:
// for the items below, at least 75% of the periods reported by both (ending
// before the successor filing) must match within 0.5%, with at least 2
// matches. Some mismatches are normal, because the successor restates a few
// comparatives (its restated figures win when the histories are combined).
// A company that is merely mentioned in the filing won't match.
const VERIFY_TAGS = [
  "Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet",
  "NetIncomeLoss", "Assets", "StockholdersEquity",
];
export const MIN_MATCHING_PERIODS = 2;
export const MIN_MATCH_SHARE = 0.75;

// Revenue under any of its tags is one item: a successor often tags it
// differently (QuidelOrtho "Revenues", Quidel "RevenueFromContract...").
const ITEM = { RevenueFromContractWithCustomerExcludingAssessedTax: "Revenues", SalesRevenueNet: "Revenues" };
// Period dates this close are the same period: a successor on a 52/53-week
// calendar reports Quidel's 2020 as 2019-12-30 to 2021-01-03.
export const SAME_PERIOD_DAYS = 7;
const DAY = 86400000;

function verifyFacts(cf, before) {
  const out = new Map();
  for (const tag of VERIFY_TAGS) {
    for (const f of cf?.facts?.["us-gaap"]?.[tag]?.units?.USD || []) {
      if (!/^10-[KQ]/.test(f.form || "") || (before && f.end >= before)) continue;
      const key = `${ITEM[tag] || tag}|${f.start || ""}|${f.end}`;
      const cur = out.get(key);
      if (!cur || f.filed > cur.filed) out.set(key, { ...f, item: ITEM[tag] || tag });
    }
  }
  return [...out.values()];
}

const near = (a, b) => (!a && !b) || (a && b && Math.abs(Date.parse(a) - Date.parse(b)) <= SAME_PERIOD_DAYS * DAY);

export function verifyPredecessor(successorCf, predecessorCf, before) {
  const s = verifyFacts(successorCf, before);
  const byItem = new Map();
  for (const f of verifyFacts(predecessorCf, before)) (byItem.get(f.item) || byItem.set(f.item, []).get(f.item)).push(f);
  let overlaps = 0;
  let matches = 0;
  for (const sf of s) {
    // The same item for the same period (dates within a week), closest end first.
    const pf = (byItem.get(sf.item) || []).filter((p) => near(p.start, sf.start) && near(p.end, sf.end))
      .sort((a, b) => Math.abs(Date.parse(a.end) - Date.parse(sf.end)) - Math.abs(Date.parse(b.end) - Date.parse(sf.end)))[0];
    if (!pf) continue;
    overlaps++;
    const scale = Math.max(Math.abs(sf.val), Math.abs(pf.val), 1);
    if (Math.abs(sf.val - pf.val) / scale <= 0.005) matches++;
  }
  return { overlaps, matches, verified: matches >= MIN_MATCHING_PERIODS && matches / overlaps >= MIN_MATCH_SHARE };
}

// From the cited companies, the one whose figures match the successor's.
// candidates: [{ cik, cf }] → { cik | null, results }
export function pickVerifiedPredecessor(successorCf, candidates, before) {
  const results = candidates.map((c) => ({ cik: c.cik, ...verifyPredecessor(successorCf, c.cf, before) }));
  const ok = results.filter((r) => r.verified);
  return { cik: ok.length === 1 ? ok[0].cik : null, results };
}

// pipeline/predecessors.json → Map(successor CIK → { predecessorCiks, note })
export function loadManualLinks(json) {
  const map = new Map();
  for (const link of json?.links || []) {
    map.set(Number(link.successor_cik), {
      predecessorCiks: (link.predecessor_ciks || []).map(Number),
      ticker: link.ticker,
      note: link.note || "",
    });
  }
  return map;
}

// Combines companyfacts files. Every fact keeps the CIK it was filed under
// (`cik`), so values remain traceable to the right company's filing. When
// both report the same period, extraction keeps the most recently filed
// value, which is the successor's restated comparative.
// A predecessor may carry `before` (ISO date): only its facts for periods
// ending before that date are used (detected links use the successor
// filing date), so it can only add older history.
export function mergeCompanyFacts(primary, predecessors = []) {
  const all = [{ cik: Number(primary?.cik), cf: primary }, ...predecessors];
  const merged = { cik: primary?.cik, entityName: primary?.entityName, facts: {} };
  for (const { cik, cf, before } of all) {
    for (const [ns, tags] of Object.entries(cf?.facts || {})) {
      merged.facts[ns] ||= {};
      for (const [tag, def] of Object.entries(tags)) {
        merged.facts[ns][tag] ||= { units: {} };
        for (const [unit, facts] of Object.entries(def.units || {})) {
          const list = (merged.facts[ns][tag].units[unit] ||= []);
          for (const f of facts) {
            if (before && f.end >= before) continue;
            list.push({ ...f, cik: f.cik ?? Number(cik ?? cf?.cik) });
          }
        }
      }
    }
  }
  return merged;
}
