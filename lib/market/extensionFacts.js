// Figures a company reports only with its own extension tags, which the SEC
// company facts API leaves out (pipeline/extension-tags.json). NextEra's
// capital spending is one line, "capital expenditures, independent power
// and other investments and nuclear fuel purchases", tagged
// nee:CapitalExpendituresIndependentPowerInvestmentsAndNuclearFuelPurchases.
//
// The latest 10-K (three years of cash flows) and the latest 10-Q (year to
// date, with last year's comparison) are read, and the listed tags' whole-
// company values are added to the company facts under a standard tag, so
// the usual rules build the yearly, quarterly and twelve-month figures.

import { instanceFacts } from "./xbrlInstance.js";
import { instanceUrl } from "./shareClasses.js";
import { ownPeriodicFilings } from "./lateFilings.js";

// Standard tag each kind is filed under (one FinModel already reads).
export const EXTENSION_AS = { capex: "PaymentsToAcquireProductiveAssets" };

// The extension tags' values (summed per period), as company facts.
export function extensionFactsFromInstance(xml, filing, tags, as) {
  const sums = new Map();
  for (const f of instanceFacts(xml)) {
    if (f.dims.length || f.unit !== "USD" || !tags.includes(`${f.prefix}:${f.tag}`)) continue;
    const key = `${f.start ?? ""}|${f.end}`;
    const s = sums.get(key) || { start: f.start, end: f.end, val: 0, tags: new Set() };
    if (s.tags.has(f.tag)) continue; // the same fact repeated
    s.tags.add(f.tag);
    s.val += f.val;
    sums.set(key, s);
  }
  const list = [...sums.values()].map((s) => ({ ...(s.start ? { start: s.start } : {}), end: s.end, val: s.val, accn: filing.accession, form: filing.form, filed: filing.filed }));
  return list.length ? { facts: { "us-gaap": { [as]: { units: { USD: list } } } } } : null;
}

// spec: { capex: ["nee:..."] }. Returns [{ cik, cf }] for mergeCompanyFacts.
export async function extensionFacts(sec, cik, sub, spec) {
  const kinds = Object.keys(EXTENSION_AS).filter((k) => spec?.[k]?.length);
  if (!kinds.length) return [];
  const own = ownPeriodicFilings(sub).filter((f) => f.primaryDocument);
  const tenK = own.find((f) => /^10-K/.test(f.form));
  const tenQ = own.find((f) => /^10-Q/.test(f.form));
  const filings = [tenK, tenQ && (!tenK || tenQ.filed > tenK.filed) ? tenQ : null].filter(Boolean);
  const out = [];
  for (const f of filings) {
    const xml = await sec.document(instanceUrl(cik, f.accession, f.primaryDocument));
    if (!xml) continue;
    for (const k of kinds) {
      const cf = extensionFactsFromInstance(xml, f, spec[k], EXTENSION_AS[k]);
      if (cf) out.push({ cik: Number(cik), cf });
    }
  }
  return out;
}
