// Management promise tracker: what a company's management said it would do
// in its SEC filings, and whether it happened.
//
// Pure functions only (no network, no database), so every rule is tested.
// The server side (lib/valuation/promiseStore.js) fetches filings, calls
// Claude and caches; this file decides what is kept and how it is scored.
//
// Rules that keep the AI honest:
//   • Every quote must appear word for word in the passage it cites, or the
//     promise (or evidence) is dropped.
//   • Every number in a target or an actual comes from text that appears
//     word for word in a quote. The AI never supplies a number.
//   • Numeric promises on metrics we store are scored in code against the
//     company's SEC financial data, not by the AI.
//
// Sources: 10-K and 10-Q management discussion (MD&A) and the earnings
// release exhibit of 8-K filings with Item 2.02, for the last five years.

import { htmlToText, mdaSection, pickExhibit } from "./guidance.js";

export const TRACKER_YEARS = 5;
export const TRACKER_VERSION = 4;   // result shape (2: guidance chains; 3: per-year guidance, count units, reconciliation; 4: growth and strategy goals, proxy goals, older promises, CEO changes); per-filing caches have their own keys
// Fewer measurable promises than this in five years: read ten years, with
// the older promises counting less.
export const MIN_MEASURABLE = 8;
export const EXTENDED_YEARS = 10;

export const STATUS = {
  kept: "Kept",
  partly: "Partly kept",
  missed: "Missed",
  "too-early": "Too early",
  "cant-verify": "Can't verify",
};
export const STATUS_ORDER = ["kept", "partly", "missed", "too-early", "cant-verify"];

// ── Numeric rules ───────────────────────────────────────────────
// Money, per-share and count targets are compared in relative terms; targets
// that are themselves percentages (margins, growth rates) in percentage points.
export const RULES = {
  relative: { kept: 0.02, partly: 0.05 },   // within 2% of a point target; within 5% = partly kept
  points: { kept: 0.005, partly: 0.015 },   // within 0.5 point of a point target; within 1.5 points = partly kept
  perShare: { kept: 0.01, partly: 0.03 },  // per-share floors: within 1 cent is kept, 3 cents partly (or the % above, if larger)
  // Point targets said with "approximately", "about", "around", "roughly" or "~".
  approx: { kept: 0.05, partly: 0.10 },      // within 5% kept, within 10% partly kept (amounts, counts, per share)
  approxPoints: { kept: 0.01, partly: 0.02 }, // percentages: within 1 point kept, 2 points partly kept
};

// "approximately $9 billion", "about 120 stores", "~20%": the words just
// before (or inside) the target.
const APPROX = /\b(approximately|approx\.?|about|around|roughly)\b|~/i;
export function isApprox(quote, targetText) {
  const q = norm(quote);
  const t = norm(targetText);
  const at = q.indexOf(t);
  const before = at >= 0 ? q.slice(Math.max(0, at - 28), at) : "";
  return APPROX.test(t) || APPROX.test(before.split(/[,;.]/).pop());
}

// Buyback guidance "net of" employee stock proceeds is compared with net
// repurchases (repurchases minus stock issued), not gross repurchases.
const NET_BUYBACK = /\bnet of (?:the )?(?:proceeds|issuances?|(?:employee )?(?:stock|share|option)\b)|\bnet (?:share )?repurchases\b|\bnet buybacks?\b|\bin addition to (?:repurchasing )?shares equivalent to the proceeds\b|\bin addition to [^.]{0,60}\bproceeds from (?:the )?issuances? of (?:common )?stock\b/i;

// Metrics: label, whether higher is the good direction (+1), lower (-1) or
// neither (0), and whether we can compute the actual from SEC financial data.
export const METRICS = {
  revenue: { label: "Revenue", dir: 1, stored: true },
  revenue_growth: { label: "Revenue growth", dir: 1, stored: true },
  gross_margin: { label: "Gross margin", dir: 1, stored: true },
  operating_margin: { label: "Operating margin", dir: 1, stored: true },
  operating_income: { label: "Operating income", dir: 1, stored: true },
  net_income: { label: "Net income", dir: 1, stored: true },
  eps: { label: "Earnings per share", dir: 1, stored: true },
  eps_growth: { label: "EPS growth", dir: 1, stored: true },
  tax_rate: { label: "Tax rate", dir: 0, stored: false },
  capex: { label: "Capital spending", dir: 0, stored: true },
  buybacks: { label: "Share buybacks", dir: 1, stored: true },
  total_debt: { label: "Total debt", dir: -1, stored: true },
  debt_reduction: { label: "Debt reduction", dir: 1, stored: true },
  dividends: { label: "Dividends", dir: 1, stored: false },
  expenses: { label: "Expenses", dir: -1, stored: false },
  cost_savings: { label: "Cost savings", dir: 1, stored: false },
  production: { label: "Production and deliveries", dir: 1, stored: false },
  store_count: { label: "Store and branch openings", dir: 1, stored: false },
  customers: { label: "Customers and users", dir: 1, stored: false },
  expansion: { label: "New markets", dir: 0, stored: false },
  segment: { label: "Segment targets", dir: 1, stored: false },
  deal: { label: "Deals closing", dir: 0, stored: false },
  launch: { label: "Launches and timing", dir: 0, stored: false },
  strategy: { label: "Strategic commitments", dir: 0, stored: false },
  free_cash_flow: { label: "Free cash flow", dir: 1, stored: false },
  other: { label: "Other", dir: 0, stored: false },
};
// Left out of the average gaps: not numeric, or (tax rates) swung by one-off
// items so much that an average says little.
const NON_NUMERIC = new Set(["launch", "strategy", "other", "tax_rate", "expansion", "deal"]);

// Two groups on the page. Financial guidance: company-wide figures for a
// quarter or a year. Growth and strategy goals: everything else that can be
// checked (new markets, openings, customer counts, launches, segment
// targets, multi-year targets, cost programs, debt reduction, deals, and
// incentive pay goals from the proxy statement).
export const GROUPS = { financial: "Financial forecasts", goals: "Growth and strategy goals" };
const GOAL_METRICS = new Set(["store_count", "customers", "expansion", "segment", "deal", "launch", "strategy", "production", "cost_savings", "debt_reduction", "other"]);
export function promiseGroup(p) {
  if (p.source === "proxy" || p.source === "investor") return "goals";
  // An untagged figure for a quarter or a year ("cash flow from operations of
  // approximately $11.4 billion") is financial guidance.
  if (p.metric === "other" && p.target && p.target.unit !== "count" && ["quarter", "year"].includes(p.deadline?.kind)) return "financial";
  if (GOAL_METRICS.has(p.metric)) return "goals";
  if (p.deadline?.kind === "multi_year") return "goals";
  return "financial";
}
export const PERCENT_METRICS = new Set(["revenue_growth", "gross_margin", "operating_margin", "eps_growth", "tax_rate"]);

// Measures defined differently from the reported (GAAP) line we store. These
// are never compared with our SEC figures, only with numbers the company
// itself reported later.
const ADJUSTED = /\b(non-?gaap|adjusted|organic|comparable|constant[- ]currency|currency[- ]neutral|pro forma|core|underlying|excluding|ex-|including principal payments|free cash flow|net capital (?:spending|expenditures?)|net capex)\b/i;

// ── Filings ─────────────────────────────────────────────────────

const pad = (cik) => String(cik).padStart(10, "0");
export const archiveUrl = (cik, accn) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accn).replace(/-/g, "")}`;
export const submissionsUrl = (cik) => `https://data.sec.gov/submissions/CIK${pad(cik)}.json`;
export const submissionsPageUrl = (name) => `https://data.sec.gov/submissions/${name}`;

// Rows of one columnar submissions block (filings.recent or an older page).
export function submissionRows(block) {
  if (!block?.form) return [];
  return block.form.map((form, i) => ({
    form, accession: block.accessionNumber[i], filed: block.filingDate[i], reportDate: block.reportDate?.[i] || null,
    primaryDocument: block.primaryDocument[i], items: String(block.items?.[i] || ""),
  }));
}

const isoDay = (d) => d.toISOString().slice(0, 10);
export function cutoffDate(now = new Date(), years = TRACKER_YEARS) {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return isoDay(d);
}

// The filings the tracker reads, newest first: 10-K, 10-Q, earnings release
// 8-Ks (Item 2.02), proxy statements (DEF 14A, for incentive pay goals) and
// 8-Ks furnishing a presentation or letter (Item 7.01 or 8.01; only investor
// day presentations and shareholder letters are read from these) filed in
// the last five years. Amendments skipped.
export const isEarnings8K = (r) => r.form === "8-K" && /(^|,)\s*2\.02\b/.test(r.items);
export const isInvestor8K = (r) => r.form === "8-K" && !isEarnings8K(r) && /(^|,)\s*(7\.01|8\.01)\b/.test(r.items);
export const isCeo8K = (r) => r.form === "8-K" && /(^|,)\s*5\.02\b/.test(r.items);
export function trackerFilings(rows, { now = new Date(), years = TRACKER_YEARS } = {}) {
  const from = cutoffDate(now, years);
  const seen = new Set();
  return rows
    .filter((r) => r && r.filed >= from && (r.form === "10-K" || r.form === "10-Q" || r.form === "DEF 14A" || isEarnings8K(r) || isInvestor8K(r)))
    .filter((r) => !seen.has(r.accession) && seen.add(r.accession))
    .sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0));
}

// True when the submissions "recent" block doesn't reach back far enough and
// older pages (filings.files) must be read too.
export function needsOlderPages(subs, { now = new Date(), years = TRACKER_YEARS } = {}) {
  const rows = submissionRows(subs?.filings?.recent);
  if (!rows.length) return [];
  const oldest = rows.reduce((m, r) => (r.filed < m ? r.filed : m), rows[0].filed);
  const from = cutoffDate(now, years);
  if (oldest <= from) return [];
  return (subs?.filings?.files || []).filter((f) => !f.filingTo || f.filingTo >= from).map((f) => f.name);
}

export function filingLabel(f) {
  if (f.form === "DEF 14A") return "Proxy statement";
  if (f.form === "8-K") return isInvestor8K(f) ? "Investor presentation or letter" : "Earnings release";
  return f.form;
}

// Investor day presentations and shareholder letters, told apart from the
// other things companies furnish under Items 7.01 and 8.01 (dividend
// notices, debt offerings, conference slides with no outlook).
export const INVESTOR_DOC = /\b(investor (?:day|meeting|update|conference)|analyst (?:day|meeting)|capital markets day|strategy (?:day|update)|strategic update|shareholder letter|letter to (?:our )?(?:shareholders|stockholders|owners)|dear (?:fellow )?(?:shareholders|stockholders))\b/i;

// 8-K Item 5.02 that names a new chief executive: "appointed … as Chief
// Executive Officer", "will succeed … as CEO". Not a segment or subsidiary
// head ("Chief Executive Officer of Mastercard Europe").
const CEO_CHANGE = /\b(?:appoint\w*|elect\w*|nam(?:ed|ing)|promot\w*|select\w*|succeed\w*|successor)\b[^.]{0,220}?\b(?:as|to (?:serve as|become|the (?:role|position|office) of)|will become)\s+(?:the\s+)?(?:[A-Z][\w’'.&-]*['’]s\s+|its\s+|our\s+)?(?:new\s+|next\s+|interim\s+)?(?:President\s*(?:and|&)\s*)?(?:Chief\s+Executive\s+Officer|CEO)\b([^.]{0,60})/gi;
// The chief executive leaving the role: "will transition from the role of
// Chief Executive Officer", "retire as Chief Executive Officer".
const CEO_LEAVES = /\b(?:transition\w*\s+from\s+(?:the\s+|his\s+|her\s+)?(?:role|position|office)\s+of|retire\w*\s+as|step\w*\s+down\s+as|resign\w*\s+as)\s+(?:the\s+)?(?:[A-Z][\w’'.&-]*['’]s\s+|its\s+|our\s+)?(?:President\s*(?:and|&)\s*)?(?:Chief\s+Executive\s+Officer|CEO)\b/i;
// Where the text names a new chief executive (or the current one leaving):
// the position of the statement, or -1.
// "X … will become Chief Executive Officer of the Company effective …".
const CEO_BECOMES = /\bwill (?:become|succeed\b[^.]{0,80}?\bas)\s+(?:the\s+)?(?:[A-Z][\w’'.&-]*['’]s\s+|its\s+|our\s+)?(?:new\s+|next\s+)?(?:President\s*(?:and|&)\s*)?(?:Chief\s+Executive\s+Officer|CEO)\b(?!\s+of\s+(?!the Company\b|the Corporation\b))/i;
function ceoChangeAt(t) {
  const becomes = t.search(CEO_BECOMES);
  const leaves = [t.search(CEO_LEAVES), becomes].filter((x) => x >= 0).reduce((a, b) => Math.min(a, b), Infinity);
  return ceoMatchAt(t, Number.isFinite(leaves) ? leaves : -1);
}
function ceoMatchAt(t, leaves) {
  for (const m of t.matchAll(CEO_CHANGE)) {
    const after = m[1] || "";
    if (/^\s*(?:,\s*)?of\s+(?!the Company\b|the Corporation\b)/i.test(after)) continue;
    // The sitting CEO named in passing: "who currently serves as …", "will continue as …".
    if (/\b(currently|current|continue\w*|who serves|serves as|serving as|served as|remain\w*)\b/i.test(m[0])) continue;
    return leaves >= 0 ? Math.min(leaves, m.index) : m.index;
  }
  return leaves;
}
const flat = (text) => String(text || "").replace(/\s+/g, " ").slice(0, 30000);
export const namesNewCeo = (text) => ceoChangeAt(flat(text)) >= 0;

const MONTH_NO = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
const DATE_WORDS = String.raw`(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})`;
const isoOf = (m) => `${m[3]}-${String(MONTH_NO[m[1].toLowerCase()]).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
// The new chief executive's start: { date: "YYYY-MM-DD" } from "effective
// January 1, 2021" (else "beginning …") near the statement, or null.
export function ceoChange(text) {
  const t = flat(text);
  const at = ceoChangeAt(t);
  if (at < 0) return null;
  const near = t.slice(Math.max(0, at - 600), at + 1500);
  const m = near.match(new RegExp(String.raw`\beffective(?:\s+as\s+of|\s+on)?\s+${DATE_WORDS}`, "i"))
    || near.match(new RegExp(String.raw`\b(?:beginning|starting|commencing)(?:\s+on)?\s+${DATE_WORDS}`, "i"));
  return { effective: m ? isoOf(m) : null };
}
// The latest CEO change on or before a date: { filed, url } or null.
export function ceoAt(changes, date) {
  return [...(changes || [])].filter((c) => c.filed <= date).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0] || null;
}

// ── Text and passages ───────────────────────────────────────────

// Like htmlToText, but each table row stays on one line, so an outlook
// table ("Revenue  $13.6-14.6 billion") reads as one passage.
export function filingText(html) {
  // Inline XBRL's hidden header holds only data labels, not text.
  // Inline tags (and inline XBRL wrappers) often split words: "wo<span>rld".
  const inline = String(html || "").replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, " ").replace(/<\/?(span|font|a|b|i|u|em|strong|sup|sub|ix:[a-z]+)(\s[^>]*)?>/gi, "");
  const rowsJoined = inline.replace(/<tr[\s\S]*?<\/tr>/gi, (row) =>
    row.replace(/<\/(p|div|td|th)>/gi, " ").replace(/<br\s*\/?>/gi, " "));
  return htmlToText(rowsJoined);
}

const STRONG = /\b(outlook|guidance|guided|guides|expects?|expected|expecting|anticipates?|anticipated|forecasts?|projects?|projected|targets?|targeting|plans? to|planning to|intends? to|aims? to|aiming|goal|committed to|commitment|will (?:be|open|close|launch|begin|start|complete|deliver|reduce|return|repurchase|grow|increase|invest|achieve|ship|produce|exit|reach|add|continue to)|on track to|by (?:the )?end of|by (?:fiscal )?20\d\d|through (?:fiscal )?20\d\d|long-term (?:targets?|goals?|algorithm|framework)|medium-term|multi-year|expects? (?:the (?:transaction|acquisition|merger|deal) )?to close|expected to close|for (?:fiscal|full[- ]year|the full year) 20\d\d|full[- ]year|next (?:quarter|year)|(?:first|second|third|fourth) quarter of (?:fiscal )?20\d\d|in 20\d\d)\b/i;
const VAGUE_ONLY = /\b(we|it|they|this|which)\s+(may|might|could)\b/i;
const NOISE = /(forward-looking statements?|safe harbor|private securities litigation|risks? and uncertainties|undue reliance|could cause (?:actual|our) results|risk factors|no (?:obligation|duty) to (?:update|revise)|there can be no assurance|critical accounting|recently (?:issued|adopted) accounting|accounting standards? update|\bASU\b|sufficient to (?:meet|fund|satisfy)|estimates and assumptions|reconciliation|non-gaap financial measures? (?:is|are|should))/i;
const TOPIC = /\b(revenues?|sales|growth|grow|margins?|operating income|net income|earnings|eps|per share|capital (?:expenditures?|spending)|capex|investments?|dividends?|repurchases?|buybacks?|debt|leverage|deleverag\w*|cost savings|savings|costs?|expenses?|opex|headcount|restructuring|production|produce|deliveries|deliver|volume|units?|capacity|stores?|restaurants?|locations|launch\w*|introduc\w*|ship\w*|complete\w*|acquisition|divest\w*|spin-?off|tax rate|cash flow|free cash flow|subscribers?|users|customers|backlog|bookings|factory|fab|plant|node|markets?|countries|branch(?:es)?|members?|accounts|cardholders|merchants|clients|segments?|expan\w*|enter(?:ing)?|openings?|transaction|merger|close|closing|program|productivity|efficienc\w*|targets?)\b/i;
const HAS_NUMBER = /\d/;
const HEADER_ROW = /\b(GAAP|Non-GAAP|Q[1-4]\s*'?\d{2,4}|(?:first|second|third|fourth)[- ]quarter|full[- ]year|FY\s*'?\d{2,4}|outlook|guidance|low|high|midpoint)\b/i;
const DONE = /\b(was|were|grew|increased|decreased|declined|rose|fell|reached|totaled|achieved|delivered|produced|opened|closed|launched|introduced|completed|returned|repurchased|reduced|paid|ended|began|started|shipped|generated|recorded|reported|exceeded|delayed|postponed|cancel\w*|discontinued|paused|suspended)\b/i;

// Sentences and one-line table rows from filing text. Short headings with
// "outlook" or "guidance" are joined to the table rows under them, so each
// row keeps its context.
export function trackerSentences(text) {
  const out = [];
  const lines = String(text || "").split(/\n+/).map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);
  const pushSentences = (line) => {
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z“"(])/)) {
      const t = s.trim();
      if (t.length >= 30 && t.length <= 600) out.push(t);
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isOutlookHeading(line)) {
      const block = outlookBlock(line, lines, i + 1);
      if (block.rows.length) {
        out.push(...block.sentences, ...block.rows);
        i = block.next - 1;
        continue;
      }
    }
    pushSentences(line);
  }
  return out;
}

// "Business Outlook", "Fourth-Quarter 2025 Outlook", "2025 Guidance".
// "Reports Third Quarter Results and Updates Full Year Guidance" heads a
// list of results, not an outlook.
const RESULTS_HEADING = /\b(reports?|reported|results|delivers?|updates?|raises?|reaffirms?)\b[^:]*\b(guidance|outlook)\b|\band (?:updates|raises|reaffirms|lowers|maintains) /i;
const isOutlookHeading = (line) => line.length <= 80 && /\b(outlook|guidance)\b/i.test(line) && !RESULTS_HEADING.test(line) && !/[.!?:;]$/.test(line) && !NOISE.test(line);
// A row under such a heading that states a result ("Operating Income Grew 63%").
const RESULT_ROW = /^[^:]{0,120}\b(?:outlook|guidance)\b[^:]{0,40}:\s*[^|]*?\b(grew|was|were|declined|increased|decreased|rose|fell|delivered|reached)\b/i;
export const OUTLOOK_ROW = /^[^:]{0,80}\b(outlook|guidance)\b[^:]{0,40}: /i;

// The rows of an outlook table under its heading. Each row is written as
// "<heading>: <column labels> | <row>", so every row says which period and
// which column (GAAP or non-GAAP) its numbers belong to.
function outlookBlock(heading, lines, start) {
  const rows = [];
  const sentences = [];
  let header = null;
  let prevHeader = false;
  let j = start;
  for (; j < lines.length && rows.length < 24; j++) {
    const r = lines[j];
    if (r.length > 300) break;
    const valued = /[$%]|\d+(\.\d+)?\s*(billion|million|thousand)\b/i.test(r);
    // Full sentences inside the block (an intro, a note) stay sentences.
    if (r.length > 80 && /[.!?]["”]?$/.test(r)) { if (!NOISE.test(r)) sentences.push(r); prevHeader = false; continue; }
    if (NOISE.test(r)) break;
    if (!valued && HEADER_ROW.test(r)) { header = r; prevHeader = true; continue; }
    if (!HAS_NUMBER.test(r)) {
      // "Approximately Approximately" under the column labels belongs to them.
      if (prevHeader && r.length <= 60) { header = `${header} ${r}`; continue; }
      break;
    }
    rows.push(`${heading}: ${header ? `${header} | ` : ""}${r}`);
    prevHeader = false;
  }
  return { rows, sentences, next: j };
}

export function forwardScore(s) {
  if (NOISE.test(s)) return 0;
  if (!STRONG.test(s)) return 0;
  if (VAGUE_ONLY.test(s) && !/\b(expects?|plans?|intends?|will|target|guidance|outlook)\b/i.test(s)) return 0;
  const topic = TOPIC.test(s) ? 1 : 0;
  const number = HAS_NUMBER.test(s) ? 1 : 0;
  const dated = /\b20\d\d\b|\b(next|this|coming) (quarter|year)|\bfull[- ]year\b|\b(first|second|third|fourth|december|march|june|september) quarter\b/i.test(s) ? 1 : 0;
  return 1 + topic + number + dated;
}

export function resultScore(s) {
  if (NOISE.test(s) || !TOPIC.test(s)) return 0;
  const done = DONE.test(s) ? 2 : 0;
  const number = HAS_NUMBER.test(s) ? 1 : 0;
  return done + number;
}

function pick(list, score, { max, maxChars, min }) {
  const scored = list.map((s, i) => ({ s, i, score: score(s) })).filter((x) => x.score >= min);
  const seen = new Set();
  const picked = [];
  let chars = 0;
  for (const x of [...scored].sort((a, b) => b.score - a.score || a.i - b.i)) {
    const key = x.s.toLowerCase().slice(0, 90);
    if (seen.has(key) || picked.length >= max || chars + x.s.length > maxChars) continue;
    seen.add(key);
    picked.push(x);
    chars += x.s.length;
  }
  return picked.sort((a, b) => a.i - b.i).map((x) => x.s);
}

export const PASSAGE_LIMITS = {
  forward: { max: 40, maxChars: 12000, min: 3 },
  results: { max: 70, maxChars: 16000, min: 2 },
};

// The short passages kept from one filing: forward-looking ones (to find
// promises) and results ones (to find evidence later).
export function filingPassages(text) {
  const all = trackerSentences(text);
  return {
    forward: pick(all, forwardScore, PASSAGE_LIMITS.forward),
    results: pick(all, resultScore, PASSAGE_LIMITS.results),
  };
}

// The part of each filing the tracker reads: MD&A for 10-K and 10-Q, the
// press release exhibit for earnings 8-Ks. `get(url, "json"|"text")`.
// The press release in an earnings 8-K: EX-99.1 by name, else the largest
// HTML document other than the 8-K cover and the XBRL viewer pages.
export function pickRelease(index, primaryDocument) {
  const named = pickExhibit(index);
  if (named) return named;
  const items = (index?.directory?.item || []).filter((i) => /\.html?$/i.test(i.name)
    && i.name !== primaryDocument && !/^R\d+\.htm$|index|FilingSummary/i.test(i.name));
  return items.sort((a, b) => Number(b.size || 0) - Number(a.size || 0))[0] || null;
}

// The text the tracker reads from one filing: { url, text, full }. `text`
// is the press release (8-K) or the MD&A (10-K, 10-Q); `full` is the whole
// document, used for results. Null when the SEC couldn't be read.
export async function loadFilingText(cik, f, { get }) {
  if (f.form === "DEF 14A") {
    const url = `${archiveUrl(cik, f.accession)}/${f.primaryDocument}`;
    const html = await get(url, "text");
    if (html == null) return null;
    return { url, text: "", full: filingText(html), proxy: true };
  }
  if (f.form === "8-K") {
    const index = await get(`${archiveUrl(cik, f.accession)}/index.json`, "json");
    if (!index) return null;
    const ex = pickRelease(index, f.primaryDocument);
    if (!ex) return { url: `${archiveUrl(cik, f.accession)}/`, text: "", full: "" };
    const url = `${archiveUrl(cik, f.accession)}/${ex.name}`;
    const html = await get(url, "text");
    if (html == null) return null;
    const text = filingText(html);
    // Items 7.01 and 8.01: only investor day presentations and shareholder letters.
    if (isInvestor8K(f) && !INVESTOR_DOC.test(text.slice(0, 20000))) return { url, text: "", full: "" };
    return { url, text, full: text };
  }
  const url = `${archiveUrl(cik, f.accession)}/${f.primaryDocument}`;
  const html = await get(url, "text");
  if (html == null) return null;
  const full = filingText(html);
  return { url, text: mdaSection(full), full };
}

export async function loadFilingPassages(cik, f, { get }) {
  const t = await loadFilingText(cik, f, { get });
  if (!t) return null;
  return { url: t.url, ...filingPassages(t.text) };
}

// ── Results passages (evidence for later checks) ────────────────
// What happened, from the whole earnings release, 10-Q or 10-K: sentences
// about results and launches, and table rows written with the table's period
// labels in front ("Three Months Ended Sep 27, 2025 Sep 28, 2024 | Non-GAAP
// earnings per share $0.23 $(0.46)"), so each figure says which period and
// column it belongs to.
const RESULT_TOPIC = new RegExp(`${TOPIC.source}|\\b(released|release[sd]? of|available|announced|unveiled|debuted|rolled out|products?|services?|platform|program|opened|closed|completed|non-gaap|adjusted|organic|comparable)\\b`, "i");
const RESULT_DONE = new RegExp(`${DONE.source}|\\b(released|announced|unveiled|debuted|became available|made available|rolled out|went live|commenced|finished|entered|signed)\\b`, "i");
const TABLE_HEAD = /\b((three|six|nine|twelve) months ended|(quarter|year|weeks?|period)s? ended|q[1-4]\s*'?\d{2,4}|(first|second|third|fourth)[- ]quarter|fy\s*'?\d{2,4}|fiscal (year )?20\d\d|full[- ]year 20\d\d)\b|\b20\d\d\b.*\b20\d\d\b/i;
const isTableHead = (l) => l.length <= 160 && !/[$%]/.test(l) && !/[.!?;:]$/.test(l) && TABLE_HEAD.test(l) && !NOISE.test(l);
const isTableRow = (l) => l.length <= 240 && /^[A-Za-z(“"]/.test(l) && !/[.!?]["”]?$/.test(l) && /[$%]|\d[\d,]*\.\d|\d{1,3}(,\d{3})+/.test(l);

export function resultSentences(text) {
  const out = [];
  let head = null;
  let rows = 0;
  const lines = String(text || "").split(/\n+/).map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);
  for (const line of lines) {
    if (isTableHead(line)) { head = line; rows = 0; continue; }
    if (head && rows < 60 && isTableRow(line)) { out.push(`${head} | ${line}`); rows += 1; continue; }
    if (line.length > 160 && /[.!?]["”]?$/.test(line)) head = null;
    for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z“"(])/)) {
      const t = s.trim();
      if (t.length >= 30 && t.length <= 600) out.push(t);
    }
  }
  return out;
}

export function resultScore2(s) {
  if (NOISE.test(s) || !RESULT_TOPIC.test(s)) return 0;
  const done = RESULT_DONE.test(s) ? 2 : 0;
  const number = HAS_NUMBER.test(s) ? 1 : 0;
  const row = s.includes(" | ") ? 1 : 0;
  const adjusted = /\b(non-gaap|adjusted|organic|comparable|free cash flow)\b/i.test(s) ? 1 : 0;
  return done + number + row + adjusted;
}

export const RESULT_LIMITS = { max: 160, maxChars: 40000, min: 2 };

export function resultPassages(fullText) {
  return pick(resultSentences(fullText), resultScore2, RESULT_LIMITS);
}

// ── Quotes ──────────────────────────────────────────────────────

export const norm = (s) => String(s || "")
  .toLowerCase()
  .replace(/[“”„"]/g, '"').replace(/[‘’‚']/g, "'")
  .replace(/[‐‑‒–—−]/g, "-")
  .replace(/\s+/g, " ")
  .trim();

// True only when the quote appears word for word in the passage (ignoring
// case, curly quotes, dash style and spacing). Ellipses are not allowed: a
// quote with "..." is a stitched quote, so it fails.
export function quoteInPassage(quote, passage) {
  const q = norm(quote).replace(/^["']+|["']+$/g, "");
  if (q.length < 20 || /\.\.\.|…/.test(q)) return false;
  // Tables space figures their own way ("$ (0.04)" vs "$(0.04)").
  return norm(passage).includes(q) || norm(passage).replace(/\s+/g, "").includes(q.replace(/\s+/g, ""));
}

// ── Numbers ─────────────────────────────────────────────────────

const SCALE = { thousand: 1e3, k: 1e3, million: 1e6, mn: 1e6, mm: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9, trillion: 1e12, tn: 1e12, t: 1e12 };
const NUM = /(\$\s?)?(\(?-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\(?-?\d+(?:\.\d+)?)\)?\s*(%|percent\b|per ?cent\b|thousand\b|million\b|billion\b|trillion\b|bn\b|mn\b|mm\b|tn\b|[kKmMbBtT]\b)?/g;

// Every number in a piece of text: { value, dollar, percent, scale, index }.
// Four-digit years (1990-2100 with no $, % or scale) are skipped.
export function parseNumbers(text) {
  const s = String(text || "");
  const out = [];
  let m;
  NUM.lastIndex = 0;
  while ((m = NUM.exec(s))) {
    // "(0.24)" in accounting style is negative.
    let raw = m[2].startsWith("(") ? `-${m[2].replace(/[(),-]/g, "")}` : m[2].replace(/[(),]/g, "");
    // "13.6-14.6": the dash after a digit is a range dash, not a minus sign.
    // So is a dash right after a percent sign: "35.0%-40.0%".
    if (raw.startsWith("-") && /[\d.%]/.test(s[m.index - 1] || "")) raw = raw.slice(1);
    // "negative 2.0%", "minus 3%".
    if (!raw.startsWith("-") && /\b(negative|minus)\s*$/i.test(s.slice(Math.max(0, m.index - 10), m.index))) raw = `-${raw}`;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const unit = (m[3] || "").toLowerCase().replace(/\s/g, "");
    const percent = unit === "%" || unit === "percent";
    const scale = !percent && unit ? SCALE[unit] || null : null;
    const dollar = !!m[1];
    if (!dollar && !percent && !scale && /^\d{4}$/.test(raw) && value >= 1990 && value <= 2100) continue;
    out.push({ value, dollar, percent, scale, index: m.index });
  }
  return out;
}

const UNITS = ["usd", "usd_per_share", "percent", "count"];

// Turns the exact target words into numbers: { lo, hi, kind, unit } with
// percentages as fractions (11% → 0.11) and money in dollars. Returns null
// when the words don't hold a usable number for the unit.
//   kind: "range" | "point" | "min" (at least) | "max" (at most)
// "high-teens", "mid-single-digit", "low double digits": the usual reading
// of these words, as percentages.
const WORD_RANGES = [
  [/\blow[- ]single[- ]digits?\b/i, 0.01, 0.03], [/\bmid[- ]single[- ]digits?\b/i, 0.04, 0.06], [/\bhigh[- ]single[- ]digits?\b/i, 0.07, 0.09],
  [/\blow[- ]double[- ]digits?\b/i, 0.10, 0.13], [/\bmid[- ]double[- ]digits?\b/i, 0.14, 0.16], [/\bhigh[- ]double[- ]digits?\b/i, 0.17, 0.19],
  [/\blow[- ]teens\b/i, 0.11, 0.13], [/\bmid[- ]teens\b/i, 0.14, 0.16], [/\bhigh[- ]teens\b/i, 0.17, 0.19],
  [/\blow[- ]twenties\b/i, 0.20, 0.23], [/\bmid[- ]twenties\b/i, 0.24, 0.26], [/\bhigh[- ]twenties\b/i, 0.27, 0.29],
  [/\bdouble[- ]digits?\b/i, 0.10, null], [/\bsingle[- ]digits?\b/i, 0.01, 0.09],
];
export function wordTarget(text) {
  for (const [re, lo, hi] of WORD_RANGES) {
    if (!re.test(text)) continue;
    return hi == null ? { lo, hi: lo, kind: "min", unit: "percent", words: true } : { lo, hi, kind: "range", unit: "percent", words: true };
  }
  return null;
}

export function parseTarget(targetText, unit, comparison, quote = "") {
  if (!UNITS.includes(unit)) return null;
  const nums = parseNumbers(targetText);
  if (!nums.length) return unit === "percent" ? wordTarget(targetText) : null;
  // A scale, $ or % written once applies to both ends of a range; a table
  // label such as "Revenue ($B)" or "(In Billions)" gives the scale too.
  const hint = unit === "usd" ? (/\(\s*\$?\s?B\s*\)|\bin billions\b/i.test(quote) ? 1e9 : /\(\s*\$?\s?M\s*\)|\bin millions\b/i.test(quote) ? 1e6 : null) : null;
  const scale = nums.find((n) => n.scale)?.scale || hint;
  const dollar = nums.some((n) => n.dollar);
  const percent = nums.some((n) => n.percent);
  if (unit === "percent" && !percent) return null;
  if (unit !== "percent" && percent) return null;
  if (unit === "usd" && !dollar && !scale) return null;
  if (unit === "usd_per_share" && !dollar && !/per (diluted )?share/i.test(`${targetText} ${quote}`)) return null;
  const val = (n) => {
    if (unit === "percent") return n.value / 100;
    return n.value * (n.scale || scale || 1);
  };
  const words = `${targetText} ${quote}`;
  let kind = nums.length >= 2 && /\b(to|and|through)\b|[-–—]/.test(targetText) ? "range" : "point";
  // Two figures with other words between them ("1 billion people and 50
  // million businesses") are two targets, not a range.
  if (kind === "range") {
    const between = targetText.slice(nums[0].index, nums[1].index)
      .replace(/^\$?\s?\(?-?[\d.,]+\)?\s*(%|percent|per ?cent|thousand|million|billion|trillion|bn|mn|mm|tn|[kKmMbBtT]\b)?/i, "");
    if (!/^\s*(?:to|and|through|-|–|—|to\s+up|and\s+up)?\s*(?:negative|minus)?\s*\$?\s*$/i.test(between)) return null;
  }
  // "negative 2.0%-to-flat", "flat to up 2%": flat is zero.
  if (nums.length === 1 && /\bflat\b/i.test(targetText) && /\bto\b|[-–—]/.test(targetText)) {
    const a = val(nums[0]);
    return { lo: Math.min(a, 0), hi: Math.max(a, 0), kind: "range", unit };
  }
  if (kind === "point") {
    if (comparison === "at_least" && /\b(at least|more than|greater than|exceed\w*|minimum|or more|or higher|or greater|above|over|north of)\b/i.test(words)) kind = "min";
    if (comparison === "at_most" && /\b(at most|less than|below|under|up to|no more than|or less|or lower|maximum|not to exceed|south of)\b/i.test(words)) kind = "max";
  }
  const a = val(nums[0]);
  const b = kind === "range" ? val(nums[1]) : a;
  return { lo: Math.min(a, b), hi: Math.max(a, b), kind, unit };
}

const mid = (t) => (t.lo + t.hi) / 2;

// The gap between what happened and what was guided: relative for money and
// counts ((actual − midpoint) ÷ |midpoint|), in points for percentages and
// in dollars for per-share figures (EPS near zero makes percentages useless).
export function guidanceGap(target, actual) {
  const anchor = target.kind === "min" ? target.lo : target.kind === "max" ? target.hi : mid(target);
  if (target.unit === "percent" || target.unit === "usd_per_share") return actual - anchor;
  if (anchor === 0) return null;
  return (actual - anchor) / Math.abs(anchor);
}

// Status for a numeric promise, from the rules in RULES:
//   range — inside the range: Kept; outside by no more than the partly
//           tolerance (measured from the nearer end): Partly kept.
//   point — within the kept tolerance: Kept; within the partly one: Partly kept.
//   min / max — on the right side of the bound: Kept; short of it by no more
//           than the partly tolerance: Partly kept.
//   Beating guidance in the good direction (higher revenue, lower debt)
//   counts as Kept. Otherwise anything past the partly tolerance is Missed.
//   Point targets said "approximately" use RULES.approx / approxPoints.
export function numericStatus(target, actual, metric) {
  const dir = METRICS[metric]?.dir ?? 0;
  // "approximately" widens the band for point targets only.
  const wide = target.approx && target.kind === "point";
  const rel = wide ? RULES.approx : RULES.relative;
  const pts = wide ? RULES.approxPoints : RULES.points;
  const near = (edge, level) => {
    const d = Math.abs(actual - edge);
    if (target.unit === "percent") return d <= pts[level] + 1e-12;
    if (target.unit === "usd_per_share") return d <= Math.max(rel[level] * Math.abs(edge), RULES.perShare[level]) + 1e-9;
    return edge !== 0 && d / Math.abs(edge) <= rel[level] + 1e-12;
  };
  if (target.kind === "min") return actual >= target.lo ? "kept" : near(target.lo, "partly") ? "partly" : "missed";
  // A ceiling on something where more is better is beaten by going over it.
  if (target.kind === "max") return actual <= target.hi || dir > 0 ? "kept" : near(target.hi, "partly") ? "partly" : "missed";
  const beat = (dir > 0 && actual > target.hi) || (dir < 0 && actual < target.lo);
  if (target.kind === "range") {
    if ((actual >= target.lo && actual <= target.hi) || beat) return "kept";
    return near(actual < target.lo ? target.lo : target.hi, "partly") ? "partly" : "missed";
  }
  if (near(target.lo, "kept") || beat) return "kept";
  return near(target.lo, "partly") ? "partly" : "missed";
}

// ── Periods and actuals ─────────────────────────────────────────

const monthEnd = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return isoDay(new Date(Date.UTC(y, m, 0)));
};
export const shiftDays = (iso, days) => isoDay(new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000));

// The deadline as a date: the last day of the month the period ends in.
export function deadlineDate(period) {
  if (!period?.ends || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period.ends)) return null;
  return monthEnd(period.ends);
}

// The financials row for a period ending in a given month (52/53-week years
// end a few days either side of the month, so ±12 days).
export function rowForPeriod(rows, type, ends) {
  const end = monthEnd(ends);
  const lo = shiftDays(`${ends}-01`, -12);
  const hi = shiftDays(end, 12);
  return rows.find((r) => r.period_type === type && r.period_end >= lo && r.period_end <= hi) || null;
}

function priorYearRow(rows, row) {
  const lo = shiftDays(row.period_end, -365 - 20);
  const hi = shiftDays(row.period_end, -365 + 20);
  return rows.find((r) => r.period_type === row.period_type && r.period_end >= lo && r.period_end <= hi) || null;
}

const okNum = (v) => typeof v === "number" && Number.isFinite(v);
const ratio = (a, b) => (okNum(a) && okNum(b) && b !== 0 ? a / b : null);

// The actual figure for a promise from SEC financial data, or null.
// { value, periodEnd, periodType, row }
export function actualFor(p, rows) {
  const type = p.deadline?.kind === "quarter" ? "Q" : p.deadline?.kind === "year" ? "FY" : null;
  if (!type || !p.deadline?.ends) return null;
  const row = rowForPeriod(rows, type, p.deadline.ends);
  if (!row) return null;
  const prior = () => priorYearRow(rows, row);
  let value = null;
  let basis = null;
  switch (p.metric) {
    case "revenue": value = row.revenue; break;
    case "gross_margin": value = ratio(row.gross_profit, row.revenue); break;
    case "operating_margin": value = ratio(row.operating_income, row.revenue); break;
    case "operating_income": value = row.operating_income; break;
    case "net_income": value = row.net_income; break;
    case "eps": value = row.eps_diluted; break;
    case "capex": value = okNum(row.capex) ? Math.abs(row.capex) : null; break;
    case "buybacks":
      if (!okNum(row.share_repurchases)) break;
      if (p.net) {
        // Net of employee stock proceeds: repurchases minus stock issued.
        value = okNum(row.stock_issued) ? Math.abs(row.share_repurchases) - Math.abs(row.stock_issued) : null;
        basis = "net";
      } else {
        value = Math.abs(row.share_repurchases);
        basis = "gross";
      }
      break;
    case "total_debt": value = row.total_debt; break;
    case "revenue_growth": { const pr = prior(); value = pr ? ratio(row.revenue, pr.revenue) : null; if (value != null) value -= 1; break; }
    case "eps_growth": { const pr = prior(); value = pr && pr.eps_diluted > 0 ? ratio(row.eps_diluted, pr.eps_diluted) : null; if (value != null) value -= 1; break; }
    case "debt_reduction": {
      const base = [...rows].filter((r) => r.period_type !== "TTM" && r.period_end <= p.dateMade && okNum(r.total_debt)).sort((a, b) => (a.period_end < b.period_end ? 1 : -1))[0];
      value = base && okNum(row.total_debt) ? base.total_debt - row.total_debt : null;
      break;
    }
    default: value = null;
  }
  // A dollar target and a reported total more than 20 times apart aren't the
  // same thing (an increase compared with a total, a lost scale): no result.
  if (okNum(value) && p.target?.unit === "usd" && value !== 0) {
    const size = Math.max(Math.abs(p.target.lo), Math.abs(p.target.hi));
    if (size > 0 && (Math.abs(value) / size > 20 || size / Math.abs(value) > 20)) return null;
  }
  return okNum(value) ? { value, periodEnd: row.period_end, periodType: type, row, basis } : null;
}

// ── Promises from the AI ────────────────────────────────────────

const PERIOD_KINDS = new Set(["quarter", "year", "multi_year", "date", "none"]);

function hash(s) {
  let h = 0x811c9dc5;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

// The deadline month as "YYYY-MM". A bare month ("09") gets its year from
// the only year in the quote, else the first such month after the period
// the filing covers.
export function resolveEnds(ends, quote, f) {
  const s = typeof ends === "string" ? ends.trim() : "";
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return s;
  const mm = /^(0?[1-9]|1[0-2])$/.test(s) ? s.padStart(2, "0") : null;
  if (!mm) return null;
  const years = [...new Set(String(quote).match(/\b20\d\d\b/g) || [])];
  if (years.length === 1) return `${years[0]}-${mm}`;
  const from = (f.reportDate || f.filed).slice(0, 7);
  const y = Number(from.slice(0, 4));
  return `${y}-${mm}` >= from ? `${y}-${mm}` : `${y + 1}-${mm}`;
}

// Checks one promise from the extraction reply against its filing. Returns
// the cleaned promise, or null when it fails any rule (and is dropped).
//   raw: { passage: "F2.7", quote, metric, measurable, target_text, comparison,
//          unit, period: { kind, ends } }
//   filings: { F2: { accession, form, filed, reportDate, url, forward: [...] } }
// The target words are the size of a headwind or tailwind ("a 4% to 5% currency headwind").
const headwindTarget = (q, t) => {
  const at = q.indexOf(t);
  return /\b(?:headwinds?|tailwinds?)\b/.test(t) || (at >= 0 && /^[^.;]{0,40}\b(?:headwinds?|tailwinds?)\b/.test(q.slice(at + t.length)));
};
const LEVEL_METRICS = new Set(["revenue", "operating_income", "net_income"]);
const INCREMENT = /\b(?:increase|add|boost|lift|raise|grow)\w*\s+(?:our\s+|annual\s+|total\s+)?(?:revenues?|sales|operating income|net income|earnings)\s+(?:by\s+)?(?:approximately\s+|about\s+|roughly\s+)?\$|\bof which will benefit\b|\bincremental\s+(?:revenues?|sales)\b|\b(?:benefit|contribut\w*)\s+(?:to\s+)?(?:revenues?|sales|fiscal)\b/i;
const SCALE_FACTOR = { thousands: 1e3, millions: 1e6, billions: 1e9 };
const MILLIONS_METRICS = new Set(["capex", "revenue", "operating_income", "net_income", "free_cash_flow", "buybacks", "total_debt", "debt_reduction", "expenses", "dividends", "cost_savings"]);
const COMPLETES_PROGRAM = /\b(complet\w*|finish\w*|exhaust\w*)\b[^.]{0,80}\b(authori[sz]ations?|programs?)\b/i;
const OWED = /\b(tax (?:payments?|liabilit\w*|deposits?|assessments?|settlements?|disputes?|litigation)|incremental tax|tax and interest|tax years|transition tax|legal settlements?|settlement (?:payments?|amounts?)|litigation|judgments?|fines?|penalt\w*|milestone payments?|contingent consideration|amounts? (?:owed|payable)|remaining payments?)\b/i;
const PAST_RESULT = /^[^,;:]{0,90}\b(grew|was|were|declined|increased|decreased|rose|fell|totaled|reached)\b/i;
const PROMISE_WORDS = /\b(expect\w*|will|guidance|outlook|target\w*|plan\w*|goal|on track|anticipat\w*|intend\w*|aim\w*|forecast\w*|project\w*|by (?:the end of )?20\d\d)\b/i;
const OUTSIDE = /\b(foreign currency|exchange rates?|currency|inflation\w*|supply chain|economic|macroeconomic|interest rates?|fewer days|more days|additional days|commodit\w*|weather|headwinds?|tailwinds?)\b/i;

// When sales already under contract will be counted as revenue ("We expect to
// recognize approximately 45% of this revenue over the next 12 months"): an
// accounting schedule, not a growth goal. Microsoft's 45% was read as a
// target for sales growth and marked missed; Alphabet, Cisco, ICE and Disney
// write the same sentence. The tax effect of moving intangible property
// inside the group isn't a goal either.
const RECOGNIZE = /\brecogni[sz](?:e|ed|ing)\b/i;
const CONTRACTED = /\bbacklog\b|\bRPO\b|performance obligations?|\b(?:unearned|deferred) revenues?\b|\bof this revenue\b|\brecogni[sz]ed as revenues?\b|\b(?:amounts?|half) as revenues?\b|\bin the remainder of fiscal\b/i;
const INTANGIBLE_TRANSFER = /\btransfers? of intangible (?:propert|asset)/i;
const COST_WORDS = /\b(charges?|costs?|expenses?|severance|compensation|restructuring)\b/i;
export const isAccountingSchedule = (quote) => INTANGIBLE_TRANSFER.test(quote || "")
  || (RECOGNIZE.test(quote || "") && CONTRACTED.test(quote) && !COST_WORDS.test(quote));

// What a change in accounting will do to a figure ("it is estimated this
// change will increase our fiscal year 2023 operating income by $3.7
// billion", from longer server lives: Microsoft, Alphabet, Amazon, Meta,
// Intel, NVIDIA). It's arithmetic, not something the business promised to do.
const PROFIT_OR_COST = new Set(["operating_income", "net_income", "eps", "gross_margin", "operating_margin", "expenses", "other"]);
const CHANGE_EFFECT = /\bthis change\b.*\b(?:increase|reduce|decrease|benefit|result)|\b(?:benefit|increase|decrease|reduction)\b.*\bfrom this change\b/i;
const ACCOUNTING_CHANGE = /\bchange in (?:accounting )?(?:estimate|principle|useful li)|\bour accounting for\b.*\bcompleted\b/i;
const LESS_DEPRECIATION = /\b(?:reduc\w*|lower|accelerated)\b[^.]{0,40}\bdepreciation\b|\bdepreciation\b[^.]{0,40}\breduc\w*/i;
const ESTIMATED_EFFECT = /\bestimate an? (?:increase|decrease|reduction) in\b.*\b(?:operating|net) income\b/i;
export function isAccountingEstimate(p) {
  const q = p.quote || "";
  if (!PROFIT_OR_COST.has(p.metric)) return false;
  return ACCOUNTING_CHANGE.test(q) || CHANGE_EFFECT.test(q) || LESS_DEPRECIATION.test(q)
    || (ESTIMATED_EFFECT.test(q) && (p.evidence || []).some((e) => /\bdepreciation\b|\bchange in estimate\b/i.test(e.quote || "")));
}

// First published after its own deadline (a bonus target disclosed once the
// year was over): the result was already known, so it isn't a promise.
export const madeAfterDeadline = (p) => !!(p.deadline?.date && p.dateMade && p.dateMade > p.deadline.date);
const notAPromise = (p) => isAccountingSchedule(p.quote) || isAccountingEstimate(p) || madeAfterDeadline(p);

// "Our target was over 110% of our FY19 result, and we achieved 101% of this
// target": the percentage is of the target, so 100% or more met it. It had
// been compared with the 110%.
const OF_TARGET = /\b(?:target|goal)\b.*\bachieved (\d+(?:\.\d+)?)\s?% of(?:\s+(?:this|the|that|our) (?:target|goal)\b.*|\s*\.?\s*$)/i;
// "Plan to open 20 additional warehouses in the remainder of fiscal 2025" is
// about part of a year; the filings count the whole year, or the first weeks.
const REST_OF_YEAR = /\b(?:additional|more)\b.*\b(?:in|during|for|over) the (?:remainder|rest) of\b/i;
const REST_OF_YEAR_NOTE = "The goal covers only the rest of that year, and the filings count openings over a different period, so the two can't be compared.";

function correctedPromise(p) {
  const share = Number(String(p.quote || "").match(OF_TARGET)?.[1]) / 100;
  if (share > 0 && ["kept", "partly", "missed"].includes(p.status)) {
    const target = { lo: 1, hi: 1, kind: "point", unit: "percent", text: "100% of the target" };
    return { ...p, target, actual: { unit: "percent", value: share, source: "filing", text: `${+(share * 100).toFixed(1)}% of the target` }, gap: share - 1, status: share >= 1 ? "kept" : share >= 0.95 ? "partly" : "missed", ofTarget: true };
  }
  if (p.metric === "store_count" && REST_OF_YEAR.test(p.quote || "") && ["kept", "partly", "missed"].includes(p.status)) {
    const { actual, gap, ...rest } = p;
    return { ...rest, status: "cant-verify", note: REST_OF_YEAR_NOTE };
  }
  return p;
}

// A tracker result with these corrected, new or saved: the counts are
// rebuilt, and the score is worked out from the promises when shown. No AI.
export function correctedTracker(result) {
  if (!result?.promises) return result;
  const promises = result.promises.filter((p) => !notAPromise(p)).map(correctedPromise);
  if (promises.length === result.promises.length && promises.every((p, i) => p === result.promises[i] || p.ofTarget && result.promises[i].ofTarget)) return result;
  const record = trackRecord(promises);
  return { ...result, promises, record, groups: groupCounts(promises), summary: summaryLine(record, result.filingsRead, result.years), dcf: dcfGuidanceNotes(record) };
}

// A quote that starts mid-sentence ("which we expect to begin launching later
// this year…") doesn't say what is promised: widen it to the start of its
// sentence in the passage ("…the Robotaxi business, which we expect…").
// Word for word from the passage; unchanged when it can't be placed.
const MID_SENTENCE = /^(which|that|who|whom|where|including|and|as well as|while|with|ahead of|both|along with|such as)\b/i;
// Units statements in filing text: "(in millions)", "(dollars in millions,
// except per share data)", "Amounts in thousands", "in millions, except…".
// `general`: names dollars or amounts, or has "except", so it covers the
// prose after it; a bare "(in thousands)" is a table header.
const UNIT_STATEMENT = /\(\s*(?:(?:u\.s\.\s*)?(dollars|\$|amounts?)\s+(?:are\s+)?)?in\s+(thousands|millions|billions)\b([^()]{0,80})\)|\b(dollars|amounts|\$)\s+(?:are\s+)?(?:presented\s+|stated\s+|expressed\s+)?in\s+(thousands|millions|billions)\b|\bin\s+(thousands|millions|billions)(?:\s+of\s+(?:u\.s\.\s+)?dollars)?,\s+except\b/gi;
export function unitStatements(text) {
  return [...String(text || "").matchAll(UNIT_STATEMENT)].map((m) => ({
    at: m.index,
    scale: (m[2] || m[5] || m[6]).toLowerCase(),
    general: !!(m[1] || m[4] || m[6] || /except/i.test(m[3] || "")),
  }));
}
// How far a bare table header like "(in thousands)" reaches.
const TABLE_REACH = 2500;
// The units in force at `pos`: the nearest bare table header within reach,
// else the last general statement before it, else null (none stated).
export function unitsAt(statements, pos) {
  let general = null, bare = null;
  for (const s of statements) {
    if (s.at > pos) break;
    if (s.general) { general = s; bare = null; } else bare = s;
  }
  if (bare && pos - bare.at <= TABLE_REACH) return bare.scale;
  return general ? general.scale : null;
}
// One units value per passage, found by where the passage sits in the text.
export function passageUnits(text, passages) {
  const flatText = String(text || "");
  const st = unitStatements(flatText);
  return (passages || []).map((p) => {
    const pos = flatText.indexOf(String(p).slice(0, 60));
    return pos < 0 ? null : unitsAt(st, pos);
  });
}

export function widenQuote(quote, passage) {
  if (!MID_SENTENCE.test(quote)) return quote;
  const head = quote.slice(0, Math.min(40, quote.length)).toLowerCase();
  const at = passage.toLowerCase().indexOf(head);
  if (at <= 0) return quote;
  const before = passage.slice(0, at);
  const start = Math.max(before.lastIndexOf(". "), before.lastIndexOf("? "), before.lastIndexOf("! "), before.lastIndexOf("\n"));
  const from = start < 0 ? 0 : start + 1;
  const tail = quote.slice(-Math.min(30, quote.length)).toLowerCase();
  const end = passage.toLowerCase().indexOf(tail, at);
  if (end < 0) return quote;
  const wide = passage.slice(from, end + tail.length).trim();
  return wide.length <= 600 && wide.length > quote.length ? wide : quote;
}

export function validatePromise(raw, filings) {
  if (!raw || typeof raw !== "object") return null;
  const ref = String(raw.passage || "");
  const [fid, pidx] = ref.split(".");
  const f = filings[fid];
  const passage = f?.forward?.[Number(pidx) - 1];
  if (!f || typeof passage !== "string") return null;
  const quoted = String(raw.quote || "").trim().replace(/^["“]+|["”]+$/g, "");
  if (quoted.length > 600 || !quoteInPassage(quoted, passage)) return null;
  const quote = widenQuote(quoted, passage);
  if (isAccountingSchedule(quote)) return null;
  // Forward-looking: the passage must contain forward-looking words.
  if (!STRONG.test(passage)) return null;
  if (RESULT_ROW.test(quote) && (RESULTS_HEADING.test(quote.split(":")[0]) || /^\s*and\b/i.test(quote))) return null;
  const source = f.form === "8-K" && isInvestor8K(f) ? "investor" : null;
  // One item of a sentence that promises several ("the HomePod … and
  // AirPower …"): its name must be in the quote.
  const subject = typeof raw.subject === "string" && raw.subject.trim() && norm(quote).includes(norm(raw.subject.trim())) ? raw.subject.trim() : null;
  let metric = Object.hasOwn(METRICS, raw.metric) ? raw.metric : "other";
  // Free cash flow has a better direction (higher), so it gets its own metric.
  if (metric === "other" && /free cash flow/i.test(quote)) metric = "free_cash_flow";
  // Adjusted words in the quote make the promise adjusted, unless the quote
  // also names plain GAAP figures (an outlook table with both columns); then
  // the reply's basis decides which column this promise is.
  const plainGaap = /\bGAAP\b/i.test(quote.replace(/non-?\s?GAAP/gi, ""));
  const adjusted = raw.basis === "adjusted" || (ADJUSTED.test(quote) && !plainGaap);
  let target = null;
  const tt = typeof raw.target_text === "string" ? raw.target_text.trim() : "";
  if (raw.measurable && tt && norm(quote).includes(norm(tt))) {
    target = parseTarget(tt, raw.unit, raw.comparison, quote);
    if (target) { target.text = tt; if (isApprox(quote, tt)) target.approx = true; }
  }
  // Not a promise: a currency or deal effect ("a 4% to 5% currency
  // headwind"), a past result ("Comparable EPS Grew 7% to $0.84"), or a
  // forecast of outside conditions with no target ("we expect inflationary
  // pressures to continue").
  if (target && headwindTarget(norm(quote), norm(tt))) return null;
  // "Increase revenues approximately $370", "$190 of which will benefit fiscal
  // 2025": an amount added to a total, not the total itself. There's no
  // reported figure for the increase alone, so no target.
  if (target && target.unit === "usd" && LEVEL_METRICS.has(metric) && INCREMENT.test(quote)) target = null;
  if (PAST_RESULT.test(quote) && !PROMISE_WORDS.test(quote)) return null;
  if (!target && !["launch", "expansion", "deal", "store_count", "customers", "production"].includes(metric) && OUTSIDE.test(quote)) return null;
  // Estimates of amounts owed (tax payments, legal settlements, milestone or
  // contingent payments) aren't management goals. Tax rate guidance is.
  // An item a figure only leaves out ("free cash flow excluding the fairlife
  // contingent consideration payment") doesn't make it one.
  if (metric !== "tax_rate" && OWED.test(quote.replace(/\b(?:exclud\w*|before|adjusted for)\b[^.;]{0,120}/gi, ""))) return null;
  // "Will complete the execution of the previous $210 billion authorization":
  // the promise is finishing the program, not spending $210 billion again.
  if (target && metric === "buybacks" && COMPLETES_PROGRAM.test(quote)) target = null;
  // An introduction with nothing in it: "Apple is providing the following guidance for its fiscal 2019 first quarter".
  if (!target && /\bthe following (?:guidance|outlook)\b/i.test(quote) && !/:\s*\S/.test(quote)) return null;
  if (PERCENT_METRICS.has(metric) && target && target.unit !== "percent") target = null;
  // A percentage on an amount: a growth rate (revenue → revenue growth, EPS →
  // EPS growth; others stay, checked against later filings), or a currency
  // or deal effect, which isn't a target.
  if (target && target.unit === "percent" && !PERCENT_METRICS.has(metric) && !["other", "strategy", "segment", "customers", "cost_savings", "expenses"].includes(metric)) {
    if (/\b(headwinds?|tailwinds?|impact|currency|structural changes?|acquisitions?,? divestitures?)\b/i.test(quote)) target = null;
    else if (metric === "revenue") metric = "revenue_growth";
    else if (metric === "eps") metric = "eps_growth";
  }
  // Units: a dollar figure with no scale word of its own ("$5,000") is in the
  // units the filing states for that part of the document ("amounts in
  // millions", "(in thousands)"), read when the filing was loaded. Per-share
  // figures are in dollars whatever the table says.
  const stated = f.scales?.[Number(pidx) - 1] || null;
  const perShare = metric === "eps" || /per (?:diluted |basic |common )?share|\bEPS\b/i.test(`${tt} ${quote}`);
  const scaleless = target && target.unit === "usd" && !/\b(thousand|million|billion|trillion|[kmb]n?)\b/i.test(target.text || "");
  if (scaleless && stated && !perShare) {
    const k = SCALE_FACTOR[stated];
    target = { ...target, lo: target.lo * k, hi: target.hi * k, scaleStated: stated };
  } else if (scaleless && !stated) {
    // No units stated: fall back to the size of the number. Dollar amounts
    // under $1,000 that aren't per share mean the scale was lost (a table
    // cell such as "$ 9.8" under a heading in billions): drop the number.
    if (Math.max(Math.abs(target.lo), Math.abs(target.hi)) < 1000 && !perShare) target = null;
    // A company-level figure between $1,000 and $1 million is in millions.
    else if (MILLIONS_METRICS.has(metric) && Math.max(Math.abs(target.lo), Math.abs(target.hi)) < 1e6) {
      target = { ...target, lo: target.lo * 1e6, hi: target.hi * 1e6, scaleAssumed: "millions" };
    }
  } else if (target && target.unit === "usd" && Math.max(Math.abs(target.lo), Math.abs(target.hi)) < 1000 && !perShare) {
    target = null;
  }
  let deadline = null;
  const kind = PERIOD_KINDS.has(raw.period?.kind) ? raw.period.kind : "none";
  const ends = resolveEnds(raw.period?.ends, quote, f);
  const endDate = deadlineDate({ ends });
  // A deadline must be after the period the filing covers and within seven years.
  const floor = (f.reportDate || f.filed).slice(0, 7);
  const ceil = `${Number(f.filed.slice(0, 4)) + 7}-12`;
  if (kind !== "none" && endDate && ends >= floor && ends <= ceil) deadline = { kind, ends, date: endDate };
  return {
    id: `${f.accession}:${hash(`${norm(quote)}|${metric}|${target ? norm(target.text) : ""}|${adjusted}${subject ? `|${norm(subject)}` : ""}`)}`,
    quote,
    metric,
    ...(subject ? { item: subject } : {}),
    measurable: !!target,
    target,
    adjusted,
    ...(metric === "buybacks" && NET_BUYBACK.test(passage) ? { net: true } : {}),
    deadline,
    dateMade: f.filed,
    ...(source ? { source } : {}),
    filing: { accession: f.accession, form: f.form, filed: f.filed, url: f.url, label: filingLabel(f) },
  };
}

// ── Standard guidance sentences, read in code ───────────────────
// "we currently expect our capital expenditures to exceed $9.00 billion in
// 2023 and be between $7.00 to $9.00 billion in each of the following two
// fiscal years" is written the same way every quarter. Reading it in code
// means no quarter's update is lost to an AI pass, and one figure for this
// year and another for later years become separate promises.

const G_AMT = String.raw`\$\s?\d[\d,]*(?:\.\d+)?(?:\s(?:billion|million))?`;
const G_TGT = String.raw`(?:between\s+${G_AMT}\s+(?:to|and)\s+${G_AMT}|(?:exceed|in excess of|approximately|about|around|at least)\s+${G_AMT}|${G_AMT}\s+(?:to|-|–)\s+${G_AMT}|${G_AMT})`;
const G_NOUNS = [["capex", String.raw`capital expenditures`]];
const comparisonOf = (t) => (/^between|\bto\b|[-–]/i.test(t) && /\$.*\$/.test(t) ? "range" : /^(exceed|in excess of|at least)/i.test(t) ? "at_least" : "point");

// Returns raw promises (the extraction reply's shape, without "passage").
export function codeGuidance(text, fyeMonth = "12") {
  const out = [];
  const sentences = String(text).split(/(?<=[.;])\s+(?=[A-Z])/);
  for (const sentence of sentences) {
    for (const [metric, noun] of G_NOUNS) {
      const re = new RegExp(String.raw`expects?\s+(?:our|its|total)?\s*${noun}(?:\s+to\s+support\s+our\s+projects\s+globally)?\s+to\s+(?:be\s+)?(${G_TGT})\s+(?:in|for)\s+(?:fiscal\s+(?:year\s+)?)?(20\d\d)(?:\s*,?\s+and\s+(?:to\s+)?(?:be\s+)?(?:(${G_TGT})\s+)?(?:in\s+)?each\s+of\s+the\s+(?:next|following|subsequent)\s+(\w+)\s+(?:fiscal\s+)?years)?`, "i");
      const m = sentence.match(re);
      if (!m) continue;
      const quote = sentence.trim();
      const year = Number(m[2]);
      const n = m[4] ? yearsCount(m[4]) : null;
      const mk = (tt, kind, endYear) => ({ quote, metric, measurable: true, target_text: tt, comparison: comparisonOf(tt), unit: "usd", basis: "reported", period: { kind, ends: `${endYear}-${fyeMonth}` }, source: "code" });
      if (n && !m[3]) out.push(mk(m[1], "multi_year", year + n));
      else {
        out.push(mk(m[1], "year", year));
        if (n && m[3]) out.push(mk(m[3], "multi_year", year + n));
      }
    }
  }
  return out;
}

// ── Multi-year guidance ─────────────────────────────────────────
// "$6.00 to $8.00 billion in 2022 and each of the next two fiscal years" is
// three promises, one per year, each joining that year's guidance chain, so
// a later "exceed $10 billion in 2024" is a revision of the 2024 one.

const YEAR_COUNT = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const yearsCount = (w) => (/^\d$/.test(w) ? Number(w) : YEAR_COUNT[String(w).toLowerCase()] || null);

// The years a promise covers, or null when it covers one period.
export function coveredYears(p) {
  if (!p.target || !p.deadline?.ends) return null;
  const q = String(p.quote);
  const t = String(p.target.text || "");
  const at = t ? q.toLowerCase().indexOf(t.toLowerCase()) : -1;
  const after = at >= 0 ? q.slice(at + t.length, at + t.length + 120) : "";
  const last = Number(p.deadline.ends.slice(0, 4));
  const each = /\b(each|every|per|a)\s+(?:of\s+the\s+)?(?:(?:next|following|coming)\s+\w+\s+)?(?:fiscal\s+)?years?\b|\bannually\b|\bper annum\b/i;
  let years = null;
  let explicit = false;
  // "in 2022 and each of the next two fiscal years"
  let m = after.match(/^\s*(?:in|for)\s+(?:fiscal\s+(?:year\s+)?)?(20\d\d)\s*,?\s*(?:and|as well as)\s+(?:in\s+)?each\s+of\s+the\s+(?:next|following|subsequent)\s+(\w+)\s+(?:fiscal\s+)?years\b/i);
  if (m && yearsCount(m[2])) {
    const n = yearsCount(m[2]);
    years = Array.from({ length: n + 1 }, (_, i) => Number(m[1]) + i);
    explicit = true;
  }
  // "in each of the following two fiscal years": ending at the deadline year
  if (!years) {
    m = after.match(/^\s*(?:in|for)\s+each\s+of\s+the\s+(?:next|following|subsequent|coming)\s+(\w+)\s+(?:fiscal\s+)?years\b/i);
    if (m && yearsCount(m[1])) years = Array.from({ length: yearsCount(m[1]) }, (_, i) => last - yearsCount(m[1]) + 1 + i);
  }
  // "each year from 2024 to 2026", "2024 through 2026 annually"
  if (!years && each.test(q)) {
    m = q.match(/\b(20\d\d)\s*(?:through|to|-|–|and)\s*(20\d\d)\b/i);
    if (m && Number(m[2]) > Number(m[1]) && Number(m[2]) - Number(m[1]) <= 6) { years = Array.from({ length: Number(m[2]) - Number(m[1]) + 1 }, (_, i) => Number(m[1]) + i); explicit = true; }
  }
  if (!years || years.length < 2) return null;
  // Years named in the sentence stand; "the following two years" counts
  // back from the extracted deadline.
  if (!explicit && years[years.length - 1] !== last) years = years.map((y) => y + (last - years[years.length - 1]));
  return years;
}

// One promise per covered year (ids get ":y<year>"); others unchanged.
export function splitMultiYear(p) {
  const years = coveredYears(p);
  if (!years) return [p];
  const mm = p.deadline.ends.slice(5, 7);
  return years.map((y) => {
    const ends = `${y}-${mm}`;
    return { ...p, id: `${p.id}:y${y}`, deadline: { kind: "year", ends, date: deadlineDate({ ends }) }, multiYear: { from: years[0], to: years[years.length - 1] } };
  });
}

// Same metric, deadline and target restated in a later filing: keep the
// first time it was said.
export function dedupePromises(list) {
  const byKey = new Map();
  for (const p of [...list].sort((a, b) => (a.dateMade < b.dateMade ? -1 : 1))) {
    const key = p.target && p.deadline
      ? `${p.metric}|${p.deadline.ends}|${p.target.kind}|${p.target.lo.toPrecision(6)}|${p.target.hi.toPrecision(6)}|${p.adjusted}`
      : `q|${norm(p.quote)}`;
    if (!byKey.has(key)) byKey.set(key, p);
  }
  return [...byKey.values()];
}

// ── Guidance chains ─────────────────────────────────────────────
// Guidance for the same metric and period, given in several filings, is one
// chain: the original, then each revision. The chain is judged against the
// last guidance given before the period ended; restatements after the period
// ended are not guidance and are left out.

const sameTarget = (a, b) => a.kind === b.kind && a.unit === b.unit
  && Math.abs(a.lo - b.lo) <= 1e-9 * Math.max(1, Math.abs(a.lo)) && Math.abs(a.hi - b.hi) <= 1e-9 * Math.max(1, Math.abs(a.hi));

// How guidance changed from one filing to the next.
export function revisionKind(prev, cur) {
  if (prev.unit !== cur.unit) return "changed";
  if (sameTarget(prev, cur)) return "reaffirmed";
  // "Up to N" is a ceiling: a later figure at or under it isn't a cut, and one
  // above it is a raise.
  if (prev.kind === "max" && cur.kind !== "min") return cur.hi > prev.hi ? "raised" : cur.hi < prev.hi ? "narrowed" : "reaffirmed";
  if (prev.kind === "range" && cur.kind === "range") {
    if (cur.lo >= prev.lo && cur.hi <= prev.hi) return "narrowed";
    if (cur.lo <= prev.lo && cur.hi >= prev.hi) return "widened";
  }
  const m0 = mid(prev);
  const m1 = mid(cur);
  if (Math.abs(m1 - m0) <= 1e-9 * Math.max(1, Math.abs(m0))) {
    // "$3.8 to $4.2 billion", then "about $4 billion": the same middle, said
    // more exactly.
    return prev.kind === "range" && cur.lo >= prev.lo && cur.hi <= prev.hi ? "narrowed" : "changed";
  }
  return m1 > m0 ? "raised" : "lowered";
}

const chainable = (p) => !!(p.target && p.deadline?.ends);

// Turns validated promises into chains (one entry per guided figure) plus
// the other promises, deduplicated. Each chained entry is the judged step
// with `chain`: [{ date, target, quote, url, accession, label, adjusted, change, reaffirmed }].
export function buildChains(list) {
  const groups = new Map();
  const rest = [];
  for (const p of list) {
    if (!chainable(p)) { rest.push(p); continue; }
    const k = `${p.metric}|${p.deadline.kind}|${p.deadline.ends}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const out = [];
  for (const members of groups.values()) {
    // GAAP and adjusted figures given side by side (an outlook table with
    // both columns) are separate chains; a company that switches how it words
    // one figure from one filing to the next keeps a single chain.
    const bases = new Map();
    for (const p of members) {
      const b = bases.get(p.filing.accession) || new Set();
      b.add(p.adjusted);
      bases.set(p.filing.accession, b);
    }
    const sideBySide = [...bases.values()].some((b) => b.size > 1);
    const split = sideBySide ? [members.filter((p) => p.adjusted), members.filter((p) => !p.adjusted)] : [members];
    for (const part of split) if (part.length) out.push(...linkChains(part).map(chainOf));
  }
  return mergeScaleless([...out, ...mergeRepeats(rest)]);
}

// An outlook-table row without its scale ("Projected GAAP Purchases of
// Property, Plant and Equipment (2.2)", in a table "in billions") next to a
// sentence giving the same figure with it ("approximately $2.2 billion"):
// the row is listed as a repeat of the sentence.
export function mergeScaleless(list) {
  const drop = new Set();
  for (const p of list) {
    if (p.target) continue;
    const nums = [...String(p.quote).matchAll(/(\d[\d,]*(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, "")));
    const n = nums[nums.length - 1];
    if (!(n > 0)) continue;
    const host = list.find((t) => t.target?.unit === "usd" && t.metric === p.metric && t.deadline?.ends && t.deadline.ends === p.deadline?.ends
      && [1e9, 1e6].some((k) => Math.abs(n * k - Math.abs(mid(t.target))) <= 0.01 * Math.abs(mid(t.target))));
    if (!host) continue;
    host.repeats = [...(host.repeats || []), { date: p.dateMade, quote: p.quote, url: p.filing.url, label: p.filing.label, accession: p.filing.accession }]
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    drop.add(p);
  }
  return list.filter((p) => !drop.has(p));
}

// Promises without a chain that say the same thing in several filings (the
// same launch in a 10-K and the next 10-Q): the earliest is kept and the
// later ones are listed as repeats. Same metric and deadline month (or none),
// and most of the words in common.
export function mergeRepeats(list) {
  const kept = [];
  for (const p of [...list].sort((a, b) => (a.dateMade < b.dateMade ? -1 : a.dateMade > b.dateMade ? 1 : a.id < b.id ? -1 : 1))) {
    const w = new Set(words(p.quote));
    const same = kept.find((k) => k.metric === p.metric && (k.deadline?.ends || null) === (p.deadline?.ends || null)
      && k.filing.accession !== p.filing.accession
      && (norm(k.quote) === norm(p.quote) || overlap(k._w, w) >= 0.6));
    if (same) {
      same.repeats.push({ date: p.dateMade, quote: p.quote, url: p.filing.url, label: p.filing.label, accession: p.filing.accession });
      continue;
    }
    // The same quote twice in one filing: keep one.
    if (kept.some((k) => k.filing.accession === p.filing.accession && norm(k.quote) === norm(p.quote))) continue;
    kept.push({ ...p, repeats: [], _w: w });
  }
  return kept.map(({ _w, repeats, ...p }) => (repeats.length ? { ...p, repeats } : p));
}

// Figures that could be the same guidance revised: same unit and a plausible
// size (amounts within 2.5×, percentages within 6 points, per share within 3×
// or 25 cents). Different items that share a metric and period (company and
// franchise store openings; a depreciation cut and total expenses) fail this
// or lose on the words around the figure.
export function compatibleTargets(a, b) {
  if (a.unit !== b.unit) return false;
  const m0 = mid(a);
  const m1 = mid(b);
  if (a.unit === "percent") return Math.abs(m1 - m0) <= 0.06 + 1e-12;
  if (a.unit === "usd_per_share") return Math.abs(m1 - m0) <= 0.25 + 1e-12 || (m0 * m1 > 0 && Math.max(m0 / m1, m1 / m0) <= 3);
  if (!(m0 * m1 > 0)) return false;
  return Math.max(m0 / m1, m1 / m0) <= 2.5;
}

// Words right around the target figure ("company-owned restaurants" versus
// "franchise-owned restaurants").
function contextWords(p) {
  const q = norm(p.quote);
  const t = p.target?.text ? norm(p.target.text) : "";
  const at = t ? q.indexOf(t) : -1;
  const win = at >= 0 ? q.slice(Math.max(0, at - 70), at + t.length + 50) : q;
  return new Set(words(win.replace(/[\d$%.,()-]+/g, " ")));
}
const overlap = (a, b) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n += 1;
  return n / (a.size + b.size - n);
};

// Splits the guidance for one metric and period into chains, filing by
// filing: a chain takes at most one figure from each filing, only a figure
// compatible with its latest one, preferring the closest wording.
export function linkChains(members) {
  const byFiling = new Map();
  for (const p of [...members].sort((a, b) => (a.dateMade < b.dateMade ? -1 : a.dateMade > b.dateMade ? 1 : a.id < b.id ? -1 : 1))) {
    const list = byFiling.get(p.filing.accession) || [];
    // Two wordings of the same figure in one filing: keep the first.
    if (!list.some((x) => sameTarget(x.target, p.target) && x.adjusted === p.adjusted)) list.push(p);
    byFiling.set(p.filing.accession, list);
  }
  const chains = [];
  for (const items of byFiling.values()) {
    const pairs = [];
    items.forEach((p, i) => chains.forEach((c, j) => {
      const last = c[c.length - 1];
      if (!compatibleTargets(last.target, p.target)) return;
      pairs.push({ i, j, score: overlap(contextWords(last), contextWords(p)) + (last.adjusted === p.adjusted ? 0.05 : 0) + (sameTarget(last.target, p.target) ? 0.1 : 0) });
    }));
    pairs.sort((a, b) => b.score - a.score);
    const usedI = new Set();
    const usedJ = new Set();
    for (const { i, j } of pairs) {
      if (usedI.has(i) || usedJ.has(j)) continue;
      chains[j].push(items[i]);
      usedI.add(i);
      usedJ.add(j);
    }
    items.forEach((p, i) => { if (!usedI.has(i)) chains.push([p]); });
  }
  return chains;
}

function chainOf(members) {
  const sorted = [...members].sort((a, b) => (a.dateMade < b.dateMade ? -1 : a.dateMade > b.dateMade ? 1 : a.id < b.id ? -1 : 1));
  const end = sorted[0].deadline.date;
  const before = sorted.filter((p) => p.dateMade <= end);
  // Only statements made after the period ended: keep the first, as before.
  const used = before.length ? before : [sorted[0]];
  const steps = [];
  for (const p of used) {
    const prev = steps[steps.length - 1];
    if (prev && prev.filing === p.filing.accession) {
      // Two wordings of one figure in one filing: keep the first.
      if (sameTarget(prev.target, p.target)) continue;
    }
    if (prev && sameTarget(prev.target, p.target)) { prev.reaffirmed += 1; continue; }
    steps.push({
      p, filing: p.filing.accession,
      date: p.dateMade, target: p.target, quote: p.quote, url: p.filing.url, accession: p.filing.accession,
      label: p.filing.label, adjusted: p.adjusted, change: prev ? revisionKind(prev.target, p.target) : "original", reaffirmed: 0,
    });
  }
  const judged = steps[steps.length - 1].p;
  return {
    ...judged,
    chain: steps.map(({ p, filing, ...rest }) => rest),
    revisions: steps.length - 1,
  };
}

// ── Status ──────────────────────────────────────────────────────

// Latest period the company has reported: the newer of the latest financial
// data period and the latest filing's period of report.
export function latestReported(rows, filings) {
  let latest = "";
  for (const r of rows) if (r.period_type !== "TTM" && r.period_end > latest) latest = r.period_end;
  for (const f of filings) if (f.reportDate && f.reportDate > latest && (f.form === "10-K" || f.form === "10-Q")) latest = f.reportDate;
  return latest || null;
}

export const tooEarly = (p, asOf) => !!(p.deadline?.date && asOf && p.deadline.date > asOf);

// Promises scored in code from SEC financial data (no AI): reported
// measures on metrics we store, with a single quarter or year deadline.
export function codeCheckable(p) {
  // The target's unit must be the stored figure's: a growth rate for operating
  // income is never compared with operating income in dollars.
  return !!(p.target && !p.adjusted && METRICS[p.metric]?.stored && (p.deadline?.kind === "quarter" || p.deadline?.kind === "year")
    && PERCENT_METRICS.has(p.metric) === (p.target.unit === "percent"));
}

const PERIOD_WORD = { Q: "quarter", FY: "fiscal year" };
const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// Scores a code-checkable promise. `srcUrl(row, metric)` gives a link to the
// filing behind the figure, when known.
export function scoreFromFinancials(p, rows, { asOf, srcUrl = () => null, srcFiled = () => null } = {}) {
  if (tooEarly(p, asOf)) return { ...p, status: "too-early", evidence: [] };
  const a = actualFor(p, rows);
  if (!a) return { ...p, status: "cant-verify", evidence: [], note: "No SEC figure for that period." };
  return {
    ...p,
    status: numericStatus(p.target, a.value, p.metric),
    actual: { value: a.value, unit: p.target.unit, source: "sec-data" },
    gap: guidanceGap(p.target, a.value),
    evidence: [{
      kind: "sec-data",
      label: `${METRICS[p.metric].label}${a.basis === "net" ? " net of stock issued to employees (repurchases minus stock issued)" : a.basis === "gross" ? " (gross repurchases)" : ""}, ${PERIOD_WORD[a.periodType]} ended ${fmtDate(a.periodEnd)}`,
      value: a.value, unit: p.target.unit,
      url: srcUrl(a.row, p.metric),
      filed: srcFiled(a.row, p.metric),
      ...(a.basis === "net" ? { parts: { repurchased: Math.abs(a.row.share_repurchases), issued: Math.abs(a.row.stock_issued) } } : {}),
    }],
    ...(a.basis ? { basisUsed: a.basis } : {}),
  };
}

// ── Evidence from later filings ─────────────────────────────────

const STOP = new Set("that this with from have will would which their there these those than into about over under also been being were they them other such more most some only very what when where while after before during between through within without because expects expected expect anticipate anticipates continue continues approximately company management fiscal quarter year years total".split(" "));
const words = (s) => [...new Set(norm(s).replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w.length >= 4 && !STOP.has(w)))];
const METRIC_WORDS = {
  revenue: ["revenue", "revenues", "sales"], revenue_growth: ["revenue", "revenues", "sales", "grew", "growth"],
  gross_margin: ["gross", "margin"], operating_margin: ["operating", "margin"], eps: ["share", "earnings", "eps"],
  eps_growth: ["share", "earnings", "eps"], capex: ["capital", "expenditures", "capex"], buybacks: ["repurchased", "repurchases", "buyback", "buybacks"],
  total_debt: ["debt"], tax_rate: ["tax", "rate"], debt_reduction: ["debt", "repaid", "reduced"], dividends: ["dividend", "dividends"],
  expenses: ["expenses", "costs"], cost_savings: ["savings", "cost"], production: ["produced", "production", "deliveries", "delivered", "units"],
  store_count: ["stores", "opened", "locations", "restaurants"], launch: ["launch", "launched", "introduced", "began", "started", "available", "released", "announced", "shipping", "production"],
};

// Candidate evidence for one promise: results passages from filings made
// after the promise (up to 15 months past its deadline), ranked by shared
// words. Returns [{ ref, fid, text }], best first.
// How rare each word is across a company's results passages (rarer words,
// like a product name, count more when ranking evidence).
const dfCache = new WeakMap();
function wordWeights(filings) {
  if (dfCache.has(filings)) return dfCache.get(filings);
  const df = new Map();
  let n = 0;
  for (const f of Object.values(filings)) for (const t of f.results || []) {
    n += 1;
    for (const w of words(t)) df.set(w, (df.get(w) || 0) + 1);
  }
  const weight = (w) => Math.min(3, Math.max(0.5, Math.log((n + 1) / ((df.get(w) || 0) + 1))));
  dfCache.set(filings, weight);
  return weight;
}

export function evidenceCandidates(p, filings, { max = 12 } = {}) {
  const want = new Set([...words(p.quote), ...(isEventPromise(p) || p.program ? (p.repeats || []).flatMap((x) => words(x.quote)) : []), ...(METRIC_WORDS[p.metric] || [])]);
  const weight = wordWeights(filings);
  const year = p.deadline?.ends?.slice(0, 4);
  const until = p.deadline?.date ? shiftDays(p.deadline.date, 460) : null;
  const out = [];
  for (const [fid, f] of Object.entries(filings)) {
    if (f.filed <= p.dateMade || (until && f.filed > until)) continue;
    (f.results || []).forEach((text, i) => {
      // One item of a sentence promising several: passages must name it.
      if (p.item && !norm(text).includes(norm(p.item))) return;
      const w = words(text);
      const shared = w.filter((x) => want.has(x));
      if (shared.length < 2) return;
      let score = shared.reduce((a, x) => a + weight(x), 0);
      if (year && text.includes(year)) score += 1;
      if (p.target && HAS_NUMBER.test(text)) score += 0.5;
      out.push({ ref: `${fid}.${i + 1}`, fid, text, score, filed: f.filed });
    });
  }
  return out.sort((a, b) => b.score - a.score || (a.filed < b.filed ? -1 : 1)).slice(0, max);
}

// ── Counts: the same thing, and net new ─────────────────────────
// A count promise ("open 59 to 64 net new system-wide restaurants") must be
// compared with a count of the same thing: in "Opened 64 system-wide
// restaurants (55 company-owned and 9 franchise-owned) across 23 states", 23
// counts states. The words right after each number say what it counts.

const COUNT_NOUN = /^(restaurant|store|location|unit|club|branch|center|centre|hotel|studio|outlet|shop|warehouse|gym|state|country|countrie|market|city|citie|employee|vehicle|car|deliverie|delivery|customer|member|subscriber|site|facility|facilitie|plant|factory|factorie|propertie|property|home|bed|room|franchise|people|person|countries)$/;
const COUNT_STOP = new Set(["net", "new", "and", "or", "the", "a", "an", "of", "in", "to", "for", "during", "across", "with", "approximately", "about", "around", "between", "total", "additional", "more", "than", "over", "at", "least", "by", "end", "our", "we", "were", "was", "is", "are", "be"]);
const SCALE_WORD = /^(thousand|million|billion|k|m|bn|mn)$/;
const stem = (w) => w.replace(/ies$/, "y").replace(/(?<!s)s$/, "");
const tokensAfter = (text) => String(text).toLowerCase().replace(/[()“”"',;:]/g, " ").split(/\s+/).filter(Boolean);

// What the promise counts: the words after its target ("net new system-wide
// restaurants") and inside it ("55 to 58 company-owned restaurants").
export function countSubject(p) {
  const q = String(p.quote || "");
  const t = String(p.target?.text || "");
  const at = t ? q.toLowerCase().indexOf(t.toLowerCase()) : -1;
  const after = at >= 0 ? q.slice(at + t.length) : "";
  const own = tokensAfter(t).filter((w) => !/\d/.test(w));
  const next = [];
  for (const w of tokensAfter(after)) {
    if (/\d/.test(w) || next.length >= 5) break;
    next.push(w);
  }
  const out = new Set();
  for (const w of [...own, ...next]) if (!COUNT_STOP.has(w) && !SCALE_WORD.test(w) && w.length > 1) out.add(stem(w));
  return out;
}

// Up to three words after a number, skipping scale words.
function followers(text, from) {
  const out = [];
  for (const w of tokensAfter(text.slice(from))) {
    if (/\d/.test(w) || out.length >= 3) break;
    if (SCALE_WORD.test(w)) continue;
    out.push(stem(w));
  }
  return out.filter((w) => !COUNT_STOP.has(w));
}

// +1 for each word shared with what the promise counts, −1 for each other
// counted noun or qualifier ("states", "system-wide" for a company-owned
// promise). null when the number is followed by nothing telling.
function countFit(fw, subject) {
  const telling = fw.filter((w) => subject.has(w) || COUNT_NOUN.test(w) || w.includes("-"));
  if (!telling.length) return null;
  return telling.reduce((a, w) => a + (subject.has(w) ? 1 : -1), 0);
}

const NUMBER_AT = /\d[\d,]*(?:\.\d+)?/g;

// The count to compare with the promise, from the reply's figure if it counts
// the same thing, else the best-fitting number in the evidence ("64
// system-wide restaurants" rather than "23 states"); "a total of" figures are
// totals, not openings. Returns { value, text } or null.
export function countActual(p, evidence, at) {
  const subject = countSubject(p);
  if (!subject.size) return at ? { value: null, text: at } : null;
  const holder = evidence.find((e) => norm(e.quote).includes(norm(at)));
  if (holder && at) {
    const start = norm(holder.quote).indexOf(norm(at));
    const m = at.match(/\d[\d,]*(?:\.\d+)?/);
    if (m && start >= 0) {
      const fit = countFit(followers(holder.quote, start + at.indexOf(m[0]) + m[0].length), subject);
      if (fit > 0) return { value: Number(m[0].replace(/,/g, "")), text: at };
      if (fit == null) return { value: null, text: at };
    }
  }
  let best = null;
  for (const e of evidence) {
    const q = String(e.quote || "");
    for (const m of q.matchAll(NUMBER_AT)) {
      const before = q.slice(Math.max(0, m.index - 14), m.index).toLowerCase();
      if (/total of\s*$|\$\s*$/.test(before)) continue;
      const end = m.index + m[0].length;
      const fit = countFit(followers(q, end), subject);
      if (fit == null || fit <= 0) continue;
      if (!best || fit > best.fit) {
        const tail = q.slice(end).match(/^\s*(?:[^\s\d(),;]+\s*){0,3}/)[0];
        best = { fit, value: Number(m[0].replace(/,/g, "")), text: `${m[0]}${tail}`.trim() };
      }
    }
  }
  return best ? { value: best.value, text: best.text } : null;
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, a: 1, an: 1 };
const countWord = (w) => (/^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[String(w).toLowerCase()] ?? null);
const FORWARD_WORDS = /\b(expects?|expected|anticipat\w*|plans?|planned to|intends?|will|outlook|guidance)\b/i;

// Closures in the promise's year, from filings made in the four months after
// it ended: "and three closures", "we closed one company-owned restaurant",
// "Three company-owned restaurants closed in 2025". Full-year statements
// only. Returns { n, quote, fid } (the largest count found) or null.
export function closuresFor(p, filings) {
  if (!p.deadline?.date) return null;
  const year = p.deadline.ends.slice(0, 4);
  const nouns = [...countSubject(p)].filter((w) => COUNT_NOUN.test(w));
  if (!nouns.length) return null;
  const noun = `(?:${nouns.map((n) => n.replace(/y$/, "(?:y|ie)")).join("|")})s?`;
  const until = shiftDays(p.deadline.date, 125);
  const num = `(\\d+|${Object.keys(NUMBER_WORDS).filter((w) => w.length > 2).join("|")})`;
  const pats = [
    new RegExp(`\\b${num}\\s+(?:[\\w-]+\\s+){0,2}closures?\\b`, "i"),
    new RegExp(`\\bclosed\\s+${num}\\s+(?:[\\w-]+\\s+){0,2}${noun}\\b`, "i"),
    new RegExp(`\\b${num}\\s+(?:[\\w-]+\\s+){0,2}${noun}\\s+(?:were\\s+|was\\s+)?(?:permanently\\s+)?closed\\b`, "i"),
  ];
  let best = null;
  for (const [fid, f] of Object.entries(filings)) {
    if (f.filed <= p.deadline.date || f.filed > until) continue;
    for (const text of f.results || []) {
      if (!new RegExp(`\\b(?:during|in|for)\\s+(?:fiscal\\s+(?:year\\s+)?)?${year}\\b|\\bfiscal\\s+${year}\\b`, "i").test(text)) continue;
      if (/\b(quarter|weeks ended|months ended)\b/i.test(text) || FORWARD_WORDS.test(text)) continue;
      if (!new RegExp(noun, "i").test(text) && !/\bclosures?\b/i.test(text)) continue;
      for (const re of pats) {
        const m = text.match(re);
        const n = m ? countWord(m[1]) : null;
        if (n != null && n < 1000 && (!best || n > best.n)) best = { n, quote: text, fid };
      }
    }
  }
  return best;
}

const NET_NEW = /\bnet\s+(?:new|unit|store|restaurant|openings?|additions?)\b|\bnet of\b[^.]{0,40}\bclos/i;

// Applies one matching reply to a promise. Evidence quotes must appear word
// for word in a candidate passage; the actual figure, if any, must appear in
// a valid evidence quote, and numeric promises are scored by numericStatus.
//   reply: { verdict: "kept"|"partly"|"missed"|"none", evidence: [{ ref, quote }], actual_text }
export function applyMatch(p, reply, filings, candidates) {
  const allowed = new Map(candidates.map((c) => [c.ref, c]));
  const evidence = [];
  for (const e of Array.isArray(reply?.evidence) ? reply.evidence : []) {
    const c = allowed.get(String(e?.ref || ""));
    const quote = String(e?.quote || "").trim().replace(/^["“]+|["”]+$/g, "");
    if (!c || !quoteInPassage(quote, c.text)) continue;
    const f = filings[c.fid];
    evidence.push({ kind: "filing", quote, accession: f.accession, form: f.form, label: filingLabel(f), filed: f.filed, url: f.url });
    if (evidence.length >= 3) break;
  }
  if (!evidence.length) return { ...p, status: "cant-verify", evidence: [] };
  if (p.target) {
    let at = typeof reply?.actual_text === "string" ? reply.actual_text.trim() : "";
    // Spacing differs between tables and replies ("$ 0.13" vs "$0.13").
    const squash = (x) => norm(x).replace(/\s+/g, "");
    const inQuote = at && evidence.some((e) => squash(e.quote).includes(squash(at)));
    // Counts: the figure must count the same thing as the promise.
    let countValue = null;
    if (p.target.unit === "count") {
      const c = countActual(p, evidence, inQuote ? at : "");
      if (!c) return { ...p, status: "cant-verify", evidence, note: "A later filing gives a number, but not a count of the same thing as the promise." };
      if (c.value != null) { countValue = c.value; at = c.text; }
    }
    // A percent target takes the percentage in the figure ("grew 10% to
    // $0.49" is 10%, not 0.49%).
    if (inQuote && p.target.unit === "percent") {
      const pct = at.match(/-?\(?\d+(?:\.\d+)?\)?\s*(?:%|percent\b|per cent\b)/i);
      if (pct) at = pct[0];
    }
    const parsed = countValue != null ? { lo: countValue } : inQuote ? parseTarget(at, p.target.unit, "point", evidence.map((e) => e.quote).join(" ")) : null;
    if (!parsed) return { ...p, status: "cant-verify", evidence };
    let value = parsed.lo;
    // "Net new" guidance: openings minus closures when the filings give them.
    let basis = null;
    if (p.target.unit === "count" && NET_NEW.test(p.quote)) {
      const closed = closuresFor(p, filings);
      if (closed) {
        const f = filings[closed.fid];
        if (!evidence.some((e) => e.quote === closed.quote)) evidence.push({ kind: "filing", quote: closed.quote, accession: f.accession, form: f.form, label: filingLabel(f), filed: f.filed, url: f.url });
        basis = { kind: "net", opened: value, closed: closed.n, text: `${value} opened − ${closed.n} closed = ${value - closed.n} net new` };
        value -= closed.n;
      } else {
        basis = { kind: "openings", opened: value, text: `${value} opened; the filings read don't give closures for ${p.deadline?.ends?.slice(0, 4) || "the period"}, so this counts openings, not net new` };
      }
    }
    // A figure that excludes an item the guidance didn't exclude ("free cash
    // flow excluding the IRS tax litigation deposit") is on another basis.
    const holder = evidence.find((e) => norm(e.quote).includes(norm(at)));
    const item = holder ? excludedItem(holder.quote, p.quote) : null;
    const rebase = item ? rebasedGuidance(p, evidence.filter((e) => e !== holder), item) : null;
    if (item && !rebase) {
      return { ...p, status: "cant-verify", evidence, note: "A later filing gives this figure only excluding an item the guidance didn't exclude." };
    }
    if (rebase) p = { ...p, rebased: { item: item.phrase, quote: rebase.quote, filed: rebase.filed, label: rebase.label, url: rebase.url } };
    // A dollar figure under $1,000, or one far off the target's size, lost its
    // scale (a table "in millions"): not used.
    const size = Math.max(Math.abs(p.target.lo), Math.abs(p.target.hi));
    if (p.target.unit === "usd" && (Math.abs(value) < 1000 || (size && Math.abs(value) > 0 && (Math.abs(value) / size > 20 || size / Math.abs(value) > 20)))) {
      return { ...p, status: "cant-verify", evidence, note: "A later filing gives a figure, but its scale (millions or billions) isn't stated in the quote." };
    }
    return {
      ...p, evidence,
      status: numericStatus(p.target, value, p.metric),
      actual: { value, unit: p.target.unit, source: "filing", text: at, ...(basis ? { basis: basis.kind, basisText: basis.text } : {}) },
      gap: guidanceGap(p.target, value),
      ...(basis ? { note: basis.kind === "net" ? `Net new: ${basis.text}.` : `Openings only: ${basis.text}.` } : {}),
    };
  }
  const verdict = ["kept", "partly", "missed"].includes(reply?.verdict) ? reply.verdict : null;
  return { ...p, status: verdict || "cant-verify", evidence };
}

// "excluding the X" in the result but not in the guidance.
const EXCLUDING = /\b(?:excluding|excludes|excl\.)\s+(?:the\s+)?([a-z][\w-]*(?:\s+[a-z][\w-]*){0,3})/gi;
export function excludedItem(resultQuote, guidanceQuote) {
  const g = norm(guidanceQuote);
  for (const m of String(resultQuote).matchAll(EXCLUDING)) {
    const key = words(m[1]).filter((w) => w.length > 3)[0];
    if (key && !g.includes(key)) return { key, phrase: m[1].trim() };
  }
  return null;
}
export const excludesMore = (resultQuote, guidanceQuote) => !!excludedItem(resultQuote, guidanceQuote);

// Guidance the company re-based before the period ended to exclude the same
// item ("free cash flow excluding the IRS tax litigation deposit of
// approximately $9.2 billion"): the result excluding it is then comparable.
const GUIDANCE_WORDS = /\b(expects?|expected|outlook|guidance|projected|anticipates?|plans?)\b/i;
export function rebasedGuidance(p, evidence, item) {
  const end = p.deadline?.date;
  return evidence.find((e) => e.filed && end && e.filed <= end && GUIDANCE_WORDS.test(e.quote) && norm(e.quote).includes(item.key)) || null;
}

// ── One-time explanations ───────────────────────────────────────
// A Missed or Partly kept result that the reporting filing itself explains
// with a one-time item ("absent the valuation allowance charge, our effective
// tax rate would have been 13%"). Shown as a note with its quote and counted
// separately; the status is not changed.

export const ONE_TIME = /\b(one-?time|non-?recurring|valuation allowance|impairment|restructuring|write-?(?:down|off)s?|charges?|special items?|litigation|settlement|divest\w*|absent the|excluding the|would have (?:been|decreased|increased)|discrete (?:tax )?items?|unusual|deposit|contingent consideration|tax litigation)\b/i;

const accessionOf = (url) => (String(url || "").match(/\/data\/\d+\/(\d{18})\//) || [])[1] || null;

// Passages that could explain a result: from the filing whose figure was
// used (a quoted filing, or for SEC data the filing behind the figure), else
// filings made in the four months after the period ended; only passages with
// one-time words.
export function explanationCandidates(p, filings, { max = 6 } = {}) {
  if (!["missed", "partly"].includes(p.status) || !p.deadline?.date) return [];
  const fromEvidence = new Set((p.evidence || []).map((e) => (e.accession ? e.accession.replace(/-/g, "") : accessionOf(e.url))).filter(Boolean));
  const until = shiftDays(p.deadline.date, 125);
  const want = new Set([...words(p.quote), ...(METRIC_WORDS[p.metric] || [])]);
  const out = [];
  for (const [fid, f] of Object.entries(filings)) {
    const own = fromEvidence.has(String(f.accession).replace(/-/g, ""));
    if (!own && (f.filed <= p.deadline.date || f.filed > until)) continue;
    (f.results || []).forEach((text, i) => {
      if (!ONE_TIME.test(text)) return;
      const shared = words(text).filter((x) => want.has(x)).length;
      if (shared < 1) return;
      out.push({ ref: `${fid}.${i + 1}`, fid, text, score: shared + (own ? 2 : 0), filed: f.filed });
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

// One-time credit only when taking the item out moves the result toward
// guidance. A tax charge that raised the tax rate doesn't explain a rate
// that came in below guidance. Uses the company's own adjusted figure when
// the quote gives one ("would have been 13%"), else the item's direction:
// a charge lowers earnings, margins and cash flow and raises expenses and
// tax rates; a gain does the opposite. Unclear direction: no credit.
const CHARGE_WORDS = /\b(charges?|impairments?|write-?(?:downs?|offs?)|valuation allowance|restructuring|loss(?:es)?|litigation|settlements?|deposits?|special termination|curtailment|expenses?|costs?)\b/i;
const GAIN_WORDS = /\b(gains?|credits?|reversals?|(?<!termination |periodic |employee |retirement )benefits?(?! (?:costs?|plans?|obligations?)))\b/i;
const COST_LIKE = new Set(["expenses", "tax_rate", "capex", "total_debt"]);
const offTarget = (t, a) => (a < t.lo ? t.lo - a : a > t.hi ? a - t.hi : 0);
// Closer to guidance, or reaching or passing it (the item explains the
// whole miss).
const towardGuidance = (t, a, adj) => offTarget(t, adj) < offTarget(t, a) || (a < t.lo && adj >= t.lo) || (a > t.hi && adj <= t.hi);

export function oneTimeHelps(p, quote) {
  if (!p.target || typeof p.actual?.value !== "number") return true; // not a number: no direction to check
  const a = p.actual.value;
  const d0 = offTarget(p.target, a);
  if (!d0) return false;
  const stated = String(quote).match(/would have been\s+((?:approximately |about |roughly )?[$(]?\s?-?\d[\d,.]*\)?\s?(?:%|percent|per cent|thousand|million|billion)?)/i);
  if (stated) {
    const v = parseTarget(stated[1], p.target.unit, "point", quote);
    if (v) return offTarget(p.target, v.lo) < d0;
  }
  const charge = CHARGE_WORDS.test(quote);
  const gain = GAIN_WORDS.test(quote);
  if (charge === gain) return false;
  const removalRaises = charge ? !COST_LIKE.has(p.metric) : COST_LIKE.has(p.metric);
  return (a < p.target.lo && removalRaises) || (a > p.target.hi && !removalRaises);
}

// A one-time item gets credit only when the filing gives its size for the
// promise's metric: an amount, basis points or percentage points near the
// metric's name, or a "would have been" figure. Returns the words that state
// the size, or null.
const METRIC_NAMES = {
  gross_margin: /gross margins?/i, operating_margin: /operating margins?/i,
  eps: /\bEPS\b|earnings (?:\(loss\) )?per share|per share/i, eps_growth: /\bEPS\b|earnings per share|per share/i,
  tax_rate: /tax rate/i, revenue: /\brevenues?\b|net sales/i, revenue_growth: /\brevenues?\b|net sales/i,
  operating_income: /operating (?:income|profit)/i, net_income: /net (?:income|earnings)/i,
  expenses: /\bexpenses?\b|\bcosts?\b/i, capex: /capital expenditures/i, free_cash_flow: /free cash flow/i,
  cost_savings: /savings/i, total_debt: /\bdebt\b/i,
};
const SIZE = {
  percent: /\(?\d+(?:\.\d+)?\)?\s*(?:basis points|bps|percentage points?|points|%|percent)/gi,
  usd_per_share: /\$\s?\(?\d*\.\d+\)?|\d+\s*cents/gi,
  usd: /\$\s?\d[\d,.]*\s*(?:million|billion|thousand)?/gi,
};
export function oneTimeSize(p, quote) {
  const q = String(quote);
  if (!p.target || typeof p.actual?.value !== "number") return null;
  const stated = q.match(/would have been\s+(?:approximately |about |roughly )?\(?\$?\s?\(?-?\d[\d,.]*\)?\s*(?:%|percent|basis points|billion|million|per share)?/i);
  if (stated) return stated[0].trim();
  const name = METRIC_NAMES[p.metric];
  const sizeRe = SIZE[p.target?.unit] || SIZE[PERCENT_METRICS.has(p.metric) ? "percent" : p.metric === "eps" ? "usd_per_share" : "usd"];
  if (!name || !sizeRe) return null;
  const S = sizeRe.source;
  // "GAAP and non-GAAP EPS by approximately $(0.23) and $(0.20)", or
  // "$(0.23) and $(0.20) impact to GAAP and non-GAAP EPS": one figure each.
  const pairAfter = q.match(new RegExp(`GAAP and non-GAAP\\s+(?:${name.source})\\s+(?:by\\s+)?(?:approximately\\s+|about\\s+)?(${S})\\s+and\\s+(${S})`, "i"));
  const pairBefore = q.match(new RegExp(`(${S})\\s+and\\s+(${S})\\s+(?:cents per share\\s+)?impact\\s+(?:to|on)\\s+GAAP and non-GAAP\\s+(?:${name.source})`, "i"));
  const pair = pairAfter || pairBefore;
  if (pair) {
    const own = (p.adjusted ? pair[2] : pair[1]).trim();
    // Other charges sized for the same basis in the same sentence add up:
    // "$(0.45) impact to GAAP EPS … ; $(0.23) and $(0.20) impact to GAAP and
    // non-GAAP EPS" is $(0.68) for GAAP EPS.
    const basis = p.adjusted ? "non-GAAP" : "GAAP";
    const single = [...q.matchAll(new RegExp(`(${S})\\s+(?:cents per share\\s+)?impact\\s+(?:to|on)\\s+${basis}\\s+(?:${name.source})`, "gi"))]
      .map((m) => m[1].trim())
      .filter((t, i, all) => all.indexOf(t) === i);
    const extra = single.filter((t) => !(pairBefore && q.indexOf(t) >= pairBefore.index && q.indexOf(t) < pairBefore.index + pairBefore[0].length));
    return extra.length ? [...extra, own].join(" and ") : own;
  }
  // "charges of $27 million and $11 million": several sized charges for the
  // same figure add up.
  if ((p.target?.unit || "usd") === "usd") {
    const list = q.match(/\b(?:charges?|impairments?|losses?|write-?(?:downs?|offs?))\s+(?:of\s+)?(?:approximately\s+)?(\$\s?\d[\d,.]*\s*(?:million|billion|thousand)?(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)\$\s?\d[\d,.]*\s*(?:million|billion|thousand)?)*)/i);
    if (list && name.test(q)) return list[1].trim();
  }
  const re = new RegExp(name.source, "gi");
  for (const m of q.matchAll(re)) {
    const lo = Math.max(0, m.index - 110);
    const hi = Math.min(q.length, m.index + m[0].length + 110);
    const window = q.slice(lo, hi);
    const sizes = [...window.matchAll(new RegExp(sizeRe.source, "gi"))]
      .map((x) => ({ text: x[0].trim(), at: lo + x.index, before: window.slice(Math.max(0, x.index - 25), x.index) }))
      // A size, not the result itself: percentages need points, or "by" /
      // "impact" in front; and no figure equal to the reported result.
      .filter((x) => !/%|percent/i.test(x.text) || /points|bps/i.test(x.text) || /\b(by|impact of|impact)\s+(?:approximately |about |roughly )?$/i.test(x.before) || /\bimpact\b/i.test(q.slice(x.at, x.at + 40)))
      .filter((x) => {
        const v = parseTarget(x.text.replace(/[()]/g, ""), p.target?.unit || "usd", "point", q);
        return !(v && typeof p.actual?.value === "number" && Math.abs(Math.abs(v.lo) - Math.abs(p.actual.value)) < 1e-9);
      });
    if (!sizes.length) continue;
    // The size nearest the metric's name.
    const near = sizes.sort((a, b) => Math.abs(a.at - m.index) - Math.abs(b.at - m.index))[0];
    return near.text;
  }
  return null;
}

// The size as a number in the promise's units (several amounts add up), and
// the result without the item. null when it can't be read.
export function oneTimeEffect(p, quote, size) {
  if (!size || !p.target || typeof p.actual?.value !== "number") return null;
  const unit = p.target.unit;
  const stated = String(size).match(/^would have been\s+(.*)$/i);
  if (stated) {
    const v = parseTarget(stated[1], unit, "point", quote);
    return v ? { amount: Math.abs(v.lo - p.actual.value), adjusted: v.lo, parts: [] } : null;
  }
  let parts;
  if (unit === "percent") {
    const m = size.match(/(\d+(?:\.\d+)?)\s*(basis points|bps|percentage points?|points|%|percent)/i);
    parts = m ? [/basis|bps/i.test(m[2]) ? Number(m[1]) / 10000 : Number(m[1]) / 100] : [];
  } else if (unit === "usd_per_share") {
    parts = [...size.matchAll(/(\d*\.\d+)|(\d+)\s*cents/g)].map((m) => (m[1] ? Number(m[1]) : Number(m[2]) / 100));
  } else {
    parts = [...size.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)\s*(million|billion|thousand)?/gi)].map((m) => Number(m[1].replace(/,/g, "")) * ({ million: 1e6, billion: 1e9, thousand: 1e3 }[String(m[2]).toLowerCase()] || 1));
  }
  if (!parts.length || parts.some((x) => !Number.isFinite(x))) return null;
  const amount = parts.reduce((a, b) => a + b, 0);
  const dir = removalDirection(p, quote);
  if (!dir) return null;
  return { amount, adjusted: p.actual.value + dir * amount, parts };
}

// +1 when taking the item out raises the figure, −1 when it lowers it, 0
// when unclear: a charge lowers earnings, margins and cash flow and raises
// expenses and tax rates; a gain does the opposite.
function removalDirection(p, quote) {
  const charge = CHARGE_WORDS.test(quote);
  const gain = GAIN_WORDS.test(quote);
  if (charge === gain) return 0;
  const raises = charge ? !COST_LIKE.has(p.metric) : COST_LIKE.has(p.metric);
  return raises ? 1 : -1;
}

// Code fallback: a sentence in the candidate passages that names a one-time
// item and gives its size for this metric (used when the AI's pick has no
// size). Returns { ref, quote } or null.
export function sizedExplanation(p, candidates, filings) {
  for (const c of candidates) {
    for (const sentence of String(c.text).split(/(?<=[.;])\s+(?=[A-Z(])/)) {
      const quote = sentence.trim();
      if (quote.length < 20 || !ONE_TIME.test(quote) || !oneTimeSize(p, quote)) continue;
      const r = applyExplanation(p, { ref: c.ref, quote }, filings, [c]);
      if (r.oneTime) return { ref: c.ref, quote };
    }
  }
  return null;
}

// Quarter labels ("Q1 2026") in an explanation must match the promise's own.
function sameQuarterLabel(p, quote) {
  const own = String(p.quote).match(/\bQ([1-4])\s*'?(20\d\d|\d\d)\b/i);
  if (!own) return true;
  const labels = [...String(quote).matchAll(/\bQ([1-4])\s*'?(20\d\d|\d\d)\b/gi)];
  return !labels.length || labels.some((m) => m[1] === own[1] && m[2].slice(-2) === own[2].slice(-2));
}

// Applies an explanation reply: the quote must appear word for word in a
// candidate passage. reply: { ref, quote } or null.
export function applyExplanation(p, reply, filings, candidates) {
  if (!reply?.ref || !reply?.quote) return p;
  const c = candidates.find((x) => x.ref === String(reply.ref));
  const quote = String(reply.quote).trim().replace(/^["“]+|["”]+$/g, "");
  if (!c || !quoteInPassage(quote, c.text) || !ONE_TIME.test(quote)) return p;
  // A full-year explanation doesn't explain one quarter's result.
  const fullYear = /\b(full[- ]year|fiscal (?:year )?20\d\d|for the year|annual)\b/i.test(quote);
  const quarterly = /\b(quarter|three months)\b/i.test(quote);
  if (p.deadline?.kind === "quarter" && fullYear && !quarterly) return p;
  if (!sameQuarterLabel(p, quote)) return p;
  const f = filings[c.fid];
  const where = { quote, accession: f.accession, label: filingLabel(f), filed: f.filed, url: f.url };
  const size = oneTimeSize(p, quote);
  if (!size) return { ...p, oneTimeNotCredited: { ...where, reason: "The filing doesn't give the item's size for this figure, so it gets no one-time credit." } };
  where.size = size;
  const effect = oneTimeEffect(p, quote, size);
  const fmt = (v) => compactTarget({ lo: v, hi: v, kind: "point", unit: p.target.unit });
  if (effect) {
    where.amount = effect.amount;
    where.adjusted = effect.adjusted;
    where.note = `The filing gives the item's size: “${size}”${effect.parts.length > 1 ? ` (${fmt(effect.amount)} in total)` : ""}. Without it, the result would have been about ${fmt(effect.adjusted)}, against ${compactTarget(p.target)} guided.`;
    if (!towardGuidance(p.target, p.actual.value, effect.adjusted)) return { ...p, oneTimeNotCredited: { ...where, reason: "Taking this item out would move the result further from guidance, so it gets no one-time credit." } };
  } else where.note = `The filing gives the item's size for this figure: “${size}”.`;
  if (!effect && !oneTimeHelps(p, quote)) return { ...p, oneTimeNotCredited: { ...where, reason: "Taking this item out would move the result further from guidance, so it gets no one-time credit." } };
  return { ...p, oneTime: where };
}

// A quantified explanation that names several metrics ("reduced gross margin
// by approximately 800 basis points and EPS by approximately $(0.23)")
// applies to each of them: every other Missed or Partly kept result for the
// same period whose metric it sizes is checked against it too.
export function spreadExplanations(promises, filings) {
  const byAcc = new Map(Object.entries(filings).map(([fid, f]) => [f.accession, fid]));
  const credited = promises.filter((p) => p.oneTime && p.oneTime.source !== "reconciliation");
  let added = 0;
  const out = promises.map((p) => {
    if (p.oneTime || !["missed", "partly"].includes(p.status) || !p.deadline) return p;
    for (const c of credited) {
      if (c.deadline?.ends !== p.deadline.ends || c === p) continue;
      const fid = byAcc.get(c.oneTime.accession);
      if (!fid) continue;
      const r = applyExplanation(p, { ref: "S", quote: c.oneTime.quote }, filings, [{ ref: "S", fid, text: c.oneTime.quote }]);
      if (r.oneTime) { added += 1; return r; }
    }
    return p;
  });
  return { promises: out, added };
}

// ── Reconciliation tables (GAAP to non-GAAP) ────────────────────
// Earnings releases bridge each GAAP figure to its non-GAAP version, item
// by item. Kept per release: the current-period column of each bridge.

const BRIDGE_METRIC = [
  [/per share|\bEPS\b/i, "eps"], [/operating margin/i, "operating_margin"], [/gross margin/i, "gross_margin"],
  [/tax rate/i, "tax_rate"], [/operating income/i, "operating_income"], [/net income/i, "net_income"],
];
const FIRST_VALUE = /(?:^|\s)(\$\s*)?(\(\s*-?\d[\d,]*(?:\.\d+)?\s*\)|-?\d[\d,]*(?:\.\d+)?|—|–)\s*(%)?/;

function rowValue(row) {
  const m = row.match(FIRST_VALUE);
  if (!m) return null;
  const label = row.slice(0, m.index).trim();
  if (!label || /^\d/.test(label)) return null;
  const raw = m[2];
  const value = /^[—–]$/.test(raw) ? 0 : (raw.startsWith("(") ? -1 : 1) * Math.abs(Number(raw.replace(/[(),\s]/g, "")));
  return Number.isFinite(value) ? { label, value } : null;
}

export function reconciliationBlocks(fullText) {
  const out = [];
  let cur = null;
  for (const line of resultSentences(fullText)) {
    const parts = line.split(" | ");
    const head = parts.length > 1 ? parts[0] : "";
    const row = parts[parts.length - 1].trim();
    if (/outlook/i.test(head)) { cur = null; continue; }
    if (/^GAAP\b/i.test(row)) {
      const metric = BRIDGE_METRIC.find(([re]) => re.test(row))?.[1];
      const v = rowValue(row);
      cur = metric && v ? { metric, gaapLabel: v.label, gaap: v.value, items: [] } : null;
      continue;
    }
    if (!cur) continue;
    const v = rowValue(row);
    if (/^Non-GAAP\b/i.test(row)) {
      if (v) out.push({ ...cur, nonGaapLabel: v.label, nonGaap: v.value });
      cur = null;
      continue;
    }
    if (v && row.length <= 240 && cur.items.length < 20) cur.items.push({ ...v, text: row });
    else if (row.length > 240) cur = null;
  }
  return out;
}

// Ordinary, recurring adjustments: not one-time items.
const RECURRING_ITEM = /share-based|stock-based|amortization|acquisition-related|tax effects?|non-controlling|depreciation/i;

// A GAAP result that missed while its non-GAAP version (same metric and
// period) was kept points to an item between the two. The release's own
// reconciliation names it: the largest non-recurring adjusting item, if
// taking it out moves the GAAP result toward guidance. No AI involved.
export function reconciliationExplanation(p, all, filings) {
  if (!["missed", "partly"].includes(p.status) || p.adjusted || !p.target || typeof p.actual?.value !== "number" || !p.deadline?.date) return null;
  const twin = all.find((q) => q !== p && q.adjusted && q.metric === p.metric && q.deadline?.ends === p.deadline.ends && q.status === "kept");
  if (!twin) return null;
  const unit = p.target.unit;
  const until = shiftDays(p.deadline.date, 125);
  const a = p.actual.value;
  for (const f of Object.values(filings)) {
    if (f.filed <= p.deadline.date || f.filed > until || !f.reconciliation?.length) continue;
    for (const b of f.reconciliation) {
      if (b.metric !== p.metric) continue;
      // The table's GAAP figure must be this result (percent tables in
      // points, amounts in millions or thousands).
      const scales = unit === "percent" ? [0.01] : unit === "usd" ? [1e6, 1e3, 1] : [1];
      const scale = scales.find((k) => Math.abs(b.gaap * k - a) <= (unit === "usd_per_share" ? 0.006 : unit === "percent" ? 0.0006 : Math.abs(a) * 0.005 + 1));
      if (scale == null) continue;
      const top = b.items.filter((i) => i.value && !RECURRING_ITEM.test(i.label)).sort((x, y) => Math.abs(y.value) - Math.abs(x.value))[0];
      if (!top) return null;
      const amount = top.value * scale;
      const adjusted = a + amount;
      const d0 = offTarget(p.target, a);
      if (!(offTarget(p.target, adjusted) < d0) || Math.abs(amount) < 0.25 * d0) return null;
      const fmt = (v) => compactTarget({ lo: v, hi: v, kind: "point", unit });
      return {
        source: "reconciliation", quote: top.text, item: top.label, amount, adjusted,
        note: `The company's GAAP to non-GAAP reconciliation lists "${top.label}" of ${fmt(amount)}. Without it, the result would have been ${fmt(adjusted)}, closer to the ${compactTarget(p.target)} guided.`,
        accession: f.accession, label: filingLabel(f), filed: f.filed, url: f.url,
      };
    }
  }
  return null;
}

export const EXPLAIN_SYSTEM = `A company's result differed from its guidance. Using only the passages given, say whether the company itself explains the difference with a one-time or unusual item (for example a valuation allowance charge, an impairment, a restructuring or litigation charge, a divestiture, or a discrete tax item), as in "absent the charge, our tax rate would have been 13%".
The item must affect the same figure for the same period as the promise (a full-year item doesn't explain one quarter).
For each promise return {"id", "ref", "quote"}: "ref" is the passage id and "quote" the exact words copied character for character from that passage that state the one-time item and its effect on this figure. Use null for both when no passage explains this result with a one-time item; ordinary business reasons (weaker demand, pricing, currency) don't count.
Reply with JSON only: {"results":[...]}.`;

export function explainInput(batch) {
  return batch.map(({ p, cands }) => [
    `Promise ${p.key}: "${p.quote}"${p.target ? ` Target: ${compactTarget(p.target)}.` : ""}${p.actual ? ` Actual: ${compactTarget({ lo: p.actual.value, hi: p.actual.value, kind: "point", unit: p.actual.unit })}.` : ""} Status: ${STATUS[p.status]}.`,
    ...cands.map((c) => `  ${c.ref} (filed ${c.filed}): ${c.text}`),
  ].join("\n")).join("\n\n");
}

// Why promises couldn't be checked, in one line for the collapsed group.
export function cantVerifyNote(promises) {
  const cv = promises.filter((p) => p.status === "cant-verify");
  if (!cv.length) return null;
  const adjusted = cv.filter((p) => p.adjusted).length;
  const mentioned = cv.filter((p) => !p.adjusted && p.evidence?.length).length;
  const silent = cv.length - adjusted - mentioned;
  const parts = [];
  if (adjusted) parts.push(`${adjusted} ${adjusted === 1 ? "is the company's own adjusted figure" : "are the company's own adjusted figures"}, which later reports describe in a different way or not at all.`);
  if (mentioned) parts.push(`${mentioned} ${mentioned === 1 ? "is" : "are"} mentioned later without a clear result.`);
  if (silent) parts.push(`For ${silent}, we couldn't find a clear result in later reports.`);
  return `${cv.length} promise${cv.length === 1 ? "" : "s"} couldn't be checked. ${parts.join(" ")}`;
}

// ── Summary ─────────────────────────────────────────────────────

const fmtGap = (g, unit) => (unit === "percent"
  ? `${Math.abs(g * 100).toFixed(1)} percentage points`
  : unit === "per_share" ? `$${Math.abs(g).toFixed(2)} per share`
    : `${Math.abs(g * 100).toFixed(1)}%`);

// Counts by status, and for numeric guidance the average gap per metric.
export function trackRecord(promises) {
  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0]));
  for (const p of promises) counts[p.status] = (counts[p.status] || 0) + 1;
  const byMetric = {};
  for (const p of promises) {
    if (typeof p.gap !== "number" || !Number.isFinite(p.gap) || NON_NUMERIC.has(p.metric)) continue;
    const k = p.metric;
    const unit = p.target.unit === "percent" ? "percent" : p.target.unit === "usd_per_share" ? "per_share" : "relative";
    (byMetric[`${k}|${unit}`] ||= { metric: k, label: metricLabel(p), unit, gaps: [] }).gaps.push(p.gap);
  }
  const units = {};
  for (const m of Object.values(byMetric)) units[m.metric] = (units[m.metric] || 0) + 1;
  const UNIT_WORD = { percent: " (percentage targets)", per_share: " (per share)", relative: " (amounts)" };
  for (const m of Object.values(byMetric)) if (units[m.metric] > 1) m.label += UNIT_WORD[m.unit];
  const gaps = Object.values(byMetric).map((m) => {
    const avg = m.gaps.reduce((a, b) => a + b, 0) / m.gaps.length;
    const above = m.gaps.filter((g) => g > 0).length;
    const n = m.gaps.length;
    // A gap that rounds to zero at the precision shown reads "matched".
    const level = m.unit === "per_share" ? Math.abs(avg) < 0.005 : Math.abs(avg) < 0.0005;
    const amount = level ? "" : `${fmtGap(avg, m.unit)} `;
    return {
      metric: m.metric, label: m.label, n, avgGap: avg, unit: m.unit, above, below: m.gaps.filter((g) => g < 0).length,
      text: `${m.label} ${level ? "matched" : `came in ${amount}${avg > 0 ? "above" : "below"}`} guidance on average across ${n} forecast${n === 1 ? "" : "s"} (${above} above, ${n - above} at or below).`,
    };
  }).sort((a, b) => b.n - a.n);
  const oneTime = {
    missed: promises.filter((p) => p.status === "missed" && p.oneTime).length,
    partly: promises.filter((p) => p.status === "partly" && p.oneTime).length,
  };
  return { total: promises.length, counts, oneTime, gaps, revisions: revisionStats(promises) };
}

// How often and how much the company revised guidance before the period
// ended, over every guided figure with a chain.
export function revisionStats(promises) {
  // Every numeric forecast whose result came in, said once or several times:
  // "before the results came in" can't be said of one that has none. A pay
  // plan's goal isn't the company's forecast.
  const chains = promises.filter((p) => !["cant-verify", "too-early"].includes(p.status)
    && (p.chain?.length || (p.target && p.source !== "proxy" && ["kept", "partly", "missed"].includes(p.status))));
  if (!chains.length) return null;
  const kinds = { raised: 0, lowered: 0, narrowed: 0, widened: 0, changed: 0 };
  let revised = 0;
  const moves = { relative: [], percent: [], per_share: [] };
  for (const p of chains) {
    const steps = p.chain || [];
    if (steps.length > 1) revised += 1;
    for (const s of steps.slice(1)) kinds[s.change] = (kinds[s.change] || 0) + 1;
    if (steps.length > 1) {
      const a = steps[0].target;
      const b = steps[steps.length - 1].target;
      if (a.unit !== b.unit) continue;
      const unit = a.unit === "percent" ? "percent" : a.unit === "usd_per_share" ? "per_share" : "relative";
      const m0 = mid(a);
      const move = unit === "relative" ? (m0 ? (mid(b) - m0) / Math.abs(m0) : null) : mid(b) - m0;
      if (move != null && Number.isFinite(move)) moves[unit].push(move);
    }
  }
  const total = Object.values(kinds).reduce((x, y) => x + y, 0);
  const avgAbs = (xs) => xs.reduce((a, b) => a + Math.abs(b), 0) / xs.length;
  const parts = Object.entries(kinds).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
  const fc = `forecast${chains.length === 1 ? "" : "s"}`;
  let text = revised
    ? `They changed ${revised} of their ${chains.length} ${fc} before the results came in. There ${total === 1 ? "was 1 change" : `were ${total} changes`}: ${parts.join(", ")}.`
    : chains.length === 1 ? "They didn't change their one forecast before the results came in." : `They didn't change any of their ${chains.length} ${fc} before the results came in.`;
  const moved = [];
  if (moves.relative.length) moved.push(`${(avgAbs(moves.relative) * 100).toFixed(1)}% for amounts`);
  if (moves.percent.length) moved.push(`${(avgAbs(moves.percent) * 100).toFixed(1)} percentage points for percentages`);
  if (moves.per_share.length) moved.push(`$${avgAbs(moves.per_share).toFixed(2)} for per-share figures`);
  if (moved.length) text += ` From the first forecast to the last, the middle of the range moved ${moved.join(", ")} on average.`;
  return {
    figures: chains.length, revised, total, kinds,
    avgMove: { relative: moves.relative.length ? avgAbs(moves.relative) : null, percent: moves.percent.length ? avgAbs(moves.percent) : null, perShare: moves.per_share.length ? avgAbs(moves.per_share) : null },
    text,
  };
}

export function summaryLine(record, filingsRead, years = TRACKER_YEARS) {
  const span = years === TRACKER_YEARS ? "five" : years === EXTENDED_YEARS ? "ten" : String(years);
  if (!record.total) {
    return `No specific forward-looking statements by management were found in ${filingsRead} filing${filingsRead === 1 ? "" : "s"} from the last ${span} years.`;
  }
  const ot = record.oneTime || {};
  const parts = STATUS_ORDER.filter((s) => record.counts[s]).map((s) => {
    const n = ot[s] || 0;
    return `${record.counts[s]} ${STATUS[s].toLowerCase()}${n ? ` (${n} due to a one-time item)` : ""}`;
  });
  return `${record.total} promise${record.total === 1 ? "" : "s"} found in ${filingsRead} filings from the last ${span} years: ${parts.join(", ")}.`;
}

// Gaps the DCF shows next to its default assumptions: revenue (growth),
// margins and capital spending. { revenue, margin, capex } each { text, avgGap, n, unit } or absent.
export function dcfGuidanceNotes(record) {
  const g = Object.fromEntries((record?.gaps || []).map((x) => [x.metric, x]));
  const pickOf = (...keys) => keys.map((k) => g[k]).filter(Boolean).sort((a, b) => b.n - a.n)[0] || null;
  const out = {};
  const rev = pickOf("revenue", "revenue_growth");
  if (rev) out.revenue = rev;
  const margin = pickOf("operating_margin", "gross_margin");
  if (margin) out.margin = margin;
  const capex = pickOf("capex");
  if (capex) out.capex = capex;
  return out;
}

// ── Prompts ─────────────────────────────────────────────────────

export const FILTER_SYSTEM = `You screen sentences from a US company's SEC filings (10-K and 10-Q management discussion, earnings press releases, investor day presentations and shareholder letters).
Keep a sentence only if it states something specific that management says the company will do or achieve in the future, that could later be checked (rows of an outlook or guidance table count, including its column header row):
- numeric guidance or targets (revenue, growth, margins, EPS, expenses, capital spending, buybacks, dividends, debt reduction, cost savings, tax rate),
- multi-year or long-term targets ("high-teens net revenue growth through 2027", "operating margin of at least 50% by 2026"),
- growth goals: entering new markets or countries, opening stores, branches or restaurants, reaching a number of customers, users, members or accounts, segment targets,
- operational targets (production or delivery volumes, capacity, launch or completion dates),
- cost or efficiency programs with a size or date, and deals expected to close by a date,
- concrete strategic commitments with a clear action (for example, completing an acquisition, exiting a business, opening a factory).
Drop: legal boilerplate, risk-factor language, accounting policy text, descriptions of past results, market commentary, liquidity statements ("cash will be sufficient"), and vague statements ("we may", "we could", "we believe", "we continue to monitor", "we will continue to invest").
Reply with JSON only: {"keep":[ids]}.`;

export function filterInput(items) {
  return items.map((x) => `[${x.id}] ${x.text}`).join("\n");
}

export const EXTRACT_SYSTEM = `You extract promises made by a company's management from short passages of its SEC filings.
A promise is a specific forward-looking statement that could later be checked: numeric guidance (revenue, growth, margins, EPS, expenses, capital spending, buybacks, dividends, debt reduction, cost savings), a multi-year or long-term target ("high-teens net revenue growth through 2027"), a growth goal (new markets or countries, store, branch or restaurant openings, customer, user, member or account counts, segment targets), an operational target (production volumes, launch or completion dates), a cost or efficiency program, a deal expected to close, or a concrete strategic commitment.
Skip legal boilerplate, risk language, past results and vague statements ("we may", "we could", "we believe", "we will continue to").

For each promise return:
- "passage": the passage id it comes from, e.g. "F2.7".
- "quote": the exact words of the promise, copied character for character from that one passage (no ellipses, no edits, no added words). Keep it short but complete (one sentence, or one whole table row including the column labels in front of it).
  Outlook table rows look like "Business Outlook: Q3 2025 GAAP Non-GAAP | Gross margin 34.1% 36.0%": the labels before "|" name the columns. When a passage gives both a GAAP and a non-GAAP figure, return two promises, one per figure, each with its own target_text and basis.
- "metric": one of revenue, revenue_growth, gross_margin, operating_margin, operating_income, net_income, eps, eps_growth, tax_rate, capex, buybacks, total_debt, debt_reduction, dividends, expenses, cost_savings, production, store_count (store, branch or restaurant openings or counts), customers (customer, user, member, subscriber or account counts), expansion (entering new markets or countries), segment (a target for one segment or business, not the whole company), deal (an acquisition, sale or merger expected to close), launch, strategy, other.
- "measurable": true only if the quote states a number for the target, or a standard growth phrase such as "high-teens" or "mid-single-digit".
- "target_text": for measurable promises, the exact words in the quote that state the target number or range with its unit, e.g. "$94 billion to $98 billion", "between 46% and 47%", "34.1%" or "high-teens"; otherwise null. Never write a number that is not in the quote.
- "comparison": "range", "point", "at_least" or "at_most" (null if not measurable).
- "unit": "usd", "usd_per_share", "percent" or "count" (null if not measurable). Growth rates and margins are "percent".
- "basis": "adjusted" if the measure is non-GAAP, adjusted, organic, comparable, constant currency, or defined differently from the reported figure (for example capital expenditures "including principal payments on finance leases"); otherwise "reported".
- "subject": the product or goal this promise is about when the sentence promises several, copied from the quote; otherwise null.
- "period": {"kind": "quarter" | "year" | "multi_year" | "date" | "none", "ends": "YYYY-MM"} — the year and calendar month in which the period the promise is about ends, always with the year, e.g. "2025-09" for a third quarter ending in September 2025. Targets over several years ("through 2027", "2025-2027", "by 2026" set years ahead) are "multi_year", ending at the last year's end. Use the company's fiscal year end month for fiscal years and quarters (given below); "later this year" ends at the fiscal year end. "ends" is null when there is no time frame.

When one sentence promises several products, launches or goals ("X and Y are expected to be available in December and next year, respectively"), return one promise per item, each with "subject" naming the item and its own period. Otherwise "subject" is null.
List every promise in the passages: do not skip any, and list each row of an outlook table that states a figure (revenue, margins, EPS, tax rate, capital spending and so on) as its own promise, or two when it has a GAAP and a non-GAAP figure.
Reply with JSON only: {"promises":[...]}. Return {"promises":[]} if there are none.`;

export function extractInput(company, group) {
  const fye = company.fiscal_year_end ? `Fiscal year ends in month ${String(company.fiscal_year_end).slice(0, 2)} (MMDD ${company.fiscal_year_end}).` : "";
  // `kept`: the passages that passed the filter, with their original numbers.
  const blocks = group.map(({ fid, f, kept }) => [
    `[${fid}] ${f.form === "8-K" ? "Earnings release (8-K)" : f.form} filed ${f.filed}${f.reportDate ? `, period of report ${f.reportDate}` : ""}`,
    ...(kept || f.forward.map((text, i) => ({ n: i + 1, text }))).map((x) => `  ${fid}.${x.n}: ${x.text}`),
  ].join("\n"));
  return `Company: ${company.name} (${company.ticker}). ${fye}\n\n${blocks.join("\n\n")}`;
}

export const MATCH_SYSTEM = `You check whether a company's management did what it said it would, using only short passages from the company's later SEC filings.
For each promise you get candidate passages labeled like "F5.12". For each promise return:
- "id": the promise id.
- "evidence": up to 2 items {"ref": passage id, "quote": exact words copied character for character from that passage} that show what happened. Use [] if none of the passages say what happened to this promise.
- "actual_text": for promises with a numeric target, the exact words inside one of your evidence quotes that state the actual reported figure for the same measure, on the same basis (GAAP or non-GAAP, as in the target) and for the same period (e.g. "$97.3 billion"); otherwise null. If the passages only give a figure on a different basis or for a different period, use null. A figure "excluding" an item (excluding a tax deposit, a payment, a charge) is on a different basis unless the target excludes the same item or the company changed its guidance before the period ended to exclude it (then include that guidance passage as evidence); otherwise use the reported figure.
- "verdict": "kept", "partly" (only part of it happened), "missed" or "none". "missed" only when the passages show it did not happen (a lower figure, a delay past the deadline, a cancellation). Never infer from silence; use "none" instead.
Reply with JSON only: {"results":[...]}.`;

// ── Launches, timing and production: facts from the AI, status in code ──
// For promises about an event (a launch, a start of production, a date),
// the AI only reports facts, each backed by exact words from a filing:
// whether it happened, when, and at what scale. The status follows rules:
//   kept    happened by the deadline at the promised scale
//   partly  happened by the deadline at pilot or partial scale, or at full
//           scale up to one quarter late
//   missed  anything later, or a filing says it hasn't happened
// No quote either way: can't verify.

// Growth statements ("deliveries to grow", "return to growth") are not events.
const GROWTH_WORDS = /\b(grow(?:th)?|increase|decline|double|more than|higher|lower|record)\b/i;
export const isEventPromise = (p) => p.metric === "launch" || ((p.metric === "expansion" || p.metric === "deal") && !p.target)
  || (p.metric === "production" && !p.target && !GROWTH_WORDS.test(p.quote));

// ── One promise per product or event ───────────────────────────
// "Semi factory on track to begin production by end of 2025" is often said
// in several filings. Statements about the same product or event, with a
// deadline in the same year, are one promise: the earliest quote is the
// original and later ones are repeats, scored once. The subject is the set
// of names in the quote ("Semi", "Shanghai", "18A", "Panther Lake");
// statements join when one's names are a subset of the other's.

const NAME_STOP = new Set(["we", "our", "the", "this", "these", "that", "in", "with", "first", "later", "after", "and", "for", "of", "on", "by", "as", "at", "an", "a",
  "preparation", "preparations", "construction", "robotics", "energy", "announced", "expect", "expects", "plan", "plans", "also", "both", "while", "which", "will",
  "gigafactory", "megafactory", "factory", "inc", "corp", "company", "gaap", "sku", "skus", "soc", "us", "united", "states", "north", "america", "fiscal", "year", "quarter", "half",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "q1", "q2", "q3", "q4", "h1", "h2"]);

export function subjectOf(quote, companyWords = []) {
  const skip = new Set([...NAME_STOP, ...companyWords.map((w) => w.toLowerCase())]);
  const out = new Set();
  for (const raw of String(quote).replace(/[’']s\b/g, "").split(/[^A-Za-z0-9-]+/)) {
    if (!raw || skip.has(raw.toLowerCase())) continue;
    const named = /^[A-Z][a-z]*[A-Z0-9]|^[A-Z][a-z]+$|^[A-Z0-9]{2,}$|^\d+[A-Za-z]+\d*$/.test(raw);
    // Measures ("2nm", "100GWh") describe, they don't name.
    if (!named || /^\d+$/.test(raw) || /^20\d\d$/.test(raw) || /^\d+(?:\.\d+)?(?:nm|mm|gb|tb|gwh|mwh|kwh|mw|kw|gw|k|m|b|x)$/i.test(raw)) continue;
    out.add(raw.toLowerCase());
  }
  return out;
}

const subset = (a, b) => a.size > 0 && [...a].every((x) => b.has(x));

// "X and Y, which are expected to be available in December 2017 and
// calendar year 2018, respectively": one promise per item, each with its own
// deadline. Items are the names in the quote, in order; it only splits when
// there are as many names as dates.
const MONTH_SET = new Set(Object.keys(MONTH_NO));
const RESPECTIVE_DATE = /\b(?:(January|February|March|April|May|June|July|August|September|October|November|December)\s+|(?:calendar|fiscal)\s+(?:year\s+)?)?(20\d\d)\b/gi;
export function splitRespectively(p, companyWords = []) {
  if (p.item || !isEventPromise(p) || !/\brespectively\b/i.test(p.quote)) return [p];
  const [list, tail] = [p.quote.slice(0, p.quote.search(/\b(?:which|that)?\s*(?:are|will be|is)\s+(?:expected|planned|scheduled)\b/i)), p.quote];
  if (!list) return [p];
  // The date list after "available in", "in" …: the part before "respectively".
  const datePart = tail.slice(tail.search(/\b(?:expected|planned|scheduled)\b/i), tail.search(/\brespectively\b/i));
  const dates = [...datePart.matchAll(RESPECTIVE_DATE)].map((m) => ({ text: m[0], ends: `${m[2]}-${m[1] ? String(MONTH_NO[m[1].toLowerCase()]).padStart(2, "0") : "12"}` }));
  const names = [...subjectOf(list, companyWords)].filter((w) => !MONTH_SET.has(w));
  if (names.length < 2 || names.length !== dates.length) return [p];
  const original = [...list.matchAll(/[A-Za-z0-9-]+/g)].map((m) => m[0]);
  return names.map((n, i) => {
    const name = original.find((w) => w.toLowerCase() === n) || n;
    const ends = dates[i].ends;
    return { ...p, id: `${p.id}:${n}`, item: name, deadline: { kind: "date", ends, date: deadlineDate({ ends }) } };
  });
}

export function groupEvents(promises, { companyWords = [] } = {}) {
  const events = promises.filter((p) => isEventPromise(p) && p.deadline?.ends);
  const rest = promises.filter((p) => !events.includes(p));
  const subj = new Map(events.map((p) => [p, subjectOf(p.item || p.quote, companyWords)]));
  // Union-find over statements whose names nest, in the same deadline year.
  const parent = new Map(events.map((p) => [p, p]));
  const find = (p) => (parent.get(p) === p ? p : find(parent.get(p)));
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      const a = events[i];
      const b = events[j];
      if (a.deadline.ends.slice(0, 4) !== b.deadline.ends.slice(0, 4)) continue;
      const sa = subj.get(a);
      const sb = subj.get(b);
      if (subset(sa, sb) || subset(sb, sa)) parent.set(find(a), find(b));
    }
  }
  const groups = new Map();
  for (const p of events) {
    const r = find(p);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(p);
  }
  const merged = [];
  for (const g of groups.values()) {
    g.sort((a, b) => (a.dateMade < b.dateMade ? -1 : a.dateMade > b.dateMade ? 1 : 0));
    if (g.length === 1) { merged.push({ ...g[0], subject: [...subj.get(g[0])] }); continue; }
    const [first, ...later] = g;
    const last = later[later.length - 1];
    merged.push({
      ...first,
      // The latest statement's deadline is the one judged, like final guidance.
      deadline: last.deadline,
      // Restatements already folded in by buildChains stay; the other
      // statements in the group join them.
      repeats: [...(first.repeats || []), ...later.flatMap((q) => [{ date: q.dateMade, quote: q.quote, url: q.filing?.url, label: q.filing?.label, accession: q.filing?.accession }, ...(q.repeats || [])])]
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
      grouped: later.length,
      subject: [...new Set(g.flatMap((q) => [...subj.get(q)]))],
    });
  }
  return [...rest, ...merged];
}

// Multi-year programs (a capital return, buyback, savings or investment
// program running a year or more) described in different words: "plans to
// spend a cumulative total of $300 billion by the end of March 2019" and
// "expects to execute its capital return program by the end of March 2019"
// are one goal. Two statements are the same program when both are about a
// program, share the deadline month, and either name it the same way
// ("capital return program") or give the same dollar target. One promise
// stays (the earliest with a target), the rest become its repeats.
const PROGRAM = /\b(programs?|programmes?|authori[sz]ations?)\b/i;
const PROGRAM_NAME = /\b((?:[a-z][a-z-]*\s+){1,3})(?:programs?|programmes?|authori[sz]ations?)\b/gi;
const NAME_SKIP = new Set(["the", "its", "our", "this", "that", "a", "an", "of", "expanded", "new", "previous", "current", "existing", "increased", "updated", "total", "size", "under", "to", "and", "in", "for"]);
export function programName(quote) {
  const names = [];
  for (const m of String(quote).matchAll(PROGRAM_NAME)) {
    const w = m[1].toLowerCase().trim().split(/\s+/).filter((x) => !NAME_SKIP.has(x));
    if (w.length) names.push(w.join(" "));
  }
  return names;
}
const DAY_MS = 86400000;
export function isProgramPromise(p) {
  if (!PROGRAM.test(p.quote) || !p.deadline?.date || !p.dateMade) return false;
  return p.deadline.kind === "multi_year" || (Date.parse(p.deadline.date) - Date.parse(p.dateMade)) / DAY_MS >= 365;
}
export function mergePrograms(promises) {
  const progs = promises.filter((p) => !p.item && isProgramPromise(p));
  const parent = new Map(progs.map((p) => [p, p]));
  const find = (p) => (parent.get(p) === p ? p : find(parent.get(p)));
  const names = new Map(progs.map((p) => [p, programName(p.quote)]));
  for (let i = 0; i < progs.length; i++) for (let j = i + 1; j < progs.length; j++) {
    const a = progs[i];
    const b = progs[j];
    if (a.deadline.ends !== b.deadline.ends) continue;
    const sameName = names.get(a).some((n) => names.get(b).includes(n));
    const sameTarget = a.target && b.target && a.target.unit === "usd" && b.target.unit === "usd" && a.target.lo === b.target.lo;
    if (sameName || sameTarget) parent.set(find(a), find(b));
  }
  const groups = new Map();
  for (const p of progs) { const r = find(p); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(p); }
  const out = promises.filter((p) => !progs.includes(p));
  for (const g of groups.values()) {
    g.sort((a, b) => (!!b.target - !!a.target) || (a.dateMade < b.dateMade ? -1 : a.dateMade > b.dateMade ? 1 : 0));
    const [base, ...others] = g;
    out.push({
      ...base,
      program: true,
      ...(others.length ? {
        repeats: [...(base.repeats || []), ...others.flatMap((q) => [{ date: q.dateMade, quote: q.quote, url: q.filing?.url, label: q.filing?.label, accession: q.filing?.accession }, ...(q.repeats || [])])]
          .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
        sameProgram: others.length,
      } : {}),
    });
  }
  return out;
}

// Later filings that say an event is late: delayed, postponed, cancelled,
// not yet done, or now expected in a later year than promised ("Semi and
// Cybercab, both slated for volume production in 2026" for a Semi promised
// by the end of 2025). Read in code from the passages already loaded; used
// by the point-in-time scores (lib/valuation/dataset.js) to count an overdue
// event as missed only when a filing public by then shows it. The passage
// must name the event (its item, or the names in its quote other than a
// capitalized first word).
const UPDATE_CANCELLED = /\b(cancel\w*|discontinu\w*|terminated|abandon\w*|no longer (?:plan|expect|pursu|intend)\w*)\b/i;
const UPDATE_DELAYED = /\b(delay\w*|postpon\w*|push(?:ed|ing)? (?:out|back)|reschedul\w*|slipp\w*|behind schedule)\b/i;
const UPDATE_NOT_DONE = /\b(not yet (?:begun|started|launched|completed?|opened|closed|available|in production)|has not (?:yet )?(?:begun|started|launched|been completed|closed|opened)|have not (?:yet )?(?:begun|started|launched|closed))\b/i;
const UPDATE_LATER = /\b(expect\w*|plan\w*|slated|scheduled|on schedule|on track|anticipat\w*|target\w*|now|starting|begin\w*|will)\b/i;
export function eventNames(p, companyWords = []) {
  if (p.item) return [norm(p.item)];
  const first = String(p.quote).trim().split(/\s+/)[0]?.replace(/[^A-Za-z0-9-]/g, "") || "";
  const plainFirst = /^[A-Z][a-z]+$/.test(first) ? first.toLowerCase() : null;
  return [...subjectOf(p.quote, companyWords)].filter((w) => !MONTH_SET.has(w) && w !== plainFirst && w.length >= 3);
}
export function eventUpdates(p, filings, { companyWords = [], max = 5 } = {}) {
  if (!isEventPromise(p) || !p.deadline?.date) return [];
  const names = eventNames(p, companyWords);
  if (!names.length) return [];
  const dueYear = Number(p.deadline.date.slice(0, 4));
  const out = [];
  for (const f of Object.values(filings)) {
    if (!f.filed || f.filed <= p.dateMade) continue;
    for (const text of [...(f.forward || []), ...(f.results || [])]) {
      const t = norm(text);
      if (!names.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t))) continue;
      if (norm(p.quote) === t) continue;
      let kind = null;
      if (UPDATE_CANCELLED.test(text)) kind = "cancelled";
      else if (UPDATE_DELAYED.test(text)) kind = "delayed";
      else if (UPDATE_NOT_DONE.test(text)) kind = "not done yet";
      else if (UPDATE_LATER.test(text) && [...text.matchAll(/\b(20\d\d)\b/g)].some((m) => Number(m[1]) > dueYear)) kind = "now expected later";
      if (kind) out.push({ filed: f.filed, kind, quote: text.length > 400 ? `${text.slice(0, 397)}…` : text, url: f.url, label: filingLabel(f) });
    }
  }
  out.sort((a, b) => (a.filed < b.filed ? -1 : a.filed > b.filed ? 1 : 0));
  return out.slice(0, max);
}

// After matching: a multi-year program is Kept only when a filing says it
// was completed (or gives a total at or above the target). Progress partway
// ("returned $275 billion through March 2018", a half-year of buybacks) is
// not a result; Missed or Partly kept need a filing from after the deadline.
const COMPLETED = /\b(complet(?:ed|ing|ion)|achieved|reached|fulfilled|concluded|finished|exceeded|surpassed)\b/i;
export function programOutcome(p) {
  if (!p.program || !["kept", "partly", "missed"].includes(p.status)) return null;
  const ev = (p.evidence || []).filter((e) => e.quote);
  if (p.status === "kept") {
    const done = ev.some((e) => COMPLETED.test(e.quote)) || (p.target && p.actual?.value != null && p.actual.value >= p.target.lo);
    if (done) return null;
  } else if (ev.some((e) => e.filed && p.deadline?.date && e.filed > p.deadline.date)) return null;
  return { ...p, status: "cant-verify", note: "A multi-year program: the filings show progress but don't say it was completed." };
}

// After matching: launch statements in the same deadline year that rest on
// the same evidence quote are the same promise even when one doesn't name
// the product ("First truck builds…" and "Semi factory…"). One promise, the
// earliest quote first; the more conservative facts and status stand.
const STATUS_RANK = { missed: 0, partly: 1, kept: 2 };
export function mergeByEvidence(promises) {
  const ev = promises.filter((p) => isEventPromise(p) && STATUS_RANK[p.status] != null && p.evidence?.length);
  const parent = new Map(ev.map((p) => [p, p]));
  const find = (p) => (parent.get(p) === p ? p : find(parent.get(p)));
  for (let i = 0; i < ev.length; i++) for (let j = i + 1; j < ev.length; j++) {
    const a = ev[i];
    const b = ev[j];
    if (a.deadline?.ends?.slice(0, 4) !== b.deadline?.ends?.slice(0, 4)) continue;
    const qa = new Set(a.evidence.map((e) => norm(e.quote)));
    if (b.evidence.some((e) => qa.has(norm(e.quote)))) parent.set(find(a), find(b));
  }
  const groups = new Map();
  for (const p of ev) { const r = find(p); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(p); }
  const drop = new Set();
  const replace = new Map();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => (a.dateMade < b.dateMade ? -1 : a.dateMade > b.dateMade ? 1 : 0));
    const judged = [...g].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status])[0];
    const [first, ...later] = g;
    const repeats = [...(first.repeats || []), ...later.flatMap((q) => [{ date: q.dateMade, quote: q.quote, url: q.filing?.url, label: q.filing?.label, accession: q.filing?.accession }, ...(q.repeats || [])])]
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    replace.set(first, { ...first, status: judged.status, facts: judged.facts, evidence: judged.evidence, deadline: judged.deadline, repeats, grouped: g.reduce((a, q) => a + (q.grouped || 0), 0) + later.length });
    for (const q of later) drop.add(q);
  }
  return promises.filter((p) => !drop.has(p)).map((p) => replace.get(p) || p);
}

// A date phrase inside a quote ("At the start of 2026", "in the third
// quarter of 2025", "On October 26, 2022", "In June 2025", "in Q4 2025").
const MONTH_RE = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const DATE_PHRASE = new RegExp(`\\b(?:(?:at the (?:start|beginning|end) of|in (?:early|late|mid-?)|in|during|on|by)\\s+(?:the\\s+(?:first|second|third|fourth)\\s+quarter\\s+of\\s+|${MONTH_RE}\\s+(?:\\d{1,2},\\s+)?)?20\\d\\d|Q[1-4]\\s+20\\d\\d)\\b`, "i");
export const datePhrase = (quote) => String(quote || "").match(DATE_PHRASE)?.[0] || null;

export const EVENT_SYSTEM = `You report facts about whether a company did what it said, using only short passages from its later SEC filings. You do not judge whether the promise was kept.
For each promise you get candidate passages labeled like "F5.12". For each promise return:
- "id": the promise id.
- "evidence": up to 2 items {"ref": passage id, "quote": exact words copied character for character from that passage} about what happened to this specific promise (the same product, site or project). Use [] if none of the passages say.
- "happened": "yes" if any passage says the promised thing happened, at any scale and at any time, even after the deadline (launched, started production, opened, completed, began shipping); then quote that passage. "no" only if no passage says it happened and a quote says it has not happened yet, was delayed, pushed out or cancelled; "unclear" otherwise. Never infer from silence.
- "date_text": the exact words inside one of your evidence quotes that say when it FIRST happened, at any scale, e.g. "In June 2025", "in the fourth quarter of 2025", "At the start of 2026", "in December"; null if no quote says when. Prefer evidence for the earliest occurrence.
- "scale": the scale when it first happened, judged against the promise's own words (a promise of "unsupervised" or "driverless" service is not met by rides with safety riders or monitors; "volume production" is not met by pilot builds): "full" if at the scale promised; "pilot" if only pilot, trial, test, initial or limited builds, or a limited launch (for example with safety monitors or invite-only); "partial" if only part of what was promised happened (for example one of two products, markets or sites); "unclear" if the quotes don't say.
- "scale_text": the exact words inside one of your evidence quotes that show that scale (e.g. "pilot production", "began volume production"); null if none.
- "full_date_text": if it first happened at pilot or partial scale and a quote says when it later reached the promised scale, the exact words saying when; otherwise null.
Reply with JSON only: {"results":[...]}.`;

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const QWORD = { first: 1, second: 2, third: 3, fourth: 4 };
const lastDay = (y, m) => isoDay(new Date(Date.UTC(y, m, 0)));

// The last day of the period a date phrase names. The year comes from the
// phrase, else from the period the reporting filing covers.
export function eventDate(text, periodEnd) {
  const t = String(text || "").toLowerCase();
  const fy = Number(String(periodEnd || "").slice(0, 4)) || null;
  const ym = t.match(/\b(20\d\d)\b/);
  const year = ym ? Number(ym[1]) : fy;
  if (!year) return null;
  let q = t.match(/\bq([1-4])\b/) || t.match(/\b(first|second|third|fourth) quarter\b/);
  if (q) { const n = Number(q[1]) || QWORD[q[1]]; return lastDay(year, n * 3); }
  const mi = MONTH_NAMES.findIndex((m) => new RegExp(`\\b${m}\\b`).test(t));
  if (mi >= 0) {
    const d = t.match(new RegExp(`${MONTH_NAMES[mi]}\\s+(\\d{1,2})\\b`));
    return d ? isoDay(new Date(Date.UTC(year, mi, Number(d[1])))) : lastDay(year, mi + 1);
  }
  if (/\b(start|beginning|early)\b/.test(t)) return lastDay(year, 3);
  if (/\b(mid|middle)\b/.test(t)) return lastDay(year, 6);
  if (/\b(this|the) quarter\b|\bduring the quarter\b/.test(t) && periodEnd) return periodEnd;
  if (ym) return lastDay(year, 12);
  return null;
}

const PILOT_WORDS = /\b(pilot|trial|test|initial builds?|first builds?|limited|early production|low[- ]volume)\b/i;

// What the promise's own words require for full scale.
const SCALE_RULES = [
  { promise: /\b(unsupervised|driverless|without (?:a )?safety)\b/i, notFull: /\bsafety (?:riders?|monitors?|drivers?|operators?)\b|\bwith (?:a )?safety\b/i, needs: /\b(unsupervised|driverless|without (?:a )?safety|no safety)\b/i, label: "unsupervised" },
  { promise: /\b(?:begin|start|commence)\s+(?:shipping|shipments|deliver(?:ing|ies))\b/i, needs: /\b(shipped|shipping|shipments?|delivered|deliveries|deployed|deployments?)\b/i, notNeeds: /\b(?:not|no|did not|didn't)\b[^.]{0,40}$/i, label: "shipping" },
  { promise: /\b(volume|mass|high-volume|full-scale) production\b/i, needs: /\b(volume|mass|high-volume|full-scale) production\b|\bhigh-volume lines?\b|\bramp(?:ed|ing)? (?:up )?production\b/i, notFull: PILOT_WORDS, label: "volume production" },
];

// Words in the evidence that show completion, and words that don't.
const DONE_WORDS = /\b(began|begun|started|commenced|launched|completed|achieved|released|opened|delivered|shipped|deployed|unveiled)\b/i;
const NOT_DONE = /\b(not yet|has not|have not|delay(?:ed)?|on track|remains?|expects?|plans?|will|scheduled|slated|anticipat\w*)\b/i;

// The scale the evidence supports, given the promise's words: the more
// conservative reading that has words behind it.
function scaleCheck(p, evidence, scale, scaleText) {
  // A promise of a pilot is met by a pilot.
  if (PILOT_WORDS.test(String(p.quote)) && scale === "pilot") return { scale: "full", scaleText };
  for (const r of SCALE_RULES) {
    const all = [String(p.quote), ...(p.repeats || []).map((x) => x.quote)].join(" ");
    if (!r.promise.test(all)) continue;
    const bad = r.notFull ? evidence.map((e) => e.quote.match(r.notFull)).find(Boolean) : null;
    if (bad) return { scale: "pilot", scaleText: bad[0], rule: r.label };
    const meets = (q) => { const m = q.match(r.needs); return m && !(r.notNeeds && r.notNeeds.test(q.slice(0, m.index))); };
    if (r.needs && scale === "full" && !evidence.some((e) => meets(e.quote))) return { scale: "partial", scaleText: null, rule: r.label };
  }
  if (scale === "full") {
    const pilot = evidence.map((e) => e.quote.match(PILOT_WORDS)).find(Boolean);
    if (pilot) return { scale: "pilot", scaleText: pilot[0] };
  }
  return { scale, scaleText };
}

// Sentences in the candidate passages saying the promise's subject was done
// (sharing at least two of its names, or its only one), earliest first.
function doneSentences(p, candidates) {
  const names = [...new Set(p.item ? subjectOf(p.item) : p.subject || subjectOf(p.quote))].map((n) => n.replace(/[^a-z0-9-]/g, "")).filter(Boolean);
  if (!names.length) return [];
  const need = Math.min(2, names.length);
  const out = [];
  for (const c of candidates) {
    for (const sentence of String(c.text).split(/(?<=[.;])\s+(?=[A-Z▪•])/)) {
      const lower = sentence.toLowerCase();
      if (!DONE_WORDS.test(sentence) || NOT_DONE.test(sentence)) continue;
      if (names.filter((n) => new RegExp(`\\b${n}\\b`).test(lower)).length < need) continue;
      out.push({ c, quote: sentence.trim().replace(/^[▪•]\s*/, "") });
    }
  }
  return out.sort((x, y) => (x.c.filed < y.c.filed ? -1 : 1));
}

export function applyEvent(p, reply, filings, candidates, { asOf } = {}) {
  const done = doneSentences(p, candidates);
  // A "not done" reply can't stand when a passage says it was done.
  let overruled = false;
  if (reply && reply.happened === "no" && done.length) {
    reply = { ...reply, happened: "yes", evidence: [{ ref: done[0].c.ref, quote: done[0].quote }, ...(reply.evidence || [])], date_text: null, scale: "unclear", scale_text: null, full_date_text: null };
    overruled = true;
  }
  // An earlier "done" sentence than the AI's evidence also counts, so the
  // first occurrence is dated, not a later one.
  if (reply && reply.happened === "yes" && done.length) {
    const ev = Array.isArray(reply.evidence) ? reply.evidence : [];
    const firstFiled = Math.min(...ev.map((e) => Date.parse(candidates.find((c) => c.ref === String(e?.ref))?.filed || "9999-12-31")));
    if (Date.parse(done[0].c.filed) < firstFiled && !ev.some((e) => norm(e.quote) === norm(done[0].quote))) reply = { ...reply, evidence: [{ ref: done[0].c.ref, quote: done[0].quote }, ...ev] };
  }
  const allowed = new Map(candidates.map((c) => [c.ref, c]));
  const evidence = [];
  const fids = [];
  for (const e of Array.isArray(reply?.evidence) ? reply.evidence : []) {
    const c = allowed.get(String(e?.ref || ""));
    const quote = String(e?.quote || "").trim().replace(/^["“]+|["”]+$/g, "");
    if (!c || !quoteInPassage(quote, c.text)) continue;
    const f = filings[c.fid];
    evidence.push({ kind: "filing", quote, accession: f.accession, form: f.form, label: filingLabel(f), filed: f.filed, url: f.url });
    fids.push(c.fid);
    if (evidence.length >= 3) break;
  }
  const happened = ["yes", "no"].includes(reply?.happened) ? reply.happened : "unclear";
  if (!evidence.length || happened === "unclear") return { ...p, status: "cant-verify", evidence, facts: { happened: "unclear" } };
  const squash = (x) => norm(x).replace(/\s+/g, "");
  const deadline = p.deadline?.date;
  if (happened === "no") {
    return { ...p, evidence, status: deadline && (!asOf || asOf >= deadline) ? "missed" : "too-early", facts: { happened: "no" } };
  }
  // Each quote that says it was done: its date (the AI's date words, a date
  // phrase in the quote, else the period its filing covers) and its scale
  // (the AI's scale where its words are in that quote, checked against the
  // promise's own words).
  const periodOf = (fid) => reportedPeriod(filings[fid]);
  const aiDate = typeof reply?.date_text === "string" ? reply.date_text.trim() : "";
  const aiScaleText = typeof reply?.scale_text === "string" ? reply.scale_text.trim() : "";
  const aiFull = typeof reply?.full_date_text === "string" ? reply.full_date_text.trim() : "";
  const facts = evidence.map((e, k) => {
    if (NOT_DONE.test(e.quote) && !DONE_WORDS.test(e.quote)) return null;
    let dateText = aiDate && squash(e.quote).includes(squash(aiDate)) ? aiDate : aiFull && squash(e.quote).includes(squash(aiFull)) ? aiFull : datePhrase(e.quote);
    let date = dateText ? eventDate(dateText, periodOf(fids[k])) : null;
    if (!date) { dateText = null; date = periodOf(fids[k]); }
    const own = aiScaleText && squash(e.quote).includes(squash(aiScaleText));
    const base = own && ["full", "pilot", "partial"].includes(reply.scale) ? reply.scale : "full";
    const chk = scaleCheck(p, [e], base, own ? aiScaleText : null);
    return { k, date, dateText, scale: chk.scale, scaleText: chk.scaleText ?? (own ? aiScaleText : null), rule: chk.rule || null };
  }).filter(Boolean);
  // The AI's "reached full scale" words, when their own sentence meets the
  // promise's words.
  if (aiFull) {
    const k = evidence.findIndex((e) => squash(e.quote).includes(squash(aiFull)));
    const sentence = k >= 0 ? evidence[k].quote.split(/(?<=[.;])\s+/).find((x) => squash(x).includes(squash(aiFull))) : null;
    const d = sentence ? eventDate(aiFull, periodOf(fids[k])) : null;
    if (d && scaleCheck(p, [{ quote: sentence }], "full", null).scale === "full") facts.push({ k, date: d, dateText: aiFull, scale: "full", scaleText: null, rule: null });
  }
  if (!facts.length) return { ...p, status: "cant-verify", evidence, facts: { happened: "unclear" } };
  // First occurrence; on the same date, the more conservative scale.
  const rank = { pilot: 0, partial: 1, full: 2 };
  facts.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : rank[x.scale] - rank[y.scale]));
  const first = facts[0];
  const full = facts.find((x) => x.scale === "full");
  const fullDate = full?.date || null;
  let status;
  if (!deadline) status = fullDate ? "kept" : "partly";
  else if (fullDate && fullDate <= deadline) status = "kept";
  else if (first.date <= deadline) status = "partly";
  else if (fullDate && fullDate <= shiftDays(deadline, 92)) status = "partly";
  else status = "missed";
  return {
    ...p, evidence, status,
    facts: {
      happened: "yes", date: first.date, dateText: first.dateText, dateSource: first.dateText ? "quote" : "filing period",
      scale: first.scale, scaleText: first.scaleText, scaleRule: first.rule,
      fullDate: first.scale === "full" ? first.date : fullDate, fullDateText: first.scale === "full" ? first.dateText : full?.dateText || (full ? `period ending ${full.date}` : null),
      ...(overruled ? { overruled: true } : {}),
    },
  };
}

// The last day of the period a filing reports on: a 10-Q's or 10-K's own
// period; for an earnings release or update letter (8-K), the quarter that
// ended before it was filed.
function reportedPeriod(f) {
  if (!f) return null;
  if (f.form !== "8-K" && f.reportDate) return f.reportDate;
  const d = new Date(Date.parse(`${f.filed}T00:00:00Z`) - 10 * 86400000);
  const qEndMonth = Math.floor(d.getUTCMonth() / 3) * 3; // the quarter before the one containing d
  return isoDay(new Date(Date.UTC(d.getUTCFullYear(), qEndMonth, 0)));
}

// One line of facts for the card: when, at what scale, against the deadline.
// A product split out of a sentence that promised several, whose launch date
// passed more than a year ago, that no later filing mentions again, while
// those filings do report other launches: Missed. (Otherwise silence is
// never counted as missed.)
const LAUNCH_REPORTED = /\b(released|began shipping|started shipping|launched|introduced|became available)\b/i;
export const SILENT_LAUNCH = { afterDays: 365, windowDays: 730, minFilingsWithLaunches: 2 };
export function silentLaunch(p, filings, asOf) {
  if (p.metric !== "launch" || p.status !== "cant-verify" || !p.deadline?.date || !asOf) return null;
  if (shiftDays(p.deadline.date, SILENT_LAUNCH.afterDays) > asOf) return null;
  // Only one product split out of a sentence that promised several: the
  // product is named for sure, and the filings were asked about it alone.
  if (!p.item) return null;
  const names = [norm(p.item)];
  const until = shiftDays(p.deadline.date, SILENT_LAUNCH.windowDays);
  const later = Object.values(filings).filter((f) => f.filed > p.dateMade && f.filed <= until);
  const text = (f) => [...(f.results || []), ...(f.forward || [])];
  if (later.some((f) => text(f).some((t) => norm(t).includes(names[0])))) return null;
  const reporting = later.filter((f) => text(f).some((t) => LAUNCH_REPORTED.test(t)));
  if (reporting.length < SILENT_LAUNCH.minFilingsWithLaunches) return null;
  const through = reporting.reduce((m, f) => (f.filed > m ? f.filed : m), "");
  return { ...p, status: "missed", evidence: [], silent: { through, filings: later.length, withLaunches: reporting.length } };
}

// A result resting only on later filings repeating the goal ("as we maintain
// our target of reaching a net cash neutral position over time") shows the
// goal still stands, not that it was reached: can't verify.
export function restatedOnly(p) {
  if (!["kept", "partly", "missed"].includes(p.status) || p.target) return null;
  const quotes = (p.evidence || []).map((e) => e.quote).filter(Boolean);
  const core = norm(p.quote).replace(/^(?:as )?(?:we |the company )?/, "");
  if (!quotes.length || core.length < 25 || !quotes.every((q) => norm(q).includes(core))) return null;
  return { ...p, status: "cant-verify", note: "Later filings repeat the goal but don't say it was reached." };
}

export function factsLine(p) {
  const f = p.facts;
  if (!f) return null;
  const due = p.deadline?.date ? `due ${p.deadline.date}` : "no deadline";
  const saidNo = p.grouped ? ` Said ${p.repeats.length + 1} times; scored once.` : "";
  if (f.happened === "no") return `Not done yet according to the filings (${due}).${saidNo}`;
  if (f.happened !== "yes") return null;
  const namesDay = /\b\d{1,2}(st|nd|rd|th)?,? \d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2} [A-Z][a-z]+\b/.test(f.dateText || "");
  const when = f.dateSource === "quote" ? `“${f.dateText}”${namesDay ? ` (${f.date})` : ""}` : `by ${f.date} (period of the filing that reports it; no date given)`;
  const full = f.scale !== "full" ? (f.fullDate ? ` Promised scale reached: ${f.fullDateText && !/^period ending/.test(f.fullDateText) ? `“${f.fullDateText}” ` : ""}(${f.fullDate}).` : " Promised scale not reported yet.") : "";
  const rule = f.scaleRule && f.scale !== "full" ? ` The promise says “${f.scaleRule}”${f.scaleText ? "" : "; the first quote that it happened doesn't show that"}.` : "";
  const said = p.grouped ? ` Said ${p.repeats.length + 1} times (${[p.dateMade, ...p.repeats.map((x) => x.date)].join(", ")}); scored once.` : "";
  return `Happened: ${when}, ${due}. Scale: ${f.scale}${f.scaleText ? ` (“${f.scaleText}”)` : ""}.${rule}${full}${said}`;
}

export function matchInput(batch) {
  return batch.map(({ p, cands }) => [
    `Promise ${p.key} (made ${p.dateMade} in ${p.filing.label}${p.deadline ? `, about the period ending ${p.deadline.ends}` : ""}): "${p.quote}"${p.item ? `\n  Only about: ${p.item} (the quote also promises other things, judged separately)` : ""}${p.program ? `\n  A multi-year program: these statements are the same goal. Kept only if a filing says the program was completed (or the cumulative total reached the target); progress partway through is not a result.` : ""}${(isEventPromise(p) || p.program) && p.repeats?.length ? `\n  Said again later: ${p.repeats.map((x) => `(${x.date}) "${x.quote}"`).join("; ")}` : ""}${p.target ? `\n  Target: "${p.target.text}"${p.adjusted ? " (non-GAAP or adjusted measure)" : ""}${p.net ? " (share repurchases net of stock issued to employees)" : ""}` : ""}`,
    ...cands.map((c) => `  ${c.ref} (filed ${c.filed}): ${c.text}`),
  ].join("\n")).join("\n\n");
}

// Parses a JSON reply, tolerating code fences or text around it.
export function parseJsonReply(text) {
  const s = String(text || "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

// ── Track record score and the main view ────────────────────────
// A 0-100 summary of resolved promises (Kept, Partly kept, Missed), weighted
// by importance and recency, adjusted for guidance accuracy and revisions.
// It describes past statements only; the page never calls it trust.

// Importance: revenue, profit, EPS and margin guidance ×3; capex, buybacks,
// debt and launches ×2; everything else ×1.
export const IMPORTANCE = {
  revenue: 3, revenue_growth: 3, operating_income: 3, net_income: 3, eps: 3, eps_growth: 3, gross_margin: 3, operating_margin: 3,
  capex: 2, buybacks: 2, total_debt: 2, debt_reduction: 2, launch: 2,
};
export const importanceOf = (p) => IMPORTANCE[p.metric] || 1;

export const SCORE = {
  values: { kept: 1, partly: 0.5, missed: 0, missedOneTime: 0.5 },
  recentYears: 2,          // promises whose period ended in the last two years…
  recentWeight: 2,         // …count double
  accuracyMax: 8,          // ± points for results close to or far from guidance
  revisionMax: 12,         // up to −12 points for cuts (raises add nothing)
  finalWeight: 0.7,        // numeric guidance that changed: 70% judged on the final figure…
  originalWeight: 0.3,     // …30% on the original one
  adjustmentCap: 15,       // the two adjustments together, at most ±15 points
  minResolved: 8,          // fewer resolved promises: "Not enough data"
  olderWeight: 0.5,        // promises made more than five years ago (read when there are too few recent ones)
  bands: [{ min: 75, label: "Strong record" }, { min: 50, label: "Mixed record" }, { min: 0, label: "Weak record" }],
};

const RESOLVED = new Set(["kept", "partly", "missed"]);
const resultDate = (p) => p.deadline?.date || p.dateMade;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Most important first; most recent first within the same importance.
export function rankPromises(list) {
  return [...list].sort((a, b) => importanceOf(b) - importanceOf(a) || (resultDate(a) < resultDate(b) ? 1 : resultDate(a) > resultDate(b) ? -1 : 0));
}

// A numeric promise whose guidance changed before the period ended, judged
// against the original figure as well.
export function originalJudgement(p) {
  if (!p.target || !p.chain || p.chain.length < 2 || typeof p.actual?.value !== "number") return null;
  const first = p.chain[0];
  if (!first.target || sameTarget(first.target, p.target)) return null;
  return { status: numericStatus(first.target, p.actual.value, p.metric), target: first.target, date: first.date };
}

// A result above an "up to N" forecast, said plainly: without it, "up to 28,
// actual 30, Kept" reads as a contradiction. null otherwise.
export function overCeiling(p, target) {
  const actual = p.actual?.value;
  if (target?.kind !== "max" || typeof actual !== "number" || actual <= target.hi) return null;
  const n = (v) => compactTarget({ ...target, kind: "point", lo: v, hi: v, approx: false });
  return `It planned up to ${n(target.hi)} and ${p.metric === "store_count" ? "opened" : "did"} ${n(actual)}, more than planned.`;
}

// Made before the new chief executive took over. A forecast's date can be that
// of a later step than the first, so the date is checked, not only the mark.
export const underPreviousCeo = (p) => !!p.previousCeo && !(p.previousCeo.until && p.dateMade >= p.previousCeo.until);

// How far a result landed from guidance, in units of the Partly kept
// tolerance: 0 inside a range (or on a point), 1 at the edge of Partly kept.
// Above and below count the same.
export function guidanceDistance(target, actual) {
  if (!target || typeof actual !== "number" || !Number.isFinite(actual)) return null;
  // At or under a ceiling is on the forecast.
  if (target.kind === "max" && actual <= target.hi) return 0;
  const off = actual < target.lo ? target.lo - actual : actual > target.hi ? actual - target.hi : 0;
  const edge = actual < target.lo ? target.lo : target.hi;
  const wide = target.approx && target.kind === "point";
  if (target.unit === "percent") return off / (wide ? RULES.approxPoints : RULES.points).partly;
  if (target.unit === "usd_per_share") return off / Math.max((wide ? RULES.approx : RULES.relative).partly * Math.abs(edge), RULES.perShare.partly);
  if (!edge) return null;
  return off / ((wide ? RULES.approx : RULES.relative).partly * Math.abs(edge));
}
// +1 on guidance, 0 at the Partly kept edge, −1 at twice that or further.
const closeness = (d) => 1 - Math.min(d, 2);

export function trackScore(promises, { asOf } = {}) {
  const resolved = promises.filter((p) => RESOLVED.has(p.status));
  const cutoff = asOf ? shiftDays(asOf, -365 * SCORE.recentYears) : null;
  const counts = { kept: 0, partly: 0, missed: 0, missedOneTime: 0, recent: 0, older: 0 };
  const changed = { n: 0, worse: 0 };
  const valueOf = (status, p) => (status === "missed" && p.oneTime ? SCORE.values.missedOneTime : SCORE.values[status]);
  let sw = 0;
  let swv = 0;
  for (const p of resolved) {
    const oneTime = p.status === "missed" && p.oneTime;
    let v = valueOf(p.status, p);
    // Guidance that changed: 70% on the final figure, 30% on the original.
    const orig = originalJudgement(p);
    if (orig) {
      const vo = valueOf(orig.status, p);
      changed.n += 1;
      if (vo < v) changed.worse += 1;
      v = SCORE.finalWeight * v + SCORE.originalWeight * vo;
    }
    const recent = cutoff && resultDate(p) > cutoff;
    const w = importanceOf(p) * (recent ? SCORE.recentWeight : 1) * (p.older ? SCORE.olderWeight : 1);
    counts[p.status] += 1;
    if (oneTime) counts.missedOneTime += 1;
    if (recent) counts.recent += 1;
    if (p.older) counts.older += 1;
    sw += w;
    swv += w * v;
  }
  const base = sw ? (100 * swv) / sw : null;

  // Accuracy: how close numeric results came to guidance, in either
  // direction. Landing far above guidance counts the same as far below.
  let close = 0;
  let above = 0;
  let below = 0;
  let better = 0;   // off on the good side: above for revenue, below for costs
  let worse = 0;
  let n = 0;
  let sum = 0;
  for (const p of resolved) {
    const a = p.actual?.value;
    const d = guidanceDistance(p.target, a);
    if (d == null) continue;
    let c = closeness(d);
    const orig = originalJudgement(p);
    if (orig) {
      const d0 = guidanceDistance(orig.target, a);
      if (d0 != null) c = SCORE.finalWeight * c + SCORE.originalWeight * closeness(d0);
    }
    n += 1;
    sum += c;
    const dir = METRICS[p.metric]?.dir || 0;
    if (d <= 1) close += 1;
    else {
      const up = a > p.target.hi;
      if (up) above += 1; else below += 1;
      if (dir) { if ((up ? 1 : -1) === dir) better += 1; else worse += 1; }
    }
  }
  const accuracy = n ? (SCORE.accuracyMax * sum) / n : 0;

  // Revisions: the same guided figures and revision counts as the headline
  // (revisionStats). Of the raises and lowerings on figures with a better
  // direction, the cuts (lowered when higher is better, raised for an
  // expense or debt) lower the score.
  const stats = revisionStats(promises);
  const figures = stats?.figures || 0;
  const kinds = stats?.kinds || { raised: 0, lowered: 0, narrowed: 0, widened: 0, changed: 0 };
  let good = 0;
  let bad = 0;
  for (const p of promises) {
    const dir = METRICS[p.metric]?.dir || 0;
    if (!dir || !p.chain?.length) continue;
    for (const st of p.chain.slice(1)) {
      if (st.change === "raised") { if (dir > 0) good += 1; else bad += 1; }
      if (st.change === "lowered") { if (dir > 0) bad += 1; else good += 1; }
    }
  }
  // Only cuts count: the share of raises and cuts that were cuts, scaled down
  // when there are fewer than five revisions, so one or two can't swing the
  // score. Raises never add points.
  const revs = good + bad;
  const revision = revs && bad ? -SCORE.revisionMax * (bad / revs) * Math.min(1, revs / 5) : 0;
  const adjustment = clamp(accuracy + revision, -SCORE.adjustmentCap, SCORE.adjustmentCap);
  const raw = base == null ? null : clamp(Math.round(base + adjustment), 0, 100);
  const enough = resolved.length >= SCORE.minResolved && raw != null;
  const band = enough ? SCORE.bands.find((b) => raw >= b.min).label : null;
  const sign = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;
  const lines = [
    `Resolved promises: ${resolved.length} (${counts.kept} kept, ${counts.partly} partly kept, ${counts.missed} missed${counts.missedOneTime ? `, ${counts.missedOneTime} of them due to a one-time item` : ""}); ${counts.recent} from the last ${SCORE.recentYears} years${counts.older ? `; ${counts.older} made more than five years ago, counted at half weight` : ""}.`,
    base == null ? "Weighted result: none yet." : `Weighted result: ${base.toFixed(1)} out of 100 (kept 1, partly kept 0.5, missed 0, missed due to a one-time item 0.5; revenue, profit, EPS and margins ×3, capex, buybacks, debt and launches ×2, others ×1; last ${SCORE.recentYears} years ×${SCORE.recentWeight}).`,
    `Guidance that changed: ${changed.n} figure${changed.n === 1 ? "" : "s"} judged 70% against the final guidance and 30% against the original${changed.n ? `; ${changed.worse} did worse against the original` : ""}.`,
    `Guidance accuracy: ${sign(accuracy)} (results close to guidance in ${close} of ${n} numeric forecasts; further off in ${above + below}: ${above} above, ${below} below. Far above counts the same as far below).`,
    `Revisions: ${sign(revision)} (${figures} guided figures, ${stats?.total || 0} revisions: ${kinds.raised} raised, ${kinds.lowered} lowered, ${kinds.narrowed} narrowed, ${kinds.widened} widened, ${kinds.changed} changed. ${bad} of these were cuts, meaning guidance lowered for a figure where higher is better or raised for an expense or debt. Only cuts subtract; raises add nothing).`,
    `Adjustment: ${sign(adjustment)} (capped at ±${SCORE.adjustmentCap}). ${enough ? `Score: ${raw}, ${band}.` : `Not enough data: fewer than ${SCORE.minResolved} resolved promises.`}`,
  ];
  return {
    score: enough ? raw : null, enough, band, resolved: resolved.length, counts, changed,
    base, accuracy: { close, above, below, better, worse, n, points: accuracy }, revisions: { good, bad, cuts: bad, figures, total: stats?.total || 0, kinds, points: revision }, adjustment, lines,
  };
}

// The headline and the two lines under it.
export function headline(promises) {
  const k = promises.filter((p) => p.status === "kept").length;
  const pk = promises.filter((p) => p.status === "partly").length;
  const m = promises.filter((p) => p.status === "missed").length;
  const n = k + pk + m;
  if (!n) return promises.length ? "None of management's promises can be measured yet." : "No specific promises by management were found in its filings.";
  const rest = [pk ? `${pk} partly kept` : null, m ? `${m} missed` : null].filter(Boolean);
  return `Kept ${k} of the ${n} promise${n === 1 ? "" : "s"} that can be measured${rest.length ? ` (${rest.join(", ")})` : ""}.`;
}

// Kept, partly kept and missed per group (financial guidance, growth and
// strategy goals).
export function groupCounts(promises) {
  const out = {};
  for (const g of Object.keys(GROUPS)) out[g] = { label: GROUPS[g], total: 0, ...Object.fromEntries(STATUS_ORDER.map((s) => [s, 0])) };
  for (const p of promises) {
    const g = out[promiseGroup(p)];
    g.total += 1;
    g[p.status] = (g[p.status] || 0) + 1;
  }
  return out;
}
export const groupLine = (g) => {
  const n = g.kept + g.partly + g.missed;
  if (!g.total) return "None found.";
  if (!n) return `${g.total} found, none with a result yet.`;
  return `${g.kept} kept, ${g.partly} partly kept, ${g.missed} missed of ${n} with a result${g["too-early"] ? `; ${g["too-early"]} too early` : ""}.`;
};

// "COCA COLA CO" → "Coca Cola", "Mastercard Inc" → "Mastercard".
export function shortName(name) {
  let n = String(name || "").replace(/\/[A-Z]{2,}\/?/g, "").replace(/[,.]/g, " ").trim();
  n = n.replace(/\s+(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|n\s?v|s\s?a|lp|llc)\b.*$/i, "").replace(/\s+&\s*$/, "").trim();
  if (n === n.toUpperCase()) n = n.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return n || String(name || "");
}

// Shown instead of the score where the score is left out (the public demo).
export const NO_SCORE_TEXT = "We don't show a score while we recheck how promises are scored.";

// How many promises ended each way, for the card without a score.
export function statusCounts(promises) {
  const n = (s) => promises.filter((p) => p.status === s).length;
  return [["kept", "kept"], ["partly", "partly kept"], ["missed", "missed"], ["too-early", "too early to tell"], ["cant-verify", "can't verify"]]
    .map(([status, label]) => ({ status, label, n: n(status) }))
    .filter((x) => x.n || ["kept", "partly", "missed"].includes(x.status));
}

// Why there's no score, with the numbers.
export function noScoreReason(name, promises) {
  const done = promises.filter((p) => RESOLVED.has(p.status)).length;
  if (done >= SCORE.minResolved) return null;
  if (!promises.length) return `There's no score, because ${shortName(name)}'s reports made no specific promises to check.`;
  return `There's no score, because only ${done} of the ${promises.length} promises we found ${done === 1 ? "has" : "have"} a clear result. A score needs at least ${SCORE.minResolved}, or one or two results would decide it.`;
}

// Why there isn't enough to score, in plain words. `stats`: { releases,
// releasesWithPromises, filingsRead, years }.
export function dataReason(name, promises, stats = {}) {
  const resolved = promises.filter((p) => RESOLVED.has(p.status)).length;
  if (resolved >= SCORE.minResolved) return null;
  const who = shortName(name);
  const early = promises.filter((p) => p.status === "too-early").length;
  const cant = promises.filter((p) => p.status === "cant-verify").length;
  const n = stats.years || TRACKER_YEARS;
  const years = n === TRACKER_YEARS ? "five" : n === EXTENDED_YEARS ? "ten" : String(n);
  const { releases = 0, releasesWithPromises = 0 } = stats;
  if (releases >= 4 && releasesWithPromises / releases < 0.25) {
    return `${who} gives most of its forecasts on calls with investors, which FinModel can't read. Its reports from the last ${years} years have few specific targets to check.`;
  }
  if (early > resolved && early >= cant) return `Most of the promises ${who} made are for periods that haven't ended yet.`;
  if (cant > resolved) return `${who}'s later reports don't give results for most of its promises, so they can't be checked.`;
  return `${who}'s reports from the last ${years} years have few specific promises to check.`;
}

// ── Proxy statements: incentive pay goals and results ───────────
// The compensation section sets goals for the year (revenue, EPS, margins,
// customer or strategic goals) and reports what was achieved, usually in
// the same table row. Each goal is a promise judged against the result the
// proxy itself reports.
const PROXY_ROW = /\b(target|goal|threshold|maximum|objective)\b/i;
const PROXY_CONTEXT = /\b(incentive|bonus|annual (?:cash|performance)|performance (?:share|stock|unit|award|metric|goal|period)|psus?|ltip|payout|achievement|achieved|actual|results?)\b/i;
export function proxyPassages(fullText) {
  const lines = resultSentences(fullText);
  const out = [];
  let chars = 0;
  for (const l of lines) {
    if (!PROXY_ROW.test(l) || !PROXY_CONTEXT.test(l) || !/\d/.test(l) || NOISE.test(l)) continue;
    if (out.length >= 60 || chars + l.length > 14000) break;
    out.push(l);
    chars += l.length;
  }
  return out;
}

export const PROXY_SYSTEM = `You read passages from the compensation section of a company's proxy statement. List each incentive pay goal the board set for a past performance period together with the result the company reports for it.
For each goal return:
- "passage": the passage id, e.g. "P3".
- "quote": the exact words (one sentence or one table row) stating the goal and, if in the same passage, the result, copied character for character.
- "metric": one of revenue, revenue_growth, gross_margin, operating_margin, operating_income, net_income, eps, eps_growth, free_cash_flow, customers, segment, strategy, other.
- "target_text": the exact words in the quote giving the target figure (the "target" level, not threshold or maximum), or null.
- "actual_text": the exact words in the quote giving the achieved result, or null when the quote doesn't give it.
- "unit": "usd", "usd_per_share", "percent" or "count" (null if no figure).
- "year": the fiscal year (or last year of the performance period) the goal is for, e.g. 2024.
Skip thresholds and maximums when a target is given, pay amounts, payout percentages, share counts and peer group lists.
Reply with JSON only: {"goals":[...]}.`;

export function proxyInput(company, filings) {
  return `Company: ${company.name} (${company.ticker}).\n\n${filings.map(({ fid, f }) => [`[${fid}] Proxy statement filed ${f.filed}`, ...f.proxy.map((t, i) => `  ${fid}.${i + 1}: ${t}`)].join("\n")).join("\n\n")}`;
}

// A proxy goal checked in code: quote word for word, both figures from the
// quote, status from the same numeric rules as guidance.
export function proxyGoal(raw, filings, fyeMonth = "12") {
  const [fid, n] = String(raw?.passage || "").split(".");
  const f = filings[fid];
  const passage = f?.proxy?.[Number(n) - 1];
  if (!passage) return null;
  const quote = String(raw.quote || "").trim().replace(/^["“]+|["”]+$/g, "");
  if (!quote || quote.length > 600 || !quoteInPassage(quote, passage)) return null;
  const metric = Object.hasOwn(METRICS, raw.metric) ? raw.metric : "other";
  // Payout rows ("corporate score of 135% of target", "$1,000,000 200%") are
  // pay, not goals; a goal names what was measured.
  if (metric === "other" || /\bof target\b|\bpayout\b|\$[\d,]{5,}/i.test(quote)) return null;
  const tt = typeof raw.target_text === "string" ? raw.target_text.trim() : "";
  const at = typeof raw.actual_text === "string" ? raw.actual_text.trim() : "";
  if (!tt || !at || !norm(quote).includes(norm(tt)) || !norm(quote).includes(norm(at))) return null;
  const target = parseTarget(tt, raw.unit, "point", quote);
  const actualT = parseTarget(at, raw.unit, "point", quote);
  if (!target || !actualT) return null;
  target.text = tt;
  const year = Number(raw.year);
  if (!Number.isInteger(year) || year < 2000 || year > Number(f.filed.slice(0, 4))) return null;
  const ends = `${year}-${fyeMonth}`;
  const actual = { value: actualT.lo, unit: target.unit, source: "filing" };
  // Beating an incentive goal counts as kept, whatever the metric.
  const status = actual.value >= target.hi ? "kept" : numericStatus(target, actual.value, metric);
  const ev = { kind: "quote", quote, label: filingLabel(f), filed: f.filed, url: f.url };
  return {
    id: `${f.accession}:${hash(`proxy|${norm(quote)}|${metric}|${norm(tt)}`)}`,
    quote, metric, measurable: true, target, adjusted: true, source: "proxy",
    deadline: { kind: "year", ends, date: deadlineDate({ ends }) },
    dateMade: f.filed,
    filing: { accession: f.accession, form: f.form, filed: f.filed, url: f.url, label: filingLabel(f) },
    status, actual, gap: guidanceGap(target, actual.value), evidence: [ev],
  };
}

// "They hit their own forecast 14 out of 20 times. When they missed, it was
// more often on the good side (4 times) than the bad side (2 times)."
const times = (k) => `${k} time${k === 1 ? "" : "s"}`;
export function accuracyLine(promises, record) {
  const s = trackScore(promises);
  const { close, above, below, better = 0, worse = 0, n } = s.accuracy;
  if (!n) return null;
  const off = above + below;
  const out = [`They hit their own forecast ${close} out of ${n} times.`];
  if (off) {
    const sided = better + worse;
    if (!sided) out.push(`They missed ${times(off)}: ${above} above the forecast, ${below} below it.`);
    else if (better > worse) out.push(`When they missed, it was more often on the good side (${times(better)}) than the bad side (${times(worse)}).`);
    else if (worse > better) out.push(`When they missed, it was more often on the bad side (${times(worse)}) than the good side (${times(better)}).`);
    else out.push(`When they missed, it was as often on the good side as the bad side (${times(better)} each).`);
  }
  const top = (record?.gaps || []).find((g) => (IMPORTANCE[g.metric] || 1) === 3) || record?.gaps?.[0];
  if (top && Math.abs(top.avgGap) >= (top.unit === "per_share" ? 0.005 : 0.0005)) {
    out.push(`On average, ${top.label.toLowerCase()} came in ${fmtGap(top.avgGap, top.unit)} ${top.avgGap > 0 ? "above" : "below"} the forecast.`);
  }
  return out.join(" ");
}

export function revisionLine(record) {
  const r = record?.revisions;
  if (!r) return null;
  return r.text.split(/(?<=\.)\s/)[0];
}

// What a promise is about, in the company's terms where its own words say
// more than the general name does. A forecast of added revenue ("increase
// revenues approximately $370") reads as total sales under plain "Revenue".
const ADDED_REVENUE = /\bincreas\w+ (?:our |total )?revenues? (?:by )?(?:approximately |about )?\$/i;
export function metricLabel(p) {
  if (p.label) return p.label;
  if (p.metric === "revenue" && ADDED_REVENUE.test(p.quote || "")) return "Extra revenue";
  if (p.metric === "store_count" && /\bwarehouses?\b/i.test(p.quote || "")) return "Warehouse openings";
  return METRICS[p.metric]?.label || "Other";
}

// Filings print most amounts in millions, with the unit at the head of the
// page and not in the sentence, so "$438" alone reads as 438 dollars. Given
// outside the quotation marks when the figure judged, or the accounting word
// after it, shows that millions are meant.
export function unitNote(quote, target) {
  const bare = [...String(quote || "").matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?![\d]|[.,]\d)(?!\s*(?:million|billion|trillion|thousand|[MBT]\b|per\b|a share))(\s+(?:pre-?tax |non-cash )?(?:charge|benefit|gain|loss|expense|credit|impairment)\b)?/gi)];
  const figures = target?.unit === "usd" ? [target.lo, target.hi] : [];
  const millions = bare.some((m) => {
    const n = Number(m[1].replace(/,/g, ""));
    return figures.some((v) => Math.abs(v - n * 1e6) < 1) || (!!m[2] && n >= 10);
  });
  return millions ? " (dollars in millions)" : "";
}

// One line for the main view: what was promised, what happened.
export function oneLiner(p) {
  const label = metricLabel(p);
  const period = !p.deadline ? "" : p.deadline.kind === "quarter" ? `, quarter ending ${monthName(p.deadline.ends)}`
    : p.deadline.kind === "year" ? `, year ending ${monthName(p.deadline.ends)}` : `, by ${monthName(p.deadline.ends)}`;
  const short = (t, n) => (t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : t);
  if (p.target) {
    const promised = `${label}${period}: forecast ${compactTarget(p.target)}${p.adjusted ? " (adjusted)" : ""}`;
    const happened = p.actual ? `actual ${compactTarget({ lo: p.actual.value, hi: p.actual.value, kind: "point", unit: p.actual.unit })}` : "no figure reported";
    return { promised, happened: p.actual?.text ? `actual ${p.actual.text}` : happened };
  }
  const ev = (p.evidence || []).find((e) => e.quote);
  const about = p.about ? ` (${p.about})` : "";
  return { promised: `${label}${about}${period}: “${short(p.quote, 110)}”${unitNote(p.quote, p.target)}`, happened: p.actual?.text || (ev ? `“${short(ev.quote, 120)}”${unitNote(ev.quote, p.target)}` : "no clear result") };
}

// The main view: the most important kept promises, and the missed ones
// (Missed first, then Partly kept), up to five each.
export function mainLists(promises, n = 5) {
  return {
    kept: rankPromises(promises.filter((p) => p.status === "kept")).slice(0, n),
    missed: [...rankPromises(promises.filter((p) => p.status === "missed")), ...rankPromises(promises.filter((p) => p.status === "partly"))].slice(0, n),
  };
}

// ── Display text (used by the page and checked by tests) ────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export function formatValue(v, unit) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (unit === "percent") return `${v <= -0.0005 ? "−" : ""}${Math.abs(v * 100).toFixed(1)}%`;
  if (unit === "usd_per_share") return `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`;
  if (unit === "count") return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const a = Math.abs(v);
  const s = a >= 1e12 ? `${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a.toLocaleString("en-US", { maximumFractionDigits: a < 1000 ? 2 : 0 });
  return `${v < 0 ? "−" : ""}$${s}`;
}

// Short form for chains: "$60–65B", "34–35%", "$0.20–0.25", "about $9B".
const trim = (x, d = 2) => String(+x.toFixed(d)).replace(/^-/, "−");
export function compactTarget(t) {
  if (!t) return "";
  let body;
  if (t.unit === "percent") body = t.lo === t.hi ? `${trim(t.lo * 100, 1)}%` : `${trim(t.lo * 100, 1)}–${trim(t.hi * 100, 1)}%`;
  else if (t.unit === "usd_per_share") {
    const ps = (x) => `${x < 0 ? "−" : ""}$${Math.abs(x).toFixed(2)}`;
    body = t.lo === t.hi ? ps(t.lo) : `${ps(t.lo)}–${ps(t.hi).replace(/^\$/, "")}`;
  }
  else if (t.unit === "usd") {
    const big = Math.max(Math.abs(t.lo), Math.abs(t.hi));
    const [div, suf] = big >= 1e12 ? [1e12, "T"] : big >= 1e9 ? [1e9, "B"] : big >= 1e6 ? [1e6, "M"] : [1, ""];
    const d = (x) => `${x < 0 ? "−" : ""}$${trim(Math.abs(x) / div)}`;
    body = t.lo === t.hi ? `${d(t.lo)}${suf}` : `${d(t.lo)}–${d(t.hi).replace(/^\$/, "")}${suf}`;
  } else body = t.lo === t.hi ? trim(t.lo, 1) : `${trim(t.lo, 1)}–${trim(t.hi, 1)}`;
  if (t.kind === "min") return `at least ${body}`;
  if (t.kind === "max") return `${t.unit === "count" ? "up to" : "at most"} ${body}`;
  return t.approx ? `about ${body}` : body;
}

const CHANGE_WORD = { raised: "raised to", lowered: "lowered to", narrowed: "narrowed to", widened: "widened to", changed: "changed to" };
const shortMonth = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

// "Guided $60–65B (Jan 2025), raised to $64–72B (Apr 2025), narrowed to
// $70–72B (Oct 2025). Actual $72.22B." Null for a single, unrevised figure.
export function chainText(p) {
  const steps = p.chain || [];
  if (steps.length < 2) return null;
  const actual = p.actual ? ` Actual ${compactTarget({ lo: p.actual.value, hi: p.actual.value, kind: "point", unit: p.actual.unit })}.` : "";
  // A history corrected by hand says each statement in its own words ("said"),
  // with no "raised" or "lowered" on a total worked out here.
  if (steps.some((s) => s.said)) {
    return `${steps.map((s, i) => `${shortMonth(s.date)}: ${i === 0 ? "forecast " : ""}${s.said || compactTarget(s.target)}`).join(". ")}.${actual}`;
  }
  const parts = steps.map((s, i) => `${i === 0 ? "Forecast" : CHANGE_WORD[s.change] || "changed to"} ${compactTarget(s.target)} (${shortMonth(s.date)}${s.reaffirmed ? `, repeated ${s.reaffirmed === 1 ? "once" : `${s.reaffirmed} times`}` : ""})`);
  return `${parts.join(", ")}.${actual}`;
}

export function targetText(p) {
  const t = p.target;
  if (!t) return null;
  const f = (v) => formatValue(v, t.unit);
  const base = t.kind === "range" ? `${f(t.lo)} to ${f(t.hi)}` : t.kind === "min" ? `at least ${f(t.lo)}` : t.kind === "max" ? `${t.unit === "count" ? "up to" : "at most"} ${f(t.hi)}` : f(t.lo);
  const said = p.decrease ? `a decrease of ${base}` : base;
  return p.adjusted ? `${said} (the company's own adjusted figure)` : said;
}

export function deadlineText(p) {
  const d = p.deadline;
  if (!d) return "No deadline given";
  if (d.kind === "quarter") return `Quarter ending ${monthName(d.ends)}`;
  if (d.kind === "year") return `Year ending ${monthName(d.ends)}`;
  return `By ${monthName(d.ends)}`;
}

// "2.1% below the guided midpoint", "0.4 points above the target", or null.
export function gapText(p) {
  if (typeof p.gap !== "number" || !Number.isFinite(p.gap) || !p.target) return null;
  const u = p.target.unit;
  const amount = u === "percent" ? `${Math.abs(p.gap * 100).toFixed(1)} percentage points`
    : u === "usd_per_share" ? `$${Math.abs(p.gap).toFixed(2)} per share`
      : `${Math.abs(p.gap * 100).toFixed(1)}%`;
  const ref = p.chain?.length > 1 ? (p.target.kind === "range" ? "the middle of the final guided range" : "the final guidance") : p.target.kind === "range" ? "the middle of the guided range" : p.target.kind === "min" ? "the minimum promised" : p.target.kind === "max" ? "the maximum promised" : "the target";
  if (Math.abs(p.gap) < 1e-9) return `Exactly ${ref}`;
  return `${amount} ${p.gap > 0 ? "above" : "below"} ${ref}`;
}

export function statusNote(p) {
  // p.how: how a result was worked out, in a sentence or two.
  if (p.how && ["too-early", "cant-verify"].includes(p.status)) return `${p.status === "too-early" ? "Results for this period haven't been reported yet. " : ""}${p.how}`;
  const extra = [
    p.how || null,
    factsLine(p),
    p.actual?.basisText ? `${p.actual.basis === "net" ? "Net new" : "Openings only"}: ${p.actual.basisText}.` : null,
    p.multiYear ? `Guidance given for each year ${p.multiYear.from}–${p.multiYear.to}; this is ${p.deadline?.ends?.slice(0, 4)}.` : null,
    p.silent ? `Not mentioned again in any of the ${p.silent.filings} filings over the two years after the deadline, while ${p.silent.withLaunches} of them reported other launches.` : null,
    p.item ? `This is about ${p.item}; the same sentence also promised other things, judged separately.` : null,
    p.sameProgram ? `The same program was described ${p.sameProgram + 1} ways; judged once.` : null,
  ].filter(Boolean).join(" ");
  if (p.chain?.length > 1 && !["too-early", "cant-verify"].includes(p.status)) {
    return `Judged against the last guidance before the period ended (${shortMonth(p.dateMade)}).${extra ? ` ${extra}` : ""}`;
  }
  if (extra && !["too-early", "cant-verify"].includes(p.status)) return extra;
  if (p.status === "too-early") return "Results for this period haven't been reported yet.";
  if (p.status === "cant-verify") return p.note || (p.evidence?.length ? "Later filings mention it but don't say clearly whether it happened." : "Later filings don't say what happened.");
  return null;
}
