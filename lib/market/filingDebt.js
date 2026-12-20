// Total debt read from a filing's own XBRL when the company tags its debt
// lines only by business or counterparty, never as a whole-company figure.
// The SEC company facts API keeps only whole-company figures, so for these
// companies the latest balance sheet has no debt at all, although the
// filing shows it (167 companies in December 2026, among them):
//
//   Caterpillar   machinery and its finance arm (Cat Financial) separately:
//                 ProductOrServiceAxis, 2026-09-30 10-Q
//   GM            Automotive and GM Financial: BusinessGroupAxis
//   T-Mobile      long-term debt to third parties and to related parties:
//                 RelatedPartyTransactionsByRelatedPartyAxis
//
// For each debt line FinModel reads (concepts.js DEBT_OPTIONS) that has no
// whole-company figure, the members of one dimension are added up (the
// dimension with the largest total, so a partial one, such as variable
// interest entities alone, isn't taken for the whole). Only facts with a
// single dimension count, so nothing is added twice.
//
// The result is used only if the same reading reproduces the company's
// last fiscal-year debt, from its 10-K, within 1%: a 10-Q's balance sheet
// shows that year-end as its comparison column, tagged the same way. If it
// doesn't match, nothing is used (the debt stays missing and the methods
// that need it are hidden).
//
// Companies that tag debt only with their own extension tags (CoreWeave's
// "recourse" and "non-recourse" debt) are listed in pipeline/extension-tags.json;
// their tags are added up as one total, and checked the same way.

import { instanceFacts } from "./xbrlInstance.js";
import { DEBT_OPTIONS } from "./concepts.js";
import { debtAt, FINANCE_LEASE_TAGS } from "./xbrl.js";

export const DEBT_MATCH = 0.01;
const COMBINED = "DebtLongtermAndShorttermCombinedAmount";

const DEBT_TAGS = [...new Set([
  ...DEBT_OPTIONS.flatMap((o) => [
    ...o.required,
    ...o.optional.flatMap((g) => (Array.isArray(g) ? g : [...g.tags, ...g.unless])),
  ]),
  // Finance leases count as debt (lib/market/xbrl.js withFinanceLeases).
  ...Object.values(FINANCE_LEASE_TAGS),
])];

// Whole-company values for one date: the reported figure, else the largest
// single-dimension total. Returns Map tag → { val, how }.
function linesAt(facts, end) {
  const out = new Map();
  for (const tag of DEBT_TAGS) {
    const at = facts.filter((f) => f.taxonomy === "us-gaap" && f.tag === tag && f.unit === "USD" && !f.start && f.end === end);
    const whole = at.find((f) => !f.dims.length);
    if (whole) { out.set(tag, { val: whole.val, how: null }); continue; }
    const byAxis = new Map();
    for (const f of at) {
      if (f.dims.length !== 1) continue;
      const [axis, member] = f.dims[0];
      const members = byAxis.get(axis) || new Map();
      members.set(member, f.val);
      byAxis.set(axis, members);
    }
    let best = null;
    for (const [axis, members] of byAxis) {
      const total = [...members.values()].reduce((t, v) => t + v, 0);
      if (!best || total > best.val) best = { val: total, how: `${axis}: ${[...members.keys()].join(" + ")}` };
    }
    if (best) out.set(tag, best);
  }
  return out;
}

// The company's own extension tags (pipeline/extension-tags.json), added up.
function extensionTotal(facts, end, tags) {
  let sum = 0;
  let found = 0;
  for (const name of tags) {
    const [prefix, tag] = name.split(":");
    const f = facts.find((x) => x.prefix === prefix && x.tag === tag && x.unit === "USD" && !x.start && x.end === end && !x.dims.length);
    if (f) { sum += f.val; found++; }
  }
  return found ? { val: sum, how: `sum of ${tags.join(" + ")}` } : null;
}

// Company facts shape for one date's lines, so the normal debt rules apply.
function asCompanyFacts(lines, end, filing) {
  const facts = { "us-gaap": {} };
  for (const [tag, { val }] of lines) {
    facts["us-gaap"][tag] = { units: { USD: [{ end, val, accn: filing.accession, form: filing.form, filed: filing.filed }] } };
  }
  return { facts };
}

function debtFor(facts, end, filing, extensionTags) {
  const lines = linesAt(facts, end);
  if (extensionTags?.length) {
    const ext = extensionTotal(facts, end, extensionTags);
    if (ext) lines.set(COMBINED, ext);
  }
  if (![...lines.values()].some((l) => l.how)) return { debt: null, lines };
  const d = debtAt(asCompanyFacts(lines, end, filing), end);
  return { debt: d, lines };
}

// xml: the filing's XBRL instance. filing: { accession, form, filed }.
// balanceSheetDate: the date to read. fyEnd / fyDebt: the last fiscal year
// end and its debt from the 10-K (the check). extensionTags: from
// pipeline/extension-tags.json ("debt") for this company, if listed.
// Returns { value, tag, how, check } or { value: null, reason }.
export function debtFromFiling(xml, { filing, balanceSheetDate, fyEnd, fyDebt, extensionTags = null }) {
  if (!(fyDebt > 0) || !fyEnd) return { value: null, reason: "no fiscal-year debt to check against" };
  const facts = instanceFacts(xml);
  const now = debtFor(facts, balanceSheetDate, filing, extensionTags);
  if (!now.debt) return { value: null, reason: "no debt lines by business or counterparty in the filing" };
  const then = debtFor(facts, fyEnd, filing, extensionTags);
  const check = then.debt ? then.debt.value / fyDebt - 1 : null;
  if (check === null || Math.abs(check) > DEBT_MATCH) {
    return { value: null, reason: `the same reading gives ${then.debt ? `$${(then.debt.value / 1e9).toFixed(2)}B` : "nothing"} at ${fyEnd}, against $${(fyDebt / 1e9).toFixed(2)}B in the 10-K` };
  }
  const used = now.debt.tag.split("+");
  const how = used.map((t) => `${t}${now.lines.get(t)?.how ? ` (${now.lines.get(t).how})` : ""}`).join(" + ");
  return { value: now.debt.value, tag: now.debt.tag, how, check, lines: Object.fromEntries([...now.lines].filter(([t]) => used.includes(t)).map(([t, l]) => [t, l.val])) };
}

// Where the 10-K says its finance lease liabilities sit on the balance
// sheet (us-gaap:FinanceLeaseLiability…StatementOfFinancialPositionExtensibleList,
// a text fact the company facts API leaves out): the line names, e.g.
// ["LongTermDebtCurrent", "LongTermDebtNoncurrent"] for Duke Energy,
// ["OtherLiabilitiesCurrent", "OtherLiabilitiesNoncurrent"] for Costco.
export function financeLeaseLocation(xml) {
  const out = new Set();
  const re = /<[\w-]+:FinanceLeaseLiability(?:Current|Noncurrent)?StatementOfFinancialPositionExtensibleList\b[^>]*>([^<]*)</g;
  for (const m of String(xml || "").matchAll(re)) {
    for (const item of m[1].trim().split(/\s+/)) if (item) out.add(item.replace(/^.*#/, "").replace(/^[\w-]+:|^[\w-]+_/, ""));
  }
  return [...out];
}

// A balance-sheet line FinModel already reads as debt.
const DEBT_LINE = /^(LongTermDebt|DebtCurrent|DebtLongterm|ShortTermBorrowings|CommercialPaper|NotesPayable|LongTermNotes|OtherLongTermDebt|OtherShortTermBorrowings|SeniorNotes|SecuredDebt|UnsecuredDebt|LoansPayable|LineOfCredit)/;
export const leasesInsideDebt = (lines) => lines.some((l) => DEBT_LINE.test(l));

// Takes back the finance leases xbrl.js added to debt (every period), when
// the 10-K says they are already inside the debt lines.
export function removeAddedFinanceLeases(extracted) {
  const strip = (v) => {
    if (!(v?.financeLeases > 0)) return v;
    const tag = v.tag.split("+").filter((t) => !/^FinanceLease/.test(t)).join("+");
    const derived = v.derived === "debt + finance leases" ? null : String(v.derived || "").replace(/ \+ finance leases$/, "") || null;
    const { financeLeases, ...rest } = v;
    return { ...rest, value: v.value - financeLeases, tag, derived };
  };
  for (const p of extracted.periods) p.values.total_debt = strip(p.values.total_debt);
  if (extracted.balanceSheet) extracted.balanceSheet.total_debt = strip(extracted.balanceSheet.total_debt);
}
