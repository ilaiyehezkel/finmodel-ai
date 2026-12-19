// Moat section: evidence from 10-K filings (pure functions; fetching, AI
// calls and caching live in ./moatStore.js).
//
// Same setup as the promise tracker:
//   1. Business, Risk Factors and MD&A from the latest 10-K, split into
//      sentences; a broad keyword screen in code drops sentences on other
//      topics.
//   2. Haiku (task moat-filter) keeps sentences with concrete evidence.
//   3. Sonnet (task moat-extract) sorts them by moat type, for or against,
//      with a word-for-word quote.
//   4. Every quote is checked word for word in code; anything else is dropped.
//   4b. Haiku (task moat-verify) checks each quote on its own: does it show
//      this kind of advantage is present (for) or weakening (against)? Quotes
//      that don't (revenue growth alone, unrelated legal or tax matters) are
//      dropped and counted. Table rows are dropped in code before any AI.
//   5. The prior two 10-Ks: only sentences that are not in the latest 10-K
//      are read, to show what the company stopped saying. Each piece of
//      latest evidence is marked new or already in an earlier 10-K.

import { norm, quoteInPassage, filingText } from "./promises.js";
import { mdaSection } from "./guidance.js";
import { MOAT_TYPES, MOAT_TYPE_IDS } from "./moatContent.js";
import { hasForbiddenWords } from "./wording.js";

export const EVIDENCE_VERSION = 5;          // cache keys mev<N>:<accession>
export const SECTION_CAP = { business: 150000, risk: 150000, mdna: 200000 };
export const FILTER_BATCH = 80;
export const EXTRACT_BATCH = 60;
export const MAX_KEPT = 220;                // per filing, after the AI filter
export const SHOWN_PER_SIDE = 3;
export const MIN_QUOTE_WORDS = 8;

// ── Sections ────────────────────────────────────────────────────

// Headings on a line of their own: "ITEM 1A. RISK FACTORS". Table of
// contents lines end with a page number and references sit inside
// sentences, so neither matches.
const SEP = String.raw`\s*[.:—–-]?\s*`;
const BUSINESS_START = new RegExp(String.raw`^\s*items?\s*1${SEP}(?:and\s*2${SEP})?business(?:\s+and\s+properties)?\.?\s*$`, "gim");
const RISK_START = new RegExp(String.raw`^\s*item\s*1a${SEP}risk\s+factors\.?\s*$`, "gim");
const BUSINESS_END = /^\s*item\s*1a\b/im;
const RISK_END = /^\s*item\s*(?:1b|1c|2)\b/im;
const MDNA_START = new RegExp(String.raw`^\s*item\s*7${SEP}management[’']s\s+discussion\s+and\s+analysis\b[^\n]{0,120}$`, "gim");
const MDNA_END = /^\s*item\s*(?:7a|8)\b/im;
export const MIN_SECTIONS_CHARS = 80000;
export const WHOLE_FILING_CAP = 400000;

// The longest span from a start heading to the next end heading.
function span(text, startRe, endRe, cap) {
  let best = "";
  for (const m of text.matchAll(startRe)) {
    const rest = text.slice(m.index, m.index + cap + 2000);
    const end = rest.slice(m[0].length).search(endRe);
    const piece = end === -1 ? rest.slice(0, cap) : rest.slice(0, Math.min(end + m[0].length, cap));
    if (piece.length > best.length) best = piece;
  }
  return best;
}

export function tenKSections(full) {
  const t = String(full || "");
  const business = span(t, BUSINESS_START, BUSINESS_END, SECTION_CAP.business);
  const risk = span(t, RISK_START, RISK_END, SECTION_CAP.risk);
  // MD&A from its own "Item 7" heading; a mention of MD&A in the risk
  // factors would otherwise start it too early and cut off its end (SPGI's
  // segment review, where its rating agency registration is described).
  const own = span(t, MDNA_START, MDNA_END, SECTION_CAP.mdna);
  const md = own || mdaSection(t);
  const mdna = (own || md.length < t.length) ? md.slice(0, SECTION_CAP.mdna) : "";
  // Some 10-Ks use their own layout (Intel) or put most of this in an
  // annual report exhibit (large banks): read the whole document instead.
  if (business.length + risk.length + mdna.length < MIN_SECTIONS_CHARS) return { filing: t.slice(0, WHOLE_FILING_CAP) };
  return { business, risk, mdna };
}

// ── Sentences ───────────────────────────────────────────────────

export const MOAT_TOPIC = /\b(network|platform|ecosystem|users?|merchants?|cardholders?|members(?:hip)?|subscri\w+|switching|retention|retain\w*|renew\w*|recurring|contracts?|multi-year|long-term (?:agreements?|contracts?)|installed base|integrat\w+|patents?|trademarks?|brands?|licen[cs]\w*|franchis\w*|regulat\w+|exclusive\w*|proprietary|intellectual property|scale|largest|leading|leader|market share|share of|low[- ]cost|lowest|cost advantage|efficien\w+|purchasing power|volume|competi\w+|compete|rivals?|pricing|prices?|discount\w*|commodit\w+|customer concentration|largest customers?|percent of (?:our )?(?:net )?(?:revenues?|sales)|% of (?:our )?(?:net )?(?:revenues?|sales)|expir\w+|generic|biosimilar|right[- ]of[- ]way|route miles|barriers?|new entrants?|substitut\w+|antitrust|loyal\w*|churn|backlog|exclusivity|monopol\w+|duplicat\w+|infrastructure|distribution|liquid\w*|open interest|participants?|traders?|most active|average daily volume|record (?:volume|trading)|benchmark\w*|mission[- ]critical|implement\w*|embedded|workflows?|automatic\w*[- ]renew\w*|auto[- ]renew\w*|conversion|approv\w+|territor\w+|pipelines?|rail\w*|towers?|sole|only (?:provider|operator|exchange)|duopol\w*|concession\w*|unit costs?|per unit|reserves|locations?|servic(?:ing|ed) (?:loans?|portfolio)|loans? (?:serviced|originated)|rat\w+ agenc\w*|NRSROs?|nationally recognized|statistical rat\w+|registered (?:with|as)|designated (?:as|contract)|index(?:es)?|indices|S&P 500|recogni[sz]ed|iconic|trusted|reputation|well[- ]known|famous)\b/i;

// A row from a financial table rather than a sentence: several figures and
// few words ("Merchant processing volume (in billions)(b) $ 2,408 $ 2,158").
export function isTableRow(text) {
  const t = String(text || "");
  // A long dash stands for zero in a table ("6,209 — $ 6,209").
  const figures = (t.match(/\(?\$?\s?\d[\d,]*(?:\.\d+)?%?\)?|\s[—–]\s/g) || []).length;
  const words = (t.match(/\b[a-z]{3,}\b/g) || []).length;
  if (/\$\s?\(?[\d,.]+\)?\s+\$\s?\(?[\d,.]+/.test(t)) return true;
  if (/\(in (?:millions|billions|thousands)[^)]*\)/i.test(t) && figures >= 2) return true;
  if (figures >= 3 && words < figures * 1.5) return true;
  // Highlight lines without a verb: "Average deposits down 1%; client investment assets up 17%".
  return figures >= 2 && /;/.test(t) && !/\b(?:is|are|was|were|has|have|had|will|we|our)\b/i.test(t);
}

export function splitSentences(text, counts = null) {
  const out = [];
  for (const line of String(text || "").split(/\n+/)) {
    const l = line.trim();
    if (l.length < 50 || !/[a-z]/.test(l)) continue;
    for (const s of l.split(/(?<=[.!?])\s+(?=[A-Z“"(])/)) {
      const x = s.trim();
      if (x.length < 50 || x.length > 1200 || !/[a-z]{3}/.test(x)) continue;
      if (isTableRow(x)) { if (counts) counts.tableRows++; continue; }
      out.push(x);
    }
  }
  return out;
}

// Sentences worth sending to the filter: { ref, section, text }. `skip`: a
// predicate for sentences to leave out (already in the latest 10-K).
export function candidateSentences(sections, { prefix = "S", skip = null } = {}) {
  const out = [];
  const seen = new Set();
  const counts = { tableRows: 0 };
  for (const [section, text] of Object.entries(sections)) {
    for (const s of splitSentences(text, counts)) {
      const k = norm(s);
      if (seen.has(k) || !MOAT_TOPIC.test(s)) continue;
      if (skip && skip(s)) continue;
      seen.add(k);
      out.push({ ref: `${prefix}${out.length + 1}`, section, text: s });
    }
  }
  out.tableRows = counts.tableRows;
  return out;
}

// A sentence or quote that also appears in another filing's text. Numbers
// are ignored, so "In 2024, … 44%" matches "In 2025, … 45%": the same
// statement with this year's figures.
const squash = (s) => norm(s).replace(/\d[\d,.]*/g, "#").replace(/\s+/g, "");
export function textIndex(full) {
  const a = squash(full);
  return (s) => a.includes(squash(s));
}

// ── Prompts ─────────────────────────────────────────────────────

const TYPE_LINES = MOAT_TYPES.map((t) => `- ${t.id} (${t.name}). Signals for it: ${t.signals}. Also for: ${t.forLooks}. Against: ${t.againstLooks}.`).join("\n");

// Companies almost never name the kind of advantage. The prompts say so.
const BY_SIGNAL = `Companies rarely write "network effects", "switching costs" or "efficient scale" in a 10-K. Judge each sentence by its signal and file it under the kind that signal points to, even when the label never appears. For example: "our markets offer deep liquidity" or a record trading volume in its own futures is a network effects signal for an exchange; "our software is built into lenders' daily operations" or "contracts automatically renew" is a switching costs signal; an exclusive index license is an intangible assets signal.

Brands, indexes and regulated status are intangible assets evidence when the sentence names them: a famous brand and how widely it is used, recognized or licensed ("our brand is globally recognized", payments made under the brand, license fees for the brand); a benchmark index the company owns or licenses (the S&P 500, the Nasdaq-100); a registration or license few firms hold (a credit rating agency registered with the SEC as an NRSRO, a designated contract market). A registration or license on its own is intangible assets evidence only. It is efficient scale evidence only when the sentence says how few firms serve the market (a number of firms, "only", "few", a duopoly).

Not evidence of this company's advantage:
- accounting entries: balance sheet amounts, carrying values, intangible assets with indefinite lives, amortization, impairment tests, liabilities recorded for contracts. They show what the books say, not why customers stay;
- an advantage that belongs to someone else: a third party, a utility shared by the whole industry or a body every competitor uses (for example "OCC is the sole clearing provider for U.S. listed options" describes the industry's clearinghouse, not the exchange);
- for switching costs, anything that doesn't show leaving is costly, slow or risky. A share of volume or revenue from members, a channel or a platform ("85% of volume comes from members", "93% of volume trades electronically") says where business comes from, not that it's hard to leave.`;

export const FILTER_SYSTEM = `You screen sentences from a company's annual report (10-K) for an investor studying whether the company has a durable competitive advantage.

Keep a sentence only if it gives concrete evidence for or against one of these:
${TYPE_LINES}

${BY_SIGNAL}

Concrete means it states something specific about this company: a number (retention rate, market share, trading volume or open interest, contract length, number of users, participants or sites, patent expiry year, share of revenue from one customer), a named fact (a product, a patent, license, exclusive agreement, competitor, regulation), or a clear statement about its position (largest network, deepest liquidity, lowest-cost producer, software built into customers' operations, customers rarely leave).
Drop: generic boilerplate that could appear in any company's filing ("we face competition", "our results may fluctuate"), accounting policy, legal and governance text, forward-looking-statement disclaimers, and anything unrelated.

Reply with JSON: {"keep": ["S3", "S17", ...]} listing the ids of the sentences to keep. Keep at most 40 per batch; when in doubt, prefer sentences with numbers.`;

export const filterInput = (batch) => batch.map((s) => `${s.ref}: ${s.text}`).join("\n");

export const EXTRACT_SYSTEM = `You sort evidence from a company's annual report (10-K) for an investor judging whether the company has a durable competitive advantage. You collect evidence; you never decide whether the company has an advantage.

The five kinds of advantage:
${TYPE_LINES}

${BY_SIGNAL}

For each sentence that is concrete evidence, write one item:
- ref: the sentence id.
- quote: copied word for word from that sentence, at least 8 words, no ellipses, no changes. It may be the whole sentence or the part that carries the evidence.
- type: one of network, switching, intangible, cost, scale. Pick the one it bears on most; a sentence can give two items only if it clearly bears on two types.
- side: "for" if it supports that kind of advantage, "against" if it points to a weakness, threat or limit.
- point: at most 14 words saying what the quote shows, as a plain fact ("About 95% of revenue is recurring", "Key patents expire in 2028"). No judgments: never say the company has or lacks an advantage, never use words like strong, weak, wide or narrow about it, never recommend anything.
- specific: true if the quote has a number or a named fact (a named brand, index, license or registration counts); false if it's a general statement.

Skip boilerplate risk language that any company would write, and sentences that are not evidence. Reply with JSON: {"items": [...]}.`;

// The search for one segment: every candidate sentence of the latest 10-K
// is screened again for evidence about that segment alone, so a segment
// with 10% or more of revenue isn't left out because others fill the
// general screen.
export const SEGMENT_SEARCH_VERSION = 1;
export const SEGMENT_KEPT = 40;
export const segmentFilterSystem = (seg, all) => `You screen sentences from a company's annual report (10-K) for an investor studying whether the company has a durable competitive advantage.

The company's business segments: ${all.join("; ")}. Look only for the ${seg} segment: its products, services, customers and markets.

Keep a sentence only if it is about the ${seg} segment and gives concrete evidence for or against one of these:
${TYPE_LINES}

${BY_SIGNAL}

Concrete means a number, a named fact or a clear statement about this segment's position. Threats count: a rival, a rule, a lawsuit or customers leaving that affect this segment. Drop sentences about other segments, boilerplate, accounting and anything unrelated.

Reply with JSON: {"keep": ["S3", "S17", ...]} listing the ids to keep, at most 25 per batch.`;

// Segment search items merged into the latest 10-K's items. A quote already
// there is tagged with the segment; new ones are added.
export function mergeSegmentItems(items, bySegment) {
  const out = (items || []).map((it) => ({ ...it, segments: [...(it.segments || [])] }));
  const key = (it) => `${it.type}|${it.side}|${norm(it.quote)}`;
  const byKey = new Map(out.map((it) => [key(it), it]));
  for (const [seg, found] of Object.entries(bySegment || {})) {
    for (const it of found || []) {
      for (const o of out) if (norm(o.quote) === norm(it.quote) && !o.segments.includes(seg)) o.segments.push(seg);
      if (byKey.has(key(it))) continue;
      const add = { ...it, segments: [seg] };
      byKey.set(key(add), add);
      out.push(add);
    }
  }
  return out;
}

export const extractInput = (batch, label) => `Filing: ${label}\n\n${batch.map((s) => `${s.ref} [${s.section}]: ${s.text}`).join("\n")}`;

export const VERIFY_SYSTEM = `You check evidence an investor will read about whether a company has a durable competitive advantage. Each item has a kind of advantage, a side and a quote from the company's annual report.

The kinds:
${TYPE_LINES}

Keep an item only if the quote, read on its own, shows a signal that this kind of advantage is present or strengthening (side "for") or weakening, threatened or limited (side "against"). The quote doesn't need to name the kind of advantage: companies rarely do.
Drop it when:
- it only reports results or growth (revenue, sales or earnings up or down) without tying them to this kind of advantage. Exception: for network effects, the company's own trading volume, liquidity, open interest, market share or number of users or participants is evidence, because more activity draws more users;
- it is about something else: taxes, lawsuits or court rulings unrelated to the advantage, accounting, financing, executive pay, general economic conditions;
- it fits a different kind of advantage much better than the one given;
- it is a table row, a heading or a fragment;
- it is an accounting entry: a balance sheet amount, a carrying value, intangible assets with indefinite lives, amortization, impairment, liabilities recorded for contracts;
- the advantage belongs to someone else: a third party, a utility shared by the whole industry or a body every competitor uses (for example "OCC is the sole clearing provider for U.S. listed options");
- for switching costs: it doesn't show that leaving is costly, slow or risky. A share of volume or revenue from members, a channel or a platform ("85% of volume comes from members") is not enough.
Keep named brands, benchmark indexes and registrations few firms hold (an NRSRO credit rating agency) as intangible assets evidence, and count a licensed or registered market as efficient scale evidence only when the quote says how few firms serve it.

Reply with JSON: {"results": [{"id": "E1", "keep": true}, ...]} with one entry per item.`;

export const verifyInput = (items) => items.map((it, i) => `E${i + 1} [${MOAT_TYPES.find((t) => t.id === it.type)?.name}, ${it.side}]: ${it.quote}`).join("\n");

// Items the check kept. Items it didn't answer for are kept.
export function applyVerify(items, json) {
  const drop = new Set((json?.results || []).filter((r) => r && r.keep === false).map((r) => String(r.id)));
  return items.filter((_, i) => !drop.has(`E${i + 1}`));
}

const schema = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
export const FILTER_SCHEMA = schema({ keep: { type: "array", items: { type: "string" } } });
export const VERIFY_SCHEMA = schema({ results: { type: "array", items: schema({ id: { type: "string" }, keep: { type: "boolean" } }) } });
export const EXTRACT_SCHEMA = schema({
  items: {
    type: "array",
    items: schema({
      ref: { type: "string" },
      quote: { type: "string" },
      type: { type: "string", enum: MOAT_TYPE_IDS },
      side: { type: "string", enum: ["for", "against"] },
      point: { type: "string" },
      specific: { type: "boolean" },
    }),
  },
});

// ── Checks ──────────────────────────────────────────────────────

const cleanQuote = (q) => String(q || "").trim().replace(/^["“]+|["”]+$/g, "");

// Items whose quote is word for word in the sentence they cite; others
// dropped. The AI's short point is kept only if it passes the wording rules.
export function validItems(json, sentences) {
  const byRef = new Map(sentences.map((s) => [s.ref, s]));
  const out = [];
  const seen = new Set();
  for (const it of Array.isArray(json?.items) ? json.items : []) {
    const s = byRef.get(String(it?.ref || ""));
    const quote = cleanQuote(it?.quote);
    if (!s || !MOAT_TYPE_IDS.includes(it?.type) || !["for", "against"].includes(it?.side)) continue;
    if (quote.split(/\s+/).length < MIN_QUOTE_WORDS || !quoteInPassage(quote, s.text) || isTableRow(quote)) continue;
    const key = `${it.type}|${it.side}|${norm(quote)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let point = String(it.point || "").trim().slice(0, 160);
    if (!point || hasForbiddenWords(point)) point = null;
    out.push({ type: it.type, side: it.side, quote, point, specific: !!it.specific, section: s.section, sentence: s.text });
  }
  return out;
}

export function itemsPass(json, sentences) {
  const total = Array.isArray(json?.items) ? json.items.length : -1;
  if (total < 0) return false;
  return total === 0 || validItems(json, sentences).length / total >= 0.8;
}

// ── Putting filings together ────────────────────────────────────

// filings: newest first, each { accession, filed, fiscalYear, url, items,
// full? }. Latest items are marked "new" or "repeated" (sinceYear: the
// oldest 10-K read that has the quote); older filings contribute only items
// whose quote is gone from the latest 10-K ("dropped").
export function combineEvidence(filings, { inFiling = [] } = {}) {
  filings = filings.map((f) => ({ ...f, items: (f.items || []).filter((it) => !growthOnly(it.quote) && !accountingEntry(it.quote) && !scaleWithoutCount(it)) }));
  const [latest, ...older] = filings;
  if (!latest) return [];
  const out = [];
  const src = (f) => ({ accession: f.accession, filed: f.filed, fiscalYear: f.fiscalYear, url: f.url });
  for (const it of latest.items || []) {
    let since = null;
    older.forEach((f, i) => { if (inFiling[i + 1]?.(it.quote)) since = f.fiscalYear; });
    out.push({ ...it, ...src(latest), change: since ? "repeated" : older.length ? "new" : null, sinceYear: since });
  }
  const seen = new Set(out.map((x) => norm(x.quote)));
  for (const f of older) {
    for (const it of f.items || []) {
      const k = norm(it.quote);
      if (seen.has(k) || inFiling[0]?.(it.quote)) continue;
      seen.add(k);
      out.push({ ...it, ...src(f), change: "dropped" });
    }
  }
  return out.map((x, i) => ({ id: `e${i + 1}`, ...x }));
}

// Order within one side: specific first, then newest filing, then items
// new in the latest 10-K.
const changeRank = { new: 0, repeated: 1, null: 1, dropped: 2 };
export function rankItems(items) {
  return [...items].sort((a, b) => (b.specific - a.specific) || (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0) || (changeRank[a.change] - changeRank[b.change]));
}

// { network: { for: [...], against: [...] }, ... }
// Growth in subscribers, users, customers, volume or sales on its own isn't
// evidence of an advantage: kept only when the quote also speaks of
// retention, renewal, contracts or switching.
const GROWTH_FIGURE = /\b(subscri\w*|users?|members(?:hip)?|customers?|accounts?|volumes?|transactions?|revenues?|sales|shipments|units)\b[^.;]{0,80}\b(gr[eo]w\w*|increas\w*|rose|up \d|added|expan\w*)|\b(gr[eo]w\w*|increas\w*|rise|up)\b[^.;]{0,60}\b(subscri\w*|users?|members(?:hip)?|customers?|accounts?|volumes?|transactions?|revenues?|sales)\b/i;
const STICKY = /\b(retention|retain\w*|renew\w*|churn|contract\w*|agreements?|switch\w*|lock\w*|multi-year|long-term|loyal\w*|commitments?|recurring|integrat\w*|install\w* base|migrat\w*)\b/i;
// Marketplace signals: volume and liquidity in its own markets are network
// evidence, so they're kept even when they report growth.
const MARKETPLACE = /\b(network effects?|liquid\w*|open interest|market share|share of (?:trading|volume|the market)|largest|leading|most active|record (?:average daily )?(?:volume|trading)|participants?)\b/i;
// Reported growth: a figure, or a past-tense verb ("grew", "increased").
const REPORTED = /\d|\b(grew|increased|rose|expanded|added)\b/i;
export const growthOnly = (quote) => {
  const q = String(quote || "");
  return GROWTH_FIGURE.test(q) && REPORTED.test(q) && !STICKY.test(q) && !MARKETPLACE.test(q);
};

// Balance sheet amounts and other accounting entries show what the books
// say, not why customers stay ("Exchange registrations, licenses and
// contracts with indefinite lives 6,209", "liabilities recorded on the
// consolidated balance sheet related to client incentive contracts").
const ACCOUNTING = /\b(?:indefinite[- ]lived|indefinite (?:useful )?lives|carrying (?:value|amount)s?|balance sheets?|accumulated amortization|amortiz\w+|impairment|goodwill|(?:intangible assets|liabilities)(?:,)? net|recorded (?:on|in) (?:the|our) consolidated|book value)\b/i;
// A registration or license is efficient scale evidence only when the quote
// says how few firms serve the market; physical networks (rail, pipelines,
// towers, territories) don't need a count.
const LICENSED = /\b(?:regist\w+|licen[cs]\w*|authori[sz]\w+|designated|NRSROs?|approv\w+|permit\w*|charter\w*)\b/i;
const FEW_FIRMS = /\b(?:only|sole|few|fewer|handful|small number|limited number|duopol\w*|oligopol\w*|monopol\w*|one of (?:two|three|four|five|six|\d+))\b|\b(?:two|three|four|five|six|\d+) (?:\w+ ){0,2}(?:firms|companies|players|providers|competitors|agencies|exchanges|operators|carriers|railroads|networks)\b/i;
export const scaleWithoutCount = (it) => it?.type === "scale" && it?.side === "for" && LICENSED.test(String(it.quote || "")) && !FEW_FIRMS.test(String(it.quote || ""));

export const accountingEntry = (quote) => ACCOUNTING.test(String(quote || "")) || isTableRow(quote);

export function byType(items) {
  const out = Object.fromEntries(MOAT_TYPE_IDS.map((id) => [id, { for: [], against: [] }]));
  for (const it of items || []) if (!growthOnly(it.quote) && !accountingEntry(it.quote) && !scaleWithoutCount(it)) out[it.type]?.[it.side]?.push(it);
  for (const id of MOAT_TYPE_IDS) for (const side of ["for", "against"]) out[id][side] = rankItems(out[id][side]);
  return out;
}

export function changeText(it) {
  if (it.change === "new") return "New in the latest 10-K";
  if (it.change === "repeated") return `Also in the fiscal ${it.sinceYear} 10-K`;
  if (it.change === "dropped") return "Not repeated in the latest 10-K";
  return null;
}

export { filingText };
