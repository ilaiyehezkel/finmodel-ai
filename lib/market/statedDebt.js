// Debt and cash read line by line from the latest balance sheet.
//
// Used when SEC company facts has no debt (or no cash) FinModel reads at the
// latest balance sheet. Tags alone can't fill the gap: convertible notes,
// term loans, securitized and warehouse debt have dozens of tags, the
// company's own among them, and a tag in a note can be something else (Toll
// Brothers' $2.6B "line of credit" is what it may borrow). The balance sheet
// shows each line once, with its wording, so its debt lines add up to what
// the company owes: Akamai $1,148M of convertible notes due within a year +
// $6,419M due later.
//
// Counted: borrowings, notes, bonds, convertible notes, credit lines,
// mortgages, commercial paper, finance leases, and debt backed by loans to
// customers (securitizations, warehouse lines). Not counted: operating
// leases, supplier credit, deposits, preferred stock.
//
// The page is used only when its date is the latest balance sheet's and its
// total assets equal the figure in company facts, which proves the company,
// the date and the units.
import { parseStatement } from "./statedSpending.js";
import { securitiesLines } from "./statedSecurities.js";
import { ownershipLines } from "./partnerships.js";
import { ownPeriodicFilings } from "./lateFilings.js";
import { FINANCE_LEASE_TAGS } from "./xbrl.js";

const ASSETS = /^us-gaap_Assets$/;
const TOTAL = /^us-gaap_LiabilitiesAndStockholdersEquity$/;
const LIABILITIES = /^us-gaap_Liabilities$/;

const DEBT_WORDS = /\bdebts?\b|debentures?|borrow|\bbonds?\b|\bnotes?\b|\bloans?\b|\bmortgages?\b|commercial paper|credit (facilit|agreement|line)|lines? of credit|revolv|securiti[sz]|warehouse|non-?recourse|(finance|financing|capital) lease|\bconvertible\b|\bfinanc(e|ing) (obligation|arrangement|agreement|liabilit)|equipment financing|indebtedness|repurchase agreements?|term facility/i;
const DEBT_TAG = /Debt(?!Issuance)|NotesPayable|SeniorNotes|LoansPayable|Borrowings|CommercialPaper|LineOfCredit|LinesOfCredit|ConvertibleNotes|FinanceLeaseLiab|CapitalLeaseOblig|SecuredDebt|MortgageLoan|WarehouseAgreement|TransfersAccountedForAsSecuredBorrowings/;
// "Of consolidated funds", "of CIP": loans the funds an asset manager runs
// owe, not the manager (Carlyle, Brookfield Asset Management, Virtus). Their
// cash is a line of its own too and isn't counted.
const NOT_DEBT = /consolidated (funds?|investment|clo)|^(fund borrowings|clo loan)|\bof cip\b|deferred gain|right.of.use|\bequity and\b|\band (total )?equity\b|^(common|ordinary|preferred|class [a-z]\b)|^(total )?((current|non-?current|long-?term|other) )*liabilit|capitalization|\bESOP\b|stockholders|shareholders|operating lease|^leases? and other|preferred|receivable|^accrued interest|^interest (payable|accrued)|deferred (revenue|income|credit|tax)|tax credit|warrant|derivative|embedded|premium on conversion|deposits?\b|debt securities(?! (issued|in issue))|(issuance|financing) costs?$|commitments|payables? to (customers|suppliers)|supplier financ|customer funds|funds payable|insurance (premium|loss)|contingent|unearned|held for sale|discontinued/i;
// A line that puts debt together with something else can't be split.
const MIXED = /accrued (?!interest)|accounts(,| and| &) (notes|loans)|(notes|loans)(,| and| &) (accounts|trade)|accounts payable|trade payable|other (current |non-?current |long-?term )?(liabilit|payable)/i;
// A line of its own that is taken off debt ("Less: unamortized discount").
const NEGATIVE = /^(less\b(?!.*(current|maturit))|unamorti[sz]ed|(debt )?(discount|issuance costs))/i;
// "(Note 5)", "Notes 3 and 4", "see Note 9": a reference, not a note payable.
const REFERENCE = /\(?\b([Ss]ee |[Rr]efer to )?N(ote|OTE)[sS]? [0-9A-Z]{1,2}\b((,| and|,? &) [0-9A-Z]{1,2}\b)*\)?/g;
const wording = (label) => label.replace(REFERENCE, " ").replace(/\((see )?notes? \d[^)]*\)/gi, " ").replace(/\((?:net of|less|including|includes|excluding)[^)]*\)/gi, " ").replace(/,? (net of|less) .*$/i, " ").replace(/\s+/g, " ").trim();
const FINANCE_LEASE = /(financ(e|ing)|capital) lease/i;
// Borrowings repaid from loans to customers. A securitization alone doesn't
// say so: utilities securitize future bills and restaurant chains their
// franchise fees, so the page must also show loans to customers of at least
// half the amount (LOAN_ASSETS).
const CUSTOMER_LOANS = /securiti[sz]|repurchase agreement|warehouse|asset-?backed|timeshare|financial services|financial products|\bcredit company|finance (company|subsidiar)|mortgage (company|operations|warehouse)|funding debt/i;
const CUSTOMER_LOANS_TAG = /Warehouse|Securiti[sz]|AssetBacked/;
const LIABILITY = /Payable|Liabilit|Accrued|DeferredRevenue|DeferredIncome(?!TaxAsset)/;
const LOAN_ASSETS = /\bloans?\b|notes? receivable|(financ\w*|installment|contracts?|credit card|consumer) receivables?|receivables?.*(financ|installment)|\bmortgages?\b/i;
const CASH = /^(total )?cash( and|, | &|$).*|^cash$/i;

const local = (tag) => tag.replace(/^[^_]*_/, "");
// Equal but for rounding: a page can show decimals (Dropbox's $152.9M lease
// line isn't the $127.6M + $27.1M above it).
const near = (a, b, unit) => Math.abs(a - b) <= Math.min(2 * unit, 0.0005 * Math.abs(b));

export function isDebtLine({ tag, label: full }) {
  const name = local(tag);
  const label = wording(full);
  if (NOT_DEBT.test(label) || /OtherThanLongtermDebt|TreasuryStock|CommonStock|^AccountsPayable|OperatingLease|OperatingAndFinance|Preferred|Receivable|InterestPayable|DebtSecurities|Deposits|Warrant|Derivative/.test(name)) return false;
  // "Lease liabilities" with nothing else said are mostly operating leases.
  if (/\bleases?\b/i.test(label) && !DEBT_WORDS.test(label)) return false;
  // Its own tag alone proves little (BeOne tags its royalty sale as debt).
  // With "obligations" in the wording it is debt (LKQ: "Long-term
  // obligations", lkq_LongTermDebtandCapitalLeaseObligations…).
  return DEBT_WORDS.test(label) || (DEBT_TAG.test(name) && (tag.startsWith("us-gaap_") || /\bobligations?\b/i.test(label)));
}

// One balance sheet page, read for `date`. knownAssets: total assets from
// company facts. Returns null when it isn't the right page, else
// { debt: { value, lines: [{ label, tag, value }] } | null, mixed: [label],
//   leases, customerLoans, cash, liabilities }.
export function statedBalance(html, { date, knownAssets = null } = {}) {
  let page = parseStatement(html);
  // The first column with the date; the unit is proved by total assets.
  const i = page.columns.findIndex((c) => c.end && Math.abs(Date.parse(c.end) - Date.parse(date)) <= 7 * 86400000);
  if (i < 0) return null;
  const from = page.rows.findIndex((r) => ASSETS.test(r.tag) && r.values[i] > 0);
  if (from < 0) return null;
  // A page whose heading gives the wrong unit (Logitech) is off by exactly a
  // thousand or a million.
  const factor = [1e3, 1e6, 1e-3, 1e-6].find((k) => Math.abs(page.rows[from].values[i] * k - knownAssets) <= 1e-4 * knownAssets);
  if (factor) page = { ...page, unit: page.unit * factor, rows: page.rows.map((r) => ({ ...r, values: r.values.map((v) => (typeof v === "number" ? v * factor : v)) })) };
  const assets = page.rows[from].values[i];
  if (!(knownAssets > 0) || Math.abs(assets - knownAssets) > 0.001 * knownAssets) return null;
  const after = page.rows.slice(from + 1);
  const end = after.findIndex((r) => TOTAL.test(r.tag) || /Axis$/.test(r.tag));
  const rows = (end < 0 ? after : after.slice(0, end)).filter((r) => typeof r.values[i] === "number" && !LIABILITIES.test(r.tag));

  const found = rows.filter((r) => isDebtLine(r));
  // "Total short-term debt" stands for the rows it adds up, whatever they
  // are called (AEP: "Securitized Debt for Receivables" + "Other").
  for (const r of found.filter((x) => /^total\b/i.test(x.label) && x.values[i] > 0)) {
    let sum = 0;
    for (let k = rows.indexOf(r) - 1; k >= 0 && sum < r.values[i]; k--) {
      sum += rows[k].values[i];
      if (!near(sum, r.values[i], page.unit)) continue;
      const parts = new Set(rows.slice(k, rows.indexOf(r)));
      for (let n = found.length - 1; n >= 0; n--) if (parts.has(found[n])) found.splice(n, 1);
      break;
    }
  }
  const mixed = found.filter((r) => MIXED.test(wording(r.label)) && r.values[i] !== 0).map((r) => r.label);
  // Total liabilities, else what total assets leave after equity (PACCAR).
  const equity = ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "StockholdersEquity"].map((t) => rows.find((r) => r.tag === `us-gaap_${t}`)?.values[i]).find((v) => v != null);
  const liabilities = after.slice(0, end < 0 ? undefined : end).find((r) => LIABILITIES.test(r.tag))?.values[i] ?? (equity != null ? assets - equity : null);
  // Debt lines below the total: the page lists them again by business or by
  // lender (Caterpillar, T-Mobile), so the lines above aren't all of it.
  const above = new Set(found.filter((r) => r.values[i]).map((r) => r.tag));
  const below = end < 0 ? [] : after.slice(end).filter((r) => typeof r.values[i] === "number" && r.values[i] > 0 && !above.has(r.tag) && !/Stock|Equity|Shares/.test(local(r.tag)));
  let parts = below.filter(isDebtLine);
  // They count when they are exactly what total liabilities is missing once
  // the other liabilities are added up (Ford: $163.1B across Ford and Ford
  // Credit). Otherwise the debt stays unread.
  let byPart = parts.length > 0;
  if (byPart && liabilities > 0) {
    const listed = new Set(rows.map((r) => r.tag));
    const others = below.filter((r) => !parts.includes(r) && !listed.has(r.tag) && !/^total\b/i.test(r.label) && !/Receivable|Asset/.test(local(r.tag)) && LIABILITY.test(local(r.tag)));
    const upTo = after.findIndex((r) => LIABILITIES.test(r.tag) || /^us-gaap_StockholdersEquityAbstract$|CommonStockValue|MinorityInterest|^us-gaap_StockholdersEquity/.test(r.tag));
    const leaves = rows.filter((r) => after.indexOf(r) < upTo && !/^total\b/i.test(r.label) && !/^us-gaap_Liabilities(Current|Noncurrent)$|Inventor/.test(r.tag));
    const total = (list) => list.reduce((t, r) => t + r.values[i], 0);
    const gap = liabilities - total(leaves);
    const fits = (v) => Math.abs(gap - v) <= Math.max(3 * page.unit, 0.0002 * liabilities);
    if (fits(total(parts)) || fits(total(parts) + total(others))) byPart = false;
  }
  if (byPart) parts = [];
  let lines = [...found, ...parts].filter((r) => !MIXED.test(wording(r.label))).map((r) => {
    const v = r.values[i];
    return { label: r.label, tag: r.tag, value: NEGATIVE.test(r.label) ? -Math.abs(v) : v };
  });
  // A subtotal of the lines just above it is dropped.
  const out = [];
  for (const l of lines) {
    let sum = 0, sub = false;
    for (let k = out.length - 1; k >= 0; k--) {
      sum += out[k].value;
      if (out.length - k >= 2 && Math.abs(l.value) >= 100 * page.unit && near(sum, l.value, page.unit)) { sub = true; break; }
    }
    if (!sub) out.push(l);
  }
  lines = out.filter((l) => l.value !== 0);
  const current = page.rows.slice(0, from).filter((r) => typeof r.values[i] === "number" && CASH.test(r.label) && !/segregated|held for|customer/i.test(r.label));
  // Trane's one cash line carries the tag of cash with restricted cash.
  const cash = current.find((r) => !/restricted/i.test(r.label)) ?? (current.length === 1 && /^us-gaap_CashCashEquivalentsRestrictedCash/.test(current[0].tag) ? current[0] : undefined);
  const cashParts = end < 0 ? [] : after.slice(end).filter((r) => CASH.test(r.label) && /^us-gaap_CashAndCashEquivalents/.test(r.tag) && r.values[i] > 0);
  // Restricted cash lines, by business too (Lennar: $72M of $1,499M).
  const restricted = [...page.rows.slice(0, from), ...(end < 0 ? [] : after.slice(end))].filter((r) => /^us-gaap_RestrictedCash/.test(r.tag) && r.values[i] > 0).reduce((t, r) => t + r.values[i], 0);
  const customer = lines.filter((l) => CUSTOMER_LOANS.test(l.label) || CUSTOMER_LOANS_TAG.test(local(l.tag)));
  const lent = [...page.rows.slice(0, from), ...(end < 0 ? [] : after.slice(end))].reduce((t, r) => t + (LOAN_ASSETS.test(wording(r.label)) && r.values[i] > 0 ? r.values[i] : 0), 0);
  const backed = customer.reduce((t, l) => t + l.value, 0);
  return {
    debt: { value: lines.reduce((s, l) => s + l.value, 0), lines },
    mixed, byPart,
    leases: found.some((r) => FINANCE_LEASE.test(r.label) || /FinanceLease|CapitalLease/.test(r.tag)),
    customerLoans: lent >= backed / 2 ? backed : 0,
    leaseLine: leaseLine(rows, i, page.columns),
    cash: cash ? { value: cash.values[i], label: cash.label, tag: cash.tag } : null,
    cashByPart: !cash && cashParts.length ? { value: cashParts.reduce((t, r) => t + r.values[i], 0), label: cashParts[0].label, tag: cashParts[0].tag, restricted } : null,
    securities: securitiesLines(page.rows.slice(0, from), i, after),
    ownership: ownershipLines(after, i),
    liabilities, assets,
  };
}

// "Lease and other financing obligations" can hold operating leases, so it
// isn't a debt line by itself. Both columns are kept: when the other date's
// amount is exactly the finance leases tagged then, the line holds nothing
// else (Newmont: $474M at the end of 2025, $497M in September 2026).
function leaseLine(rows, i, columns) {
  const list = rows.filter((r) => /^leases? and other financing obligations\b/i.test(r.label));
  const j = columns.findIndex((c, k) => k !== i && c.end);
  if (!list.length || j < 0) return null;
  const sum = (k) => list.reduce((t, r) => t + (typeof r.values[k] === "number" ? r.values[k] : 0), 0);
  return { value: sum(i), other: { end: columns[j].end, value: sum(j) } };
}

const DAY = 86400000;
const usd = (cf, tag, date) => (cf?.facts?.["us-gaap"]?.[tag]?.units?.USD || []).filter((f) => !f.start && f.end === date).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0] ?? null;

// The balance sheet page of the filing for `date`, read. null when there's
// no such page or its total assets don't match company facts.
export async function readStatedBalance(sec, cik, sub, cf, date) {
  const filing = ownPeriodicFilings(sub).find((f) => f.period && !/A$/.test(f.form) && Math.abs(Date.parse(f.period) - Date.parse(date)) <= 7 * DAY);
  const knownAssets = usd(cf, "Assets", date)?.val ?? null;
  if (!filing || !knownAssets) return null;
  const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${filing.accession.replace(/-/g, "")}/`;
  const summary = await sec.document(`${base}FilingSummary.xml`);
  const pages = [...String(summary || "").matchAll(/<Report\b[\s\S]*?<\/Report>/g)]
    .map((m) => ({ name: m[0].match(/<ShortName>([^<]*)/)?.[1] || "", file: m[0].match(/<HtmlFileName>([^<]*)/)?.[1] }))
    .slice(0, 14) // a parent's comes after its subsidiaries' in some combined filings
    .filter((r) => r.file && /balance sheet|financial (condition|position)|assets and liabilities|statements? of (net )?assets/i.test(r.name) && !/parenth|details|tables|polic/i.test(r.name));
  for (const p of pages.slice(0, 2)) {
    const page = statedBalance(await sec.document(base + p.file), { date, knownAssets });
    if (page) return { ...page, filing };
  }
  return null;
}

// How much more the page's lines must add up to before they replace a debt
// figure read from tags.
export const PAGE_ABOVE = 0.005;

// Whether the tags are above the page because they count one line twice, or
// count one that isn't owed. The excess is then that line's amount:
// - IBM's current debt under two tags, $7,009M inside $7,013M (also HP
//   Enterprise, Applied Materials, Parker Hannifin, Yum);
// - NXP's CommercialPaper, the size of a programme with nothing drawn.
// Current maturities alone aren't enough when the page has one debt line:
// it may fold them into accrued liabilities (Amazon, Meta).
// The combined tag can be principal, before discounts and issue costs
// (Broadcom $58,827M, $57,223M on the balance sheet): the page's amount is
// the one owed on the books.
const MATCH = 0.02;
const CURRENT_PART = /^LongTermDebt(AndCapitalLeaseObligations)?Current$/;
export function countedTwice(stated, stored, value) {
  const gap = stored.value - value;
  if (!(value > 0) || gap <= PAGE_ABOVE * value) return false;
  const tags = String(stored.tag || "").split("+");
  if (tags[0] === "DebtLongtermAndShorttermCombinedAmount") return gap <= 0.05 * value;
  return (stored.parts || []).some((part, i) => part > 0 && Math.abs(gap - part) <= MATCH * value && gap >= 0.5 * part
    && !(CURRENT_PART.test(tags[i] || "") && stated.debt.lines.length < 2));
}

// Total debt from the page and the tags together.
// stored: the figure read from tags ({ value, financeLeases }) or null.
// leases: finance leases tagged at the date, for a company with no figure.
// Returns { status: "read" | "none" | "unread", value, leases, fromPage }.
export function totalDebt(stated, stored, leases = 0) {
  const keep = stored ? { status: stored.value > 0 ? "read" : "none", value: stored.value, leases: stored.financeLeases || 0, fromPage: false } : null;
  if (!stated || stated.mixed.length || stated.byPart) return keep || { status: "unread", value: null, leases: 0, fromPage: false };
  const inside = stated.leases || stated.debt.lines.some((l) => /CapitalLease|FinanceLease/.test(l.tag));
  const extra = inside ? 0 : stored ? stored.financeLeases || 0 : leases;
  const value = stated.debt.value + extra;
  if (value < 0) return keep || { status: "unread", value: null, leases: 0, fromPage: false };
  // Tags can hold what the page folds into another line (a current portion
  // in accrued liabilities), so the page only replaces a smaller figure.
  if (keep && value <= stored.value * (1 + PAGE_ABOVE) && !countedTwice(stated, stored, value)) return keep;
  return { status: value > 0 ? "read" : "none", value, leases: extra, fromPage: true };
}

// Finance leases that are rows of the company's debt table, so already
// inside its debt tag: $104M at Albemarle.
const LEASES_IN_DEBT_TABLE = new Set([915913]);

// Puts the page's debt and cash on the latest balance sheet (and on the
// period that ends that day). Returns what the app needs to know about it.
export function applyStatedBalance(extracted, stated, cf) {
  const bs = extracted.balanceSheet;
  if (LEASES_IN_DEBT_TABLE.has(Number(cf?.cik)) && bs.total_debt?.financeLeases) {
    const { financeLeases, ...debt } = bs.total_debt;
    bs.total_debt = { ...debt, value: debt.value - financeLeases, tag: debt.tag.replace(/\+FinanceLease.*$/, ""), derived: null };
    for (const p of extracted.periods) if (p.end === bs.date) p.values.total_debt = bs.total_debt;
  }
  const total = usd(cf, FINANCE_LEASE_TAGS.total, bs.date);
  const leases = total ? total.val : (usd(cf, FINANCE_LEASE_TAGS.current, bs.date)?.val || 0) + (usd(cf, FINANCE_LEASE_TAGS.noncurrent, bs.date)?.val || 0);
  const line = stated?.leaseLine;
  const lineAtYearEnd = line && usd(cf, FINANCE_LEASE_TAGS.total, line.other.end)?.val;
  const fromLine = !leases && lineAtYearEnd > 0 && Math.abs(line.other.value - lineAtYearEnd) <= 0.01 * lineAtYearEnd ? line.value : 0;
  if (fromLine && bs.total_debt && !bs.total_debt.financeLeases) {
    bs.total_debt = { ...bs.total_debt, value: bs.total_debt.value + fromLine, financeLeases: fromLine, derived: "debt + finance leases" };
    for (const p of extracted.periods) if (p.end === bs.date) p.values.total_debt = bs.total_debt;
  }
  const had = bs.total_debt?.value ?? null;
  const d = totalDebt(stated, bs.total_debt, leases);
  const set = (key, entry) => {
    bs[key] = entry;
    for (const p of extracted.periods) if (p.end === bs.date) p.values[key] = entry;
  };
  const src = stated && { accn: stated.filing.accession, form: stated.filing.form, filed: stated.filing.filed };
  if (d.fromPage) {
    const lines = stated.debt.lines;
    const tags = [...new Set(lines.map((l) => local(l.tag)))];
    set("total_debt", {
      value: d.value, tag: tags.join("+") || (d.leases ? FINANCE_LEASE_TAGS.total : "Liabilities"), ...src,
      derived: lines.length ? `sum of the balance sheet's debt lines${d.leases ? " + finance leases" : ""}` : d.leases ? "finance leases" : "no debt on the balance sheet",
      ...(d.leases && lines.length ? { financeLeases: d.leases } : {}),
      inputs: [...lines.map((l) => ({ value: l.value })), ...(d.leases ? [{ value: d.leases }] : [])].map((x) => ({ ...x, start: null, end: bs.date, ...src })),
    });
  }
  // Cash given only by business counts when it equals the cash flow
  // statement's closing cash (PACCAR: $5,990.2M + $161.5M).
  const closing = ["CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations"].map((t) => usd(cf, t, bs.date)?.val).find((v) => v > 0);
  const parts = stated?.cashByPart;
  const found = stated?.cash || (parts && closing && Math.abs(parts.value - closing) <= 0.001 * closing ? parts : null);
  const apart = parts?.restricted > 0 && closing && Math.abs(parts.value + parts.restricted - closing) <= 0.001 * closing ? parts : null;
  // The cash flow statement's total holds restricted cash; the balance
  // sheet's own cash line doesn't (NVR: $1,125M of $1,170M).
  const own = stated?.cash || found || apart;
  const withRestricted = bs.cash?.tag === "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents" && own && !/Restricted/.test(own.tag) && own.value > 0 && own.value < bs.cash.value ? own : null;
  const readCash = bs.cash ? withRestricted : found || apart;
  if (readCash) set("cash", { value: readCash.value, tag: local(readCash.tag), ...src, derived: null });
  return {
    date: bs.date, debtStatus: d.status,
    debtLines: stated ? stated.debt.lines.map(({ label, value }) => ({ label, value })) : [],
    customerLoanDebt: stated?.customerLoans ?? 0,
    note: !stated ? "balance sheet page not read" : d.status === "unread" ? (stated.mixed[0] ?? "debt listed by business") : null,
    changed: d.fromPage && d.value !== had, had, cashRead: !!readCash,
  };
}
