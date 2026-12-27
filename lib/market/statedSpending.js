// Capital spending read line by line from the cash flow statement.
//
// Property companies split it over several lines (development, buildings
// bought, improvements, leasing costs), under tags that mean different things
// from company to company, some of them the company's own, which SEC company
// facts leaves out. Tags alone can't tell a statement line from a figure in a
// note, or two lines from one line under two names: Tanger's $5.9M of other
// assets was taken for its whole spending beside $90.2M of building and
// $183.0M of property bought. So the statement is read as the SEC renders it
// (the R page of the filing), where each line appears once, with its wording.
//
// Used for property companies, and for companies that tag spending as capital
// improvements (capitalSpending.js), where the question is whether that's the
// whole. Not for banks and mortgage lenders.
//
// Counted: money spent on property, buildings, land, equipment, construction,
// improvements and leasing costs. Not counted: loans, stakes in joint
// ventures and other companies, companies bought (tagged as business
// combinations), securities, deposits on their own, software and other
// intangibles, as for every other company.
//
// A column is used only when its net investing cash flow equals the one in
// company facts for exactly that period, which proves the company, the period
// and the units (when company facts has the figure).
import { MORTGAGE_REITS } from "../valuation/mortgageReits.js";
import { isPropertyCompany } from "./capitalSpending.js";
import { ownPeriodicFilings } from "./lateFilings.js";

const NET_INVESTING = /^us-gaap_NetCashProvidedByUsedInInvestingActivities(ContinuingOperations)?$/;
const NET_OPERATING = /^us-gaap_NetCashProvidedByUsedInOperatingActivities(ContinuingOperations)?$/;

const PROPERTY_TAG = /RealEstate|Propert(y|ies)|Buildings|Land(HeldForUse|HeldForDevelopment)?$|Development|Construction|CapitalImprovement|CapitalExpenditure|EligibleImprovements|TenantImprovement|LeasingCost|LeaseCost|LeaseAcquisitionCost|LeasingCommission|DeferredLeasing|Commissions$|FurnitureAndFixtures|MachineryAndEquipment|MiningAssets|ProductiveAssets|PaymentsToAcquireProjects|TangibleAssets|OilAndGas|LeaseholdInterest|EquipmentOnLease/;
const NOT_PROPERTY_TAG = /Allowance|Distribution|JointVenture|Unconsolidated|EquityMethod|Loan|Note(s)?(Receivable|Payable)|Mortgage|Securit|Subsidiar|Affiliate|Partners|Business(es)?(Net|Gross|And|Combination)|Intangible|Software|ResearchAndDevelopment|InProcessResearch|Proceeds|InsuranceRecover|Escrow|Restricted|Interest(In|Paid|Costs)|MinorityInterest|Derivative|Lease(Receivable|sFinancing)|InvestmentInLeases/;
const NOT_PROPERTY_LABEL = /^(increase|decrease|change)s? in other assets|real estate ventures?|joint venture|unconsolidated|equity method|real estate debt|loans?\b|notes? receivable|mortgage|securities|escrow|proceeds|insurance|\bsales? of|software|intangible|licen[sc]e|patent|franchise development|in-process research|business(es)? (acqui|combin)|noncontrolling|financing receivable|direct financing|sales-type|tenancy.in.common|(acquisition|acquired).*(compan|subsidiar)/i;
const LEASING_LABEL = /leas(e|ing) (costs?|commissions?|acquisition costs?|origination)|tenant improvements|tenant allowances/i;
// Tags that always mean property. Their wording may name what came with it
// (lease intangibles, a mortgage taken over: Public Storage, UDR), so only
// wording that says it's something else rules them out.
const CORE = /^(PaymentsToAcquire(RealEstate(HeldForInvestment|AndIntangibleAssets)?|(Commercial|Residential|Other)RealEstate|AndDevelopRealEstate|PropertyPlantAndEquipment\w*|Land(HeldForUse)?|Buildings|Timberlands)|PaymentsToDevelopRealEstateAssets|PaymentsForCapitalImprovements|PaymentsForConstructionInProcess|PaymentsForBuildingImprovements|RedevelopmentExpenditures|PaymentsFor(ProductiveAssets|RealEstateAcquisitions|DevelopmentOfRealEstate\w*))$/;
const NOT_CORE_LABEL = /real estate ventures?|joint ventures?|unconsolidated|equity method|\bloans\b|notes? receivable|securities|real estate debt|sales-type|financing receivable|\bproceeds from|\bsales? of|research/i;
// "Real estate and joint ventures" tags hold either: the wording decides.
const RENTAL_LABEL = /(acquisitions?|purchases?) of .*(rental propert|real estate assets|propert(y|ies)\b)/i;
const PROPERTY_WORDS = /\b(propert(y|ies)|real estate|land|buildings?)\b/i;
const IMPROVED = /\b(improvements?|additions?) .*\b(propert(y|ies)|real estate|buildings?|hotels?)\b/i;
const DEPOSIT = /deposit/i;
const PROPERTY_BOUGHT = /(acquisitions?|purchases?) of (\w+ ){0,3}(propert(y|ies)|real estate|hotels?|buildings?)\b/i;
const PURCHASE = /acquisition|purchase|acquire/i;
// Beside a "capital expenditures" line, assets bought in a deal (Ryan
// Specialty, Lantheus, SandRidge) aren't capital spending.
const DEAL = /ProductiveAssets/;
const DEAL_LABEL = /acqui/i;
const OIL = /OilAndGas/;
const LOANS = /Loan|NotesReceivable|Mortgage/;
const NOT_LOANS = /Proceeds|Repayment|Collection|RelatedPart|Affiliate/;

const strip = (s) => String(s).replace(/<[^>]+>/g, " ").replace(/&#160;|&nbsp;|&#xA0;/g, " ").replace(/&#8217;|&#39;/g, "'").replace(/&#821[12];/g, "-").replace(/&amp;/g, "&").replace(/&#x?\w+;/g, " ").replace(/\s+/g, " ").trim();

// One R page: { columns: [{ months, end }], rows: [{ tag, label, values }] }.
export function parseStatement(html) {
  const h = String(html || "");
  const title = strip(h.match(/<th class="tl"[^>]*>([\s\S]*?)<\/th>/)?.[1] || "");
  const unit = /in Millions/i.test(title) ? 1e6 : /in Thousands/i.test(title) ? 1e3 : 1;
  const spans = [], dates = [];
  for (const m of h.matchAll(/<th class="th"([^>]*)>([\s\S]*?)<\/th>/g)) {
    const text = strip(m[2]);
    const n = Number(m[1].match(/colspan="(\d+)"/)?.[1] || 1);
    const months = text.match(/^(\d+) Months? Ended/i)?.[1];
    if (months) for (let i = 0; i < n; i++) spans.push(Number(months));
    else {
      const d = text.match(/([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}), (\d{4})/);
      const month = d && ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(d[1]) + 1;
      if (month) dates.push(`${d[3]}-${String(month).padStart(2, "0")}-${d[2].padStart(2, "0")}`);
      else if (/\[|USD/.test(text) === false && text) dates.push(null);
    }
  }
  const columns = dates.map((end, i) => ({ end, months: spans[i] ?? null }));
  const rows = [];
  for (const m of h.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const tag = m[1].match(/defref_([\w.-]+)/)?.[1];
    if (!tag) continue;
    const label = strip(m[1].match(/<a\b[^>]*>([\s\S]*?)<\/a>/)?.[1] || "");
    // Footnote columns ("fn") are left out, as their headings are.
    const values = [...m[1].matchAll(/<td class="(?:nump|num|text)"[^>]*>([\s\S]*?)<\/td>/g)].map((x) => {
      const t = strip(x[1]);
      const n = Number(t.replace(/[$,()\s]/g, ""));
      return /\d/.test(t) && Number.isFinite(n) ? (t.includes("(") ? -n : n) * unit : null;
    });
    rows.push({ tag, label, values });
  }
  return { columns, rows, unit };
}

// Whether a statement line is spending on property or equipment.
export function isSpendingLine({ tag, label: wording }) {
  // Mid-America tags its apartments' "Development costs" ($272M in 2025) as
  // research bought. A drug maker's line says research.
  if (/InProcessResearchAndDevelopment$/.test(tag) && /^development costs$/i.test(wording)) return true;
  // "Payments for (proceeds from)" is a net line, not proceeds.
  const name = tag.replace(/^[^_]*_/, "").replace(/^(PaymentsForProceedsFrom|ProceedsFromPaymentsFor)(?=\w)/, "PaymentsFor");
  // Property bought with its lease intangibles is property (CTO Realty,
  // Generation Income Properties).
  const label = PROPERTY_WORDS.test(wording.split(/intangible/i)[0]) ? wording.replace(/(and |, |other )*intangible[\w ]*/gi, " ") : wording;
  // Hotel improvements under a tag for other assets (InnSuites).
  if (/PurchaseOfOtherAssets/.test(name)) return IMPROVED.test(label);
  if (LEASING_LABEL.test(label) && !/receivable|liabilit|proceeds/i.test(label)) return true;
  // Work paid for by the managers of its hotels (Service Properties).
  if (/ManagersPurchases/.test(name)) return true;
  // Property bought, under a tag for businesses (Xenia's hotels).
  if (/Businesses/.test(name) && PROPERTY_BOUGHT.test(label) && !NOT_PROPERTY_LABEL.test(label)) return true;
  if (CORE.test(name) && !DEPOSIT.test(label)) return !NOT_CORE_LABEL.test(label);
  if (name === "PaymentsToAcquireRealEstateAndRealEstateJointVentures") return RENTAL_LABEL.test(label) && !NOT_CORE_LABEL.test(label);
  // A company bought, under a broad tag (Extra Space's SmartStop).
  if (DEAL.test(name) && /net of cash acquired/i.test(label)) return false;
  if (!PROPERTY_TAG.test(name) || NOT_PROPERTY_TAG.test(name) || NOT_PROPERTY_LABEL.test(label)) return false;
  // A deposit alone isn't property bought; "acquisitions and deposits" is.
  if (DEPOSIT.test(name + label) && !(DEPOSIT.test(label) && PURCHASE.test(label.replace(/deposits? (on|for|in|related)\b.*|acquisition(-related)? deposits?|purchase deposits?/gi, "")))) return false;
  return true;
}

// How a column's amounts read as cash in (+) or out (-). Payments are usually
// printed negative. Some statements print every payment positive (Crown
// Castle, Keurig Dr Pepper), some a single line (EPR's property bought): the
// signs are the ones that add up to net investing cash flow. When nothing
// adds up (a subtotal between the lines), a payment is money out.
const PAYMENT = /^us-gaap_Payments(To|For)(?!Proceeds)/;
function signs(above, net, i, unit = 1) {
  const printed = (r) => r.values[i] ?? 0;
  const paid = (r) => (PAYMENT.test(r.tag) || isSpendingLine(r) ? -Math.abs(printed(r)) : printed(r));
  // Payments and net lines positive, proceeds negative.
  const turned = (r) => -printed(r);
  const adds = (f) => Math.abs(above.reduce((s, r) => s + f(r), 0) - (net ?? 0)) <= (above.length + 1) * unit;
  return [printed, turned, paid].find(adds) ?? paid;
}

// The rows under the investing headings.
function investingBlocks(rows) {
  let on = false;
  return rows.filter((r) => {
    if (/Abstract$|Axis$/.test(r.tag)) { on = /InvestingActivitiesAbstract$/.test(r.tag); return false; }
    return on;
  });
}

// The spending lines of a statement's investing section, per column:
// [{ end, months, net, lines: [{ tag, label, value }], total }].
export function statedColumns(page, { property = true } = {}) {
  const { columns, rows } = page;
  const to = rows.findIndex((r) => NET_INVESTING.test(r.tag));
  if (to < 0) return [];
  const from = rows.slice(0, to).findLastIndex((r) => NET_OPERATING.test(r.tag));
  const section = rows.slice(from + 1, to).filter(isSpendingLine);
  const loanRows = rows.slice(from + 1, to).filter((r) => LOANS.test(r.tag) && !NOT_LOANS.test(r.tag));
  // Lines given only by part of the company (Valero's variable interest
  // entities, Genie's kinds of equipment) come below the statement, under a
  // heading each. They count when they are exactly what the lines above leave
  // out of net investing cash flow.
  const axis = rows.findIndex((r, i) => i > to && /Axis$/.test(r.tag));
  const below = axis < 0 ? [] : investingBlocks(rows.slice(axis));
  const parts = below.filter(isSpendingLine);
  const above = rows.slice(from + 1, to);
  const sign = columns.map((_, i) => signs(above, rows[to].values[i], i, page.unit));
  const partsFit = (i) => {
    const sum = (rs) => rs.reduce((s, r) => s + sign[i](r), 0);
    const gap = (rows[to].values[i] ?? 0) - sum(above);
    // With or without what was sold under the same headings (Rayonier's
    // large timberland sales).
    // No gap: the lines below repeat the statement (Kimco's partnership).
    const slack = 0.01 * Math.abs(sum(parts)) + 2 * (page.unit ?? 1);
    return sum(parts) < 0 && Math.abs(gap) > slack && [parts, below].some((rs) => Math.abs(gap - sum(rs)) <= slack);
  };
  return columns.map((c, i) => {
    const fit = parts.length > 0 && partsFit(i);
    let lines = (fit ? [...section, ...parts] : section).map((r) => ({ tag: r.tag, label: r.label, value: -sign[i](r) })).filter((l) => l.value > 0);
    const loans = loanRows.reduce((s, r) => s + Math.max(0, -sign[i](r)), 0);
    const plain = lines.filter((l) => !((DEAL.test(l.tag) || OIL.test(l.tag)) && DEAL_LABEL.test(l.label)));
    if (!property && plain.length) lines = plain;
    return { ...c, net: rows[to].values[i] ?? null, loans, reported: section.length > 0 || fit, lines, total: lines.reduce((s, l) => s + l.value, 0) };
  }).filter((c) => c.end && [3, 6, 9, 12].includes(c.months) && c.net !== null);
}

const SPENDING_TAGS = ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsToAcquireRealEstate", "PaymentsToAcquireRealEstateHeldForInvestment", "PaymentsToDevelopRealEstateAssets", "PaymentsForCapitalImprovements"];
const DAY = 86400000;
const days = (f) => (Date.parse(f.end) - Date.parse(f.start)) / DAY;
const monthsOf = (f) => { const d = days(f); return d >= 80 && d <= 100 ? 3 : d >= 170 && d <= 190 ? 6 : d >= 260 && d <= 285 ? 9 : d >= 350 && d <= 380 ? 12 : null; };
const NET_TAGS = ["NetCashProvidedByUsedInInvestingActivities", "NetCashProvidedByUsedInInvestingActivitiesContinuingOperations"];

// The period of a column from company facts: the net investing cash flow
// ending within a week of it, over as many months, with the same value.
// undefined: the figure is there and differs. null: no figure to compare.
function matchPeriod(cf, c, unit) {
  const g = cf?.facts?.["us-gaap"] || {};
  const all = NET_TAGS.flatMap((t) => g[t]?.units?.USD || []).filter((f) => f.start && Math.abs(Date.parse(f.end) - Date.parse(c.end)) <= 7 * DAY && monthsOf(f) === c.months);
  if (!all.length) return null;
  return all.find((f) => Math.abs(f.val - c.net) <= Math.max(unit, 1)) ?? undefined;
}

function computedStart(end, months) {
  const [y, m] = end.split("-").map(Number);
  return new Date(Date.UTC(y, m - months, 1)).toISOString().slice(0, 10);
}

// The filing's cash flow statement, as { columns }, or null.
async function readStatement(sec, cik, filing, cf, property) {
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.accession.replace(/-/g, "")}/`;
  const summary = await sec.document(`${base}FilingSummary.xml`);
  const pages = [...String(summary || "").matchAll(/<Report\b[\s\S]*?<\/Report>/g)]
    .map((m) => ({ name: m[0].match(/<ShortName>([^<]*)/)?.[1] || "", file: m[0].match(/<HtmlFileName>([^<]*)/)?.[1] }))
    .filter((r) => r.file && /cash ?flow/i.test(r.name) && !/parenthetical|supplement|\(details?|\(tables?\)|polic|hedg/i.test(r.name)).slice(0, 3);
  for (const p of pages) {
    const page = parseStatement(await sec.document(base + p.file));
    const out = [];
    for (const c of statedColumns(page, { property })) {
      const f = matchPeriod(cf, c, page.unit);
      if (f === undefined) continue;
      out.push({ ...c, start: f?.start ?? computedStart(c.end, c.months), end: f?.end ?? c.end });
    }
    if (out.length) return out;
  }
  return null;
}

export const MAX_STATEMENTS = 6;

export function needsStatement(cf, { industry = null, sic = null } = {}) {
  if (!cf?.facts || industry === "Banks" || MORTGAGE_REITS.has(Number(cf.cik))) return false;
  return isPropertyCompany({ industry, sic }) || !!cf.facts["us-gaap"]?.PaymentsForCapitalImprovements;
}

// Annual reports older than the SEC's list of recent filings (Entergy's and
// Gartner's goes back six years), as company facts names them.
function olderReports(cf, own) {
  const oldest = own.map((f) => f.filed).sort()[0] ?? "9999";
  const by = new Map();
  for (const f of NET_TAGS.flatMap((t) => cf.facts["us-gaap"]?.[t]?.units?.USD || [])) {
    if (!/^10-K(T|405)?$/.test(f.form) || !f.accn || String(f.filed) >= oldest || monthsOf(f) !== 12) continue;
    const k = by.get(f.accn);
    if (!k || f.end > k.period) by.set(f.accn, { accession: f.accn, form: f.form, filed: f.filed, period: f.end });
  }
  return [...by.values()].sort((a, b) => (a.period < b.period ? 1 : -1));
}

// Reads the newest 10-Q (when newer than the 10-K), then as few 10-Ks as
// cover the years, newest first. Returns { periods, property }, or null when
// nothing could be read. A lender gives no periods (`lender`): over the years read it
// put more into loans than into property (Safehold as iStar, Ellington).
export async function readStatedSpending(sec, cik, sub, cf, { industry = null, sic = null } = {}) {
  if (!needsStatement(cf, { industry, sic })) return null;
  const property = isPropertyCompany({ industry, sic });
  const own = ownPeriodicFilings(sub).filter((f) => !/A$/.test(f.form));
  const ks = [...own.filter((f) => /^10-K/.test(f.form)), ...olderReports(cf, own)];
  const q = own.find((f) => /^10-Q/.test(f.form) && (!ks[0] || f.filed > ks[0].filed));
  const periods = [];
  const read = async (filing) => {
    for (const c of (await readStatement(sec, cik, filing, cf, property)) || []) {
      if (periods.some((p) => p.start === c.start && p.end === c.end)) continue;
      periods.push({ ...c, accn: filing.accession, form: filing.form, filed: filing.filed });
    }
  };
  if (q) await read(q);
  let before = "9999";
  for (let n = 0; n < MAX_STATEMENTS; n++) {
    // A 10-K gives two or three years: the next is the newest one for a
    // year before those.
    const k = ks.find((f) => f.period && f.period < before);
    if (!k) break;
    await read(k);
    const oldest = periods.filter((p) => p.accn === k.accession).map((p) => p.end).sort()[0] ?? k.period;
    before = new Date(Date.parse(oldest < k.period ? oldest : k.period) - 20 * DAY).toISOString().slice(0, 10);
  }
  const years = periods.filter((p) => p.months === 12);
  const sum = (key) => years.reduce((s, p) => s + p[key], 0);
  if (property && sum("loans") > sum("total")) return { lender: true, periods: [], property };
  return periods.length ? { periods, property } : null;
}

// Adds what the statements say to company facts, for extractFinancials.
// Quarters no statement was read for use the same lines' tags when all of
// them are standard, from the newest filing that gives the period.
export function withStatedSpending(cf, stated) {
  // The tag rules (capitalSpending.js) don't apply to a lender either.
  if (stated?.lender) return { ...cf, lender: true };
  if (!stated?.periods?.length) return cf;
  // A zero is dropped when company facts has spending for the same period.
  const known = new Set(SPENDING_TAGS.flatMap((t) => cf.facts?.["us-gaap"]?.[t]?.units?.USD || []).filter((f) => f.val > 0).map((f) => `${f.start}|${f.end}`));
  const facts = stated.periods.filter((p) => p.reported && (p.total > 0 || !known.has(`${p.start}|${p.end}`))).map((p) => ({ start: p.start, end: p.end, val: p.total, accn: p.accn, form: p.form, filed: p.filed, lines: p.lines }));
  // A blank beside other years' spending is a zero (SIGA's first nine months
  // of 2026); a company with no spending line at all has no figure.
  if (!facts.some((f) => f.val > 0)) return cf;
  return { ...cf, facts: { ...cf.facts, finmodel: { ...cf.facts.finmodel, CapitalSpending: { units: { USD: [...facts, ...otherQuarters(cf, facts)] } } } } };
}

function otherQuarters(cf, facts) {
  const newest = facts.filter((f) => f.lines.length).sort((a, b) => (a.end < b.end ? 1 : -1)).slice(0, 4);
  const tags = [...new Set(newest.flatMap((f) => f.lines.map((l) => l.tag)))];
  if (!tags.every((t) => t.startsWith("us-gaap_"))) return [];
  const have = new Set(facts.map((f) => `${f.start}|${f.end}`));
  const from = newest.at(-1).start;
  const by = new Map();
  for (const t of tags) {
    for (const f of cf.facts["us-gaap"]?.[t.slice(8)]?.units?.USD || []) {
      if (!f.start || f.start < from || !/^10-Q/.test(f.form) || !(f.val > 0) || have.has(`${f.start}|${f.end}`)) continue;
      const k = `${f.start}|${f.end}`;
      const p = by.get(k);
      if (!p || String(f.filed) > String(p.filed)) by.set(k, { start: f.start, end: f.end, val: f.val, accn: f.accn, form: f.form, filed: f.filed, tags: new Set([t]) });
      else if (f.accn === p.accn && !p.tags.has(t)) { p.val += f.val; p.tags.add(t); }
    }
  }
  return [...by.values()].map(({ tags: _, ...f }) => f);
}
