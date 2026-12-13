// Server-only: capital allocation and insider trades for one company, from
// the SEC (rules and text in ./capital.js). No AI.
//
//   - Fiscal-year figures come from the XBRL company facts; the result is
//     cached per latest 10-K in guidance_excerpts (service role only).
//   - Form 4 filings from the last 12 months are read one by one and each
//     parsed filing is cached by accession number, so a later visit only
//     reads new ones.
//   - Buyback prices are compared with FinModel estimates the signed-in user
//     saved during each fiscal year (read with the user's own client, so
//     row level security shows only their rows).

import { submissionRows, submissionsUrl, submissionsPageUrl, archiveUrl } from "./promises.js";
import { adminClient, secGetter, pool, readExcerpts, writeExcerpts } from "./promiseStore.js";
import { capitalYears, shareSummary, savedRangeFor, buybackPriceLine, parseForm4, form4XmlName, insiderSummary, WHY } from "./capital.js";

export const CAPITAL_VERSION = 4;   // fiscal-year figures (cache key cap<N>:<10-K>)
export const FORM4_VERSION = 2;     // parsed Form 4 rules (cache key f4v<N>:<accession>)
const MAX_FORM4 = 400;          // at most this many Form 4 filings read per visit
const companyFactsUrl = (cik) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, "0")}.json`;

// Filings from the submissions list, reaching into older pages until the
// cutoff date is covered.
async function filingsSince(cik, since, get) {
  const subs = await get(submissionsUrl(cik));
  if (!subs) return null;
  let rows = submissionRows(subs.filings?.recent);
  for (const page of subs.filings?.files || []) {
    const oldest = rows.length ? rows[rows.length - 1].filed : "9999";
    if (oldest <= since) break;
    if (page.filingTo && page.filingTo < since) break;
    const more = await get(submissionsPageUrl(page.name));
    rows = rows.concat(submissionRows(more));
  }
  return rows;
}

export async function loadCapital(company, { reader = null, env = process.env, db = adminClient(env), now = new Date() } = {}) {
  if (!env.SEC_USER_AGENT) throw new Error("SEC_USER_AGENT is not set");
  const get = secGetter(env.SEC_USER_AGENT);
  const asOf = now.toISOString().slice(0, 10);
  const since = new Date(now.getTime() - 365 * 86400000).toISOString().slice(0, 10);
  const { cik } = company;

  const rows = await filingsSince(cik, since, get);
  if (!rows) throw new Error("SEC filing list unavailable");

  // 1. Fiscal-year figures, cached per latest 10-K.
  const tenK = rows.find((r) => r.form === "10-K");
  const capKey = `cap${CAPITAL_VERSION}:${tenK?.accession || "none"}`;
  let cap = (await readExcerpts(db, cik, [capKey])).get(capKey) || null;
  if (!cap) {
    const facts = await get(companyFactsUrl(cik));
    if (facts) {
      cap = capitalYears(facts);
      await writeExcerpts(db, cik, [{ source_key: capKey, kind: "capital", source: cap }]);
    }
  }

  // 2. Form 4 filings from the last 12 months (a few days' grace: a trade is
  //    reported within two business days).
  const form4 = rows.filter((r) => r.form === "4" && r.filed > since).slice(0, MAX_FORM4);
  const keys = form4.map((f) => `f4v${FORM4_VERSION}:${f.accession}`);
  const cached = await readExcerpts(db, cik, keys);
  const fresh = [];
  const parsed = await pool(form4, 4, async (f, i) => {
    const hit = cached.get(keys[i]);
    if (hit) return hit;
    const xml = await get(`${archiveUrl(cik, f.accession)}/${form4XmlName(f.primaryDocument)}`, "text");
    if (xml == null) return null;
    const p = parseForm4(xml);
    fresh.push({ source_key: keys[i], kind: "form4", source: p });
    return p;
  });
  await writeExcerpts(db, cik, fresh);
  const insiders = insiderSummary(form4.map((f, i) => ({
    parsed: parsed[i], filed: f.filed, accession: f.accession, url: `${archiveUrl(cik, f.accession)}/${f.primaryDocument}`,
  })), { asOf });

  // 3. The user's own saved FinModel estimates, for the buyback comparison.
  let saved = [];
  if (reader) {
    const { data } = await reader.from("saved_valuations").select("method, results, created_at").eq("ticker", company.ticker).order("created_at", { ascending: false }).limit(200);
    saved = (data || [])
      .filter((r) => r.results && !r.results.unavailable && Number.isFinite(r.results.low) && Number.isFinite(r.results.high))
      .map((r) => ({ date: r.created_at.slice(0, 10), low: r.results.low, high: r.results.high, methodName: r.results.methodName || r.method }));
  }
  const years = (cap?.rows || []).map((row) => {
    const range = savedRangeFor(row, saved);
    return { ...row, range, priceLine: buybackPriceLine(row, range) };
  });

  return {
    version: CAPITAL_VERSION,
    asOf,
    shares: cap ? shareSummary(cap) : null,
    years,
    splits: cap?.splits || [],
    insiders,
    form4Read: form4.length,
    form4Capped: rows.filter((r) => r.form === "4" && r.filed > since).length > MAX_FORM4,
    why: WHY,
    tenK: tenK ? { accession: tenK.accession, filed: tenK.filed, url: `${archiveUrl(cik, tenK.accession)}/${tenK.primaryDocument}` } : null,
    factsUrl: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=10-K`,
  };
}
