// Marketable securities counted with cash: short-term and long-term.
//
// Counted: bonds, Treasury bills, deposits and similar debt securities the
// company could sell, current or not. Not counted: shares of other companies
// (NVIDIA's $44.2B of marketable equity securities), investments that don't
// trade, equity method stakes, restricted or segregated investments,
// decommissioning and other trusts.
//
// Read from the balance sheet page (statedDebt.js proves the page first), in
// three steps:
//   1. Lines whose wording or tag says marketable or short-term debt
//      securities are added up, current and noncurrent. They replace the
//      figure from tags only when higher.
//   2. "Long-term investments" can hold stakes, so only the part the notes
//      show as debt securities counts: available-for-sale and
//      held-to-maturity debt, less what is counted as short-term, less what
//      comes due within a year when nothing is counted as short-term.
//   3. Shares inside a marketable line come out when the notes prove it: the
//      line equals debt securities + marketable shares (Meta: $68,102M +
//      $3,125M; Alphabet: $118,380M + $90,384M, of which $75.2B is SpaceX).
// Bonds held against insurance policies, annuities or bank deposits (GE, U-Haul,
// Cigna, Cass) or funded by repurchase agreements (Ellington) aren't spare cash, so nothing is added for them.
// Health insurers count only bonds due within a year (insurerSecurities).
import { FINANCIAL_BUSINESS, isHealthInsurer } from "./securitiesBusiness.js";
import { instanceUrl } from "./shareClasses.js";
import { instanceFacts } from "./xbrlInstance.js";

const local = (tag) => tag.replace(/^[^_]*_/, "");
const ok = (v) => typeof v === "number" && Number.isFinite(v);
const usd = (cf, tag, date) => (cf?.facts?.["us-gaap"]?.[tag]?.units?.USD || []).filter((f) => !f.start && f.end === date).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0]?.val ?? null;
const first = (cf, tags, date) => tags.map((t) => usd(cf, t, date)).find(ok) ?? null;

const DEBT_SECURITIES = /marketable (debt )?securities|short[- ]term (marketable |debt )?(investments?|securities)|debt securities|treasury (bills|securities|notes)|government securities|available[- ]for[- ]sale|held[- ]to[- ]maturity|time deposits|certificates? of deposit/i;
const DEBT_SECURITIES_TAG = /^(ShortTermInvestments|OtherShortTermInvestments|MarketableSecurities(Current|Noncurrent)?|AvailableForSaleSecuritiesDebtSecurities(Current|Noncurrent)?|DebtSecurities(Current|Noncurrent)|DebtSecuritiesAvailableForSale\w*|(DebtSecurities)?HeldToMaturity\w*|CertificatesOfDeposit\w*|TimeDeposits\w*)$/;
const NOT_COUNTED = /equity (securit|invest|method|and other)|\bequities\b|\bstocks?\b|\bshares\b|non-?marketable|strategic|restricted|segregated|affiliat|unconsolidated|joint venture|\btrusts?\b|preferred|customer|client|collateral|\bloans?\b|mortgage|real estate|receivable|consolidated (funds?|investment)|digital assets|crypto|held[- ]for[- ]investment|decommissioning|beneficial interest|retained interest|insurance|deferred compensation|\bpledged|discontinued|held for sale/i;
const NOT_COUNTED_TAG = /Equity|Restricted|Segregated|Trading|Unconsolidated|Affiliate|NonMarketable|Nonmarketable/;
const LONG_TERM_LINE = /^(long[- ]term )?investments?( securities)?( in securities)?$/i;
const LONG_TERM_TAG = /^(LongTermInvestments|Investments|OtherLongTermInvestments)$/;
const clean = (s) => s.replace(/\((see )?notes? \w{1,3}[^)]*\)/gi, " ").replace(/\([^)]*\)/g, " ").replace(/,? (net|at fair value|at amortized cost|current|non-?current|less current portion|net of current portion).*$/i, "").replace(/\s+/g, " ").trim();

const POLICIES = /annuit|contractholder|investment contracts|policy benefits|insurance liabilities/i;
const BANK_DEPOSITS = /^us-gaap_(Deposits|InterestBearingDepositLiabilities\w*|NoninterestBearingDepositLiabilities\w*|SecuritiesSoldUnderAgreementsToRepurchase)$/;

// rows: the page's rows above total assets; below: the rows after it. i: the
// column.
export function securitiesLines(rows, i, below = []) {
  const split = rows.findIndex((r) => r.tag === "us-gaap_AssetsCurrent");
  const out = { current: [], noncurrent: [], mixed: [], ownedStock: 0, restricted: 0, policies: 0, bank: below.some((r) => (BANK_DEPOSITS.test(r.tag) || /^(securities sold under )?(agreements to repurchase|repurchase agreements)/i.test(r.label)) && r.values[i] > 0) };
  for (const r of below) if (r.values[i] > 0 && POLICIES.test(r.label) && !/^total/i.test(r.label)) out.policies += r.values[i];
  rows.forEach((r, n) => {
    const v = r.values[i];
    if (!(v > 0) || /^(total|sub-?total)\b/i.test(r.label) || /\bcash\b/i.test(r.label)) return;
    if (/restricted|segregated/i.test(r.label) && /deposits|investments|securities/i.test(r.label)) out.restricted += v;
    if (/\bother assets\b/i.test(r.label)) return;
    const name = local(r.tag), us = r.tag.startsWith("us-gaap_");
    // Listed shares of other companies on their own line.
    if ((us && /^EquitySecurities(FvNi|FVNI)/.test(name) && !/restricted|trust|deferred compensation/i.test(r.label)) || /^(long[- ]term )?marketable equity (securities|investments)/i.test(r.label)) out.ownedStock += v;
    if (NOT_COUNTED.test(r.label) || (us && NOT_COUNTED_TAG.test(name))) return;
    const line = { label: r.label, tag: r.tag, value: v };
    const late = /long[- ]term|non-?current/i.test(r.label) || /Noncurrent/.test(name) || (split >= 0 && n > split);
    if (us && LONG_TERM_TAG.test(name) && !/marketable|debt securities|short[- ]term/i.test(r.label)) {
      if (LONG_TERM_LINE.test(clean(r.label))) out.mixed.push({ ...line, late });
    } else if (DEBT_SECURITIES.test(r.label) || (us && DEBT_SECURITIES_TAG.test(name))) (late ? out.noncurrent : out.current).push(line);
  });
  return out;
}

const SLACK = 0.01;
export const AFS_TAGS = ["AvailableForSaleSecuritiesDebtSecurities", "DebtSecuritiesAvailableForSaleExcludingAccruedInterest"];
export const HTM_TAGS = ["HeldToMaturitySecurities", "DebtSecuritiesHeldToMaturityAmortizedCostAfterAllowanceForCreditLoss", "HeldToMaturitySecuritiesFairValue"];
export const SHARES_TAGS = ["EquitySecuritiesFvNi", "EquitySecuritiesFvNiCurrentAndNoncurrent"];

// short, long: the figures from tags (or null). lines: securitiesLines().
// notes: { afs, htm, withinYear, shares: [candidates] } at the date.
// Returns { short, long, sharesOut, how } with the figures to count.
export function countedSecurities({ short = null, long = null, lines = null, notes = {} }) {
  const sum = (l) => l.reduce((t, x) => t + x.value, 0);
  const how = [];
  let s = short, l = long;
  const held = lines ? [...lines.current, ...lines.noncurrent, ...lines.mixed] : [];
  if (lines && !lines.bank && !(lines.policies >= 0.5 * sum(held))) {
    const cur = sum(lines.current), non = sum(lines.noncurrent), line = sum(lines.mixed);
    if (cur > (s ?? 0) * 1.005) { s = cur; how.push("short-term lines of the balance sheet"); }
    if (non > (l ?? 0) * 1.005) { l = non; how.push("long-term lines of the balance sheet"); }
    const debt = (notes.afs ?? 0) + (notes.htm ?? 0);
    if (line > 0 && debt > 0 && !(l > 0)) {
      const same = Math.abs(line - debt) <= SLACK * line;
      // Debt securities inside cash equivalents come due within a year.
      const left = same ? line : debt - Math.max(s ?? 0, notes.withinYear ?? 0) - lines.restricted;
      // Stakes that don't trade, when they could sit in this line.
      const stakes = !same && notes.stakes > 0 && notes.stakes < line ? notes.stakes : 0;
      const part = Math.min(line - stakes, left);
      if (same && !(s > 0) && lines.mixed.every((x) => !x.late)) { s = line; how.push("investments, all debt securities"); }
      else if (part > 0.02 * line) { l = part; how.push(part === line ? "long-term investments, all debt securities" : "debt securities within long-term investments"); }
    }
    // A tag can hold the total of both lines (C4 Therapeutics), so together
    // they never exceed what the page shows.
    const page = sum(held);
    // The same total stored as short-term, with its long-term part again. Not
    // when the notes show both amounts (Hyatt keeps the rest in other assets).
    const twice = s > 0 && l > 0 && l <= s && Math.abs(s - page) <= 0.005 * page && !(debt >= 0.98 * (s + l));
    if (twice && !how.length) how.push("long-term part no longer counted twice");
    if (how.length && (s ?? 0) + (l ?? 0) > page * 1.005) {
      s = cur > 0 ? cur : Math.min(s ?? 0, page);
      l = Math.min(l ?? 0, page - s);
    }
  }
  // Shares inside the lines.
  let sharesOut = 0;
  const debt = (notes.afs ?? 0) + (notes.htm ?? 0);
  const total = (s ?? 0) + (l ?? 0);
  if (debt > 0 && total > debt) {
    const e = (notes.shares || []).find((x) => x > 0 && Math.abs(total - debt - x) <= SLACK * x);
    if (e) {
      sharesOut = total - debt;
      const fromShort = Math.min(sharesOut, s ?? 0);
      s = s === null ? null : s - fromShort;
      if (sharesOut > fromShort) l -= sharesOut - fromShort;
      how.push("less shares of other companies");
    }
  }
  return { short: s, long: l, sharesOut, how };
}

function dueSoon(cf, date) {
  const afs = first(cf, ["AvailableForSaleSecuritiesDebtMaturitiesWithinOneYearFairValue", "AvailableForSaleSecuritiesDebtMaturitiesNextRollingTwelveMonthsFairValue"], date);
  if (afs === null) return null;
  return afs + (first(cf, ["HeldToMaturitySecuritiesDebtMaturitiesWithinOneYearNetCarryingAmount", "HeldToMaturitySecuritiesDebtMaturitiesWithinOneYearFairValue"], date) ?? 0);
}

export function securitiesNotes(cf, date, extraShares = [], extraDebt = null) {
  const both = "DebtSecuritiesAvailableForSaleAndHeldToMaturityFairValue";
  const afs = first(cf, AFS_TAGS, date);
  return {
    afs: afs ?? usd(cf, both, date) ?? extraDebt, htm: afs === null && usd(cf, both, date) !== null ? null : first(cf, HTM_TAGS, date),
    stakes: usd(cf, "EquitySecuritiesWithoutReadilyDeterminableFairValueAmount", date),
    withinYear: dueSoon(cf, date),
    shares: [...SHARES_TAGS.map((t) => usd(cf, t, date)).filter(ok), ...extraShares],
  };
}

// A health insurer's bonds due within a year; nothing long-term.
export function insurerSecurities({ short = null, long = null, lines = null, notes = {} }) {
  const line = Math.max(short ?? 0, lines ? lines.current.reduce((t, x) => t + x.value, 0) : 0);
  const due = notes.withinYear;
  const s = line > 0 ? (ok(due) ? Math.min(line, due) : line) : short;
  const how = s !== short || long > 0 ? ["a health insurer: only bonds due within a year"] : [];
  return { short: s, long: long === null ? null : 0, sharesOut: 0, how };
}

// Whether the filing itself must be read for the shares inside a marketable
// line: it is well above the debt securities in the notes, and company facts
// has no figure for shares (Alphabet tags it only by how it is measured).
export function needsShares(short, long, notes) {
  const debt = (notes.afs ?? 0) + (notes.htm ?? 0);
  return debt > 0 && !notes.shares.length && (short ?? 0) + (long ?? 0) > 1.05 * debt;
}

// Marketable shares in the filing's fair value table: totals by the single
// "recurring" member.
export function sharesFromFacts(facts, date) {
  return [...new Set(facts.filter((f) => f.tag === "EquitySecuritiesFvNi" && !f.start && f.end === date && f.dims.length === 1 && /FairValueMeasurementsRecurring/.test(f.dims[0][1])).map((f) => f.val))].filter((v) => v > 0);
}

// Debt securities by type, for a filing that gives no total (Applied
// Materials, Centene). A type that is the sum of the others is dropped; money
// funds and cash aren't securities.
export function debtFromFacts(facts, date) {
  for (const tag of AFS_TAGS) {
    const byType = new Map();
    for (const f of facts) {
      if (f.tag !== tag || f.start || f.end !== date || !(f.val > 0)) continue;
      if (!f.dims.length) return f.val;
      if (f.dims.length === 1 && /FinancialInstrumentAxis|MajorTypesOfDebtAndEquitySecuritiesAxis/.test(f.dims[0][0]) && !/MoneyMarket|Cash|Equity/.test(f.dims[0][1])) byType.set(f.dims[0][1], f.val);
    }
    const values = [...byType.values()];
    if (!values.length) continue;
    const sum = values.reduce((t, v) => t + v, 0), top = Math.max(...values);
    return values.length > 2 && Math.abs(sum - 2 * top) <= 0.01 * top ? top : sum;
  }
  return null;
}

// Reads the filing itself only when company facts leaves a question open:
// a long-term line with no total for debt securities, or shares inside a
// marketable line. Then puts the figures on the latest balance sheet.
export async function readSecurities(sec, cik, extracted, stated, cf, { industry = null } = {}) {
  const bs = extracted.balanceSheet;
  if (!bs || !stated?.securities || !stated.filing || FINANCIAL_BUSINESS.has(industry)) return null;
  const notes = securitiesNotes(cf, bs.date);
  const probe = countedSecurities({ short: bs.short_term_investments?.value ?? null, long: bs.long_term_marketable_securities?.value ?? null, lines: stated.securities, notes });
  const insurer = isHealthInsurer({ cik, industry });
  if (insurer) return applySecurities(extracted, stated, cf, { industry, insurer });
  const noTotal = stated.securities.mixed.length > 0 && notes.afs === null && notes.htm === null;
  let extraShares = [], extraDebt = null;
  if (noTotal || needsShares(probe.short, probe.long, notes)) {
    const facts = instanceFacts(await sec.document(instanceUrl(cik, stated.filing.accession, stated.filing.primaryDocument)));
    extraShares = sharesFromFacts(facts, bs.date);
    if (noTotal) extraDebt = debtFromFacts(facts, bs.date);
  }
  return applySecurities(extracted, stated, cf, { industry, extraShares, extraDebt });
}

export function applySecurities(extracted, stated, cf, { industry = null, extraShares = [], extraDebt = null, insurer = false } = {}) {
  const bs = extracted.balanceSheet;
  if (!bs || FINANCIAL_BUSINESS.has(industry)) return null;
  const short = bs.short_term_investments?.value ?? null, long = bs.long_term_marketable_securities?.value ?? null;
  const r = (insurer ? insurerSecurities : countedSecurities)({ short, long, lines: stated?.securities ?? null, notes: securitiesNotes(cf, bs.date, extraShares, extraDebt) });
  const src = stated?.filing ? { accn: stated.filing.accession, form: stated.filing.form, filed: stated.filing.filed } : null;
  const set = (key, value, tag) => {
    const old = bs[key];
    const entry = { ...(src ?? { accn: old?.accn, form: old?.form, filed: old?.filed }), value, tag, derived: r.how.join(", ") };
    bs[key] = entry;
    for (const p of extracted.periods) if (p.end === bs.date) p.values[key] = entry;
  };
  const owned = r.sharesOut || stated?.securities?.ownedStock || 0;
  if (owned > 0) extracted.ownedStock = { value: owned, date: bs.date };
  if (r.short !== short) set("short_term_investments", r.short, bs.short_term_investments?.tag ?? "ShortTermInvestments");
  if (r.long !== long) set("long_term_marketable_securities", r.long, bs.long_term_marketable_securities?.tag ?? "MarketableSecuritiesNoncurrent");
  return r.short !== short || r.long !== long ? { ...r, from: { short, long } } : null;
}
