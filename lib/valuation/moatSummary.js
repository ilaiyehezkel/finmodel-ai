// The top of the Moat page, written from quotes already extracted from the
// 10-Ks (pure functions; the AI call lives in ./moatStore.js).
//
// One Sonnet call (task moat-summary) gets the evidence items and writes:
//   - for each kind of advantage with real, specific evidence for it: one or
//     two plain sentences naming where the advantage could come from;
//   - the strongest two or three specific threats;
//   - the ids of "against" items that are only generic statements about
//     competition (a list of rivals, "we face intense competition") and
//     name no specific threat. Those aren't shown as evidence against.
// Every sentence must cite the ids of the quotes it is written from, and
// those quotes must be of the same kind and side. Code drops any sentence
// that doesn't, or that breaks the wording rules. Kinds left without a
// sentence are listed as "No clear sign of".

import { MOAT_TYPES, MOAT_TYPE_IDS } from "./moatContent.js";
import { hasForbiddenWords } from "./wording.js";
import { styleProblem } from "../writing.js";
import { segmentLines } from "./segments.js";

export const SUMMARY_VERSION = 5;
export const MAX_SENTENCES_PER_TYPE = 3;
// Ranking by revenue: a sentence's weight is the share of revenue in the
// parts of the business it touches (from the 10-K's segment and product
// revenue), times how much of those parts it reaches. Below MIN_WEIGHT it's
// dropped (ICE's Australian Market License touches a sliver of one line).
// A sentence that names no part of the business from the list ranks after
// every sentence that does, whatever its reach.
export const REACH = { all: 1, most: 0.6, some: 0.3, small: 0.05 };
export const MIN_WEIGHT = 0.03;
export const MAX_THREATS = 3;
export const MAX_SENTENCE_CHARS = 260;
export const MAX_ITEMS_SENT = 140;
export const QUOTE_CHARS_SENT = 420;

const TYPE_LINES = MOAT_TYPES.map((t) => `- ${t.id} (${t.name}): ${t.plain}`).join("\n");

export const SUMMARY_SYSTEM = `You write the top of a page that helps a beginner investor see where a company's competitive advantage could come from. The reader is a smart 15-year-old who has never invested.

You get evidence items quoted word for word from the company's annual reports (10-K). Each item has an id, a kind of advantage, a side ("for" or "against"), whether it is specific (has a number or a named fact), a short point and the quote.

The kinds of advantage:
${TYPE_LINES}

Write three things.

1. advantages: for each kind with real evidence for it, one to three sentences, most important first, that name the specific source of the advantage for this company: what it owns, runs or does that others can't easily copy, and why that keeps customers. Example for an exchange operator: "ICE runs the main exchanges for Brent crude and other futures, and traders go where other traders already are." Each sentence says both what it is and why it helps: why customers stay, or why a rival would find it hard to copy. Only write a kind if its "for" quotes name something specific to this company and show how it keeps customers or rivals out. Skip a kind when its only evidence is general ("we have a strong brand" with no name or reach, "we are a leader", "we have operated for 50 years").
A named brand counts when the quotes show how widely it is used, recognized or licensed (Visa: the brand is globally recognized and carried on hundreds of billions of payments). A benchmark index the company owns or licenses (the S&P 500) and a registration few firms hold (a credit rating agency registered with the SEC as an NRSRO) count as intangible assets. A market served by only a few licensed or registered firms, such as credit ratings, counts as efficient scale; say only what the quotes say about how many firms there are.
Never write from: balance sheet or other accounting amounts (they show what the books say, not why customers stay); an advantage that belongs to someone else, such as a clearinghouse the whole industry shares; for switching costs, anything that doesn't show leaving is costly, slow or risky (a share of volume from members is not enough).

2. threats: the two or three strongest specific threats from the "against" items, one sentence each, saying what could happen and why it matters. A threat is something specific happening or proposed: a rival launching a competing product, a rival cutting prices, a patent expiring, a new rule or court ruling, a big customer leaving, powerful buyers or store brands pushing prices down. Naming competitors is not enough on its own. Skip generic risk language.

For every advantage and threat sentence, also say which parts of the business it touches:
- parts: names copied exactly from the "Revenue by part of the business" list (segments or product lines), or ["Whole company"] when it touches everything, or [] when there is no list. Pick the narrowest parts that fit.
- reach: how much of those parts it touches: "all", "most", "some", or "small" (a single license, one small country, one minor product inside a part).
Write about what matters most to the company's revenue. Leave out evidence that only touches a small corner of the business.

3. generic: the ids of "against" items that only list competitors or say the company faces competition, without saying what a rival is doing or what is changing.

Rules for every sentence:
- Use only facts in the quotes you cite. The "why it helps" part may only follow from the quote or from how that kind of advantage works; never add facts the quotes don't state. Cite the ids in "quotes". Advantages cite "for" items of that kind; threats cite "against" items.
- Plain words. Short sentences, one idea each. If a word would need looking up (tokenized, interchange, ETP, clearing), use a simpler one or explain it in the same sentence.
- Say what the company does in everyday terms. Name products, places and rivals when the quotes do.
- Don't judge: never say the company has or lacks an advantage or a moat, never call it strong, weak, wide or narrow, never recommend anything about the stock.
- No long dashes. No hype. Don't use the words additionally, crucial, robust, leverage, delve, landscape, comprehensive, seamless. Don't write "not X but Y".

Reply with JSON only.`;

const one = (s) => String(s || "").replace(/\s+/g, " ").trim();

// The items sent: "for" items first within each kind, specific first.
// segments: segmentRevenue() from ./segments.js, or null.
export function summaryInput(items, name, segments = null) {
  const sorted = [...(items || [])].sort((a, b) => (a.side === b.side ? 0 : a.side === "for" ? -1 : 1) || (b.specific - a.specific));
  const lines = sorted.slice(0, MAX_ITEMS_SENT).map((it) => `${it.id} [${it.type}, ${it.side}, ${it.specific ? "specific" : "general"}] ${it.point ? `${one(it.point)} | ` : ""}"${one(it.quote).slice(0, QUOTE_CHARS_SENT)}"`);
  const seg = segmentLines(segments);
  const revenue = seg.length ? `Revenue by part of the business (latest 10-K):\n${seg.join("\n")}` : "Revenue by part of the business: not available.";
  return `Company: ${name}\n\n${revenue}\n\nEvidence:\n${lines.join("\n")}`;
}

// The share of revenue a sentence touches, from the parts it names.
// No breakdown (or "Whole company"): 1. Parts not in the list are ignored;
// none left means the AI named nothing usable, so it counts as "some".
// named: the sentence names a part from the list, or the whole company.
// With no list at all, nothing can be named and reach alone orders them.
export function revenueWeight(s, segments) {
  const reach = REACH[s?.reach] ?? REACH.some;
  const parts = Array.isArray(s?.parts) ? s.parts.map(String) : [];
  const all = [...(segments?.segments || []), ...(segments?.products || [])];
  if (!all.length) return { weight: reach, share: 1, parts: [], named: true };
  if (parts.some((p) => /^whole company$/i.test(p.trim()))) return { weight: reach, share: 1, parts: [], named: true };
  const found = [];
  for (const p of parts) {
    const hit = all.find((x) => x.name.toLowerCase() === p.trim().toLowerCase());
    if (hit && !found.includes(hit)) found.push(hit);
  }
  if (!found.length) return { weight: REACH.some, share: null, parts: [], named: false };
  // The AI is asked for the narrowest parts, so they're added up (capped at
  // all of revenue). Names that match twice (a segment and a product line
  // with the same name) count once.
  const share = Math.min(1, found.reduce((t, x) => t + x.share, 0));
  return { weight: share * reach, share, parts: found.map((x) => ({ name: x.name, share: x.share })), named: true };
}

const schema = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const sentence = schema({ text: { type: "string" }, quotes: { type: "array", items: { type: "string" } }, parts: { type: "array", items: { type: "string" } }, reach: { type: "string", enum: Object.keys(REACH) } });
export const SUMMARY_SCHEMA = schema({
  advantages: { type: "array", items: schema({ type: { type: "string", enum: MOAT_TYPE_IDS }, sentences: { type: "array", items: sentence } }) },
  threats: { type: "array", items: sentence },
  generic: { type: "array", items: { type: "string" } },
});

// A sentence the page may show: plain text within the rules, citing quotes
// that exist and fit (test(item) says which items fit).
function cleanSentence(s, byId, fits, segments) {
  const text = one(s?.text);
  if (!text || text.length > MAX_SENTENCE_CHARS || text.split(" ").length < 5) return null;
  if (hasForbiddenWords(text) || styleProblem(text)) return null;
  const quotes = [...new Set((Array.isArray(s?.quotes) ? s.quotes : []).map(String))].filter((id) => byId.has(id) && fits(byId.get(id)));
  if (!quotes.length) return null;
  const w = revenueWeight(s, segments);
  return { text: /[.!?]$/.test(text) ? text : `${text}.`, quotes, weight: w.weight, share: w.share, parts: w.parts, reach: s?.reach || null, named: w.named };
}

// Sentences that name a part of the business first, then by weight.
const byRevenue = (a, b) => (b.named !== false) - (a.named !== false) || b.weight - a.weight;

// The checked summary: { version, advantages: [{type, sentences}], threats,
// generic, noSign: [type ids], dropped }.
export function validSummary(json, items, segments = null) {
  const byId = new Map((items || []).map((it) => [it.id, it]));
  const generic = new Set((Array.isArray(json?.generic) ? json.generic : []).map(String).filter((id) => byId.get(id)?.side === "against"));
  let dropped = 0;
  let small = 0;
  const advantages = [];
  for (const id of MOAT_TYPE_IDS) {
    const entry = (Array.isArray(json?.advantages) ? json.advantages : []).find((a) => a?.type === id);
    let sentences = [];
    for (const s of entry?.sentences || []) {
      const c = cleanSentence(s, byId, (it) => it.type === id && it.side === "for", segments);
      if (!c) { dropped++; continue; }
      if (c.weight < MIN_WEIGHT) { small++; continue; }
      sentences.push(c);
    }
    sentences = sentences.sort(byRevenue).slice(0, MAX_SENTENCES_PER_TYPE);
    if (sentences.length) advantages.push({ type: id, sentences, weight: sentences[0].weight, named: sentences[0].named });
  }
  // Kinds in order of the revenue their top sentence touches.
  advantages.sort(byRevenue);
  let threats = [];
  for (const s of Array.isArray(json?.threats) ? json.threats : []) {
    const c = cleanSentence(s, byId, (it) => it.side === "against" && !generic.has(it.id), segments);
    if (!c) { dropped++; continue; }
    if (c.weight < MIN_WEIGHT) { small++; continue; }
    threats.push({ ...c, types: [...new Set(c.quotes.map((q) => byId.get(q).type))] });
  }
  threats = threats.sort(byRevenue).slice(0, MAX_THREATS);
  const have = new Set(advantages.map((a) => a.type));
  return { version: SUMMARY_VERSION, advantages, threats, generic: [...generic], noSign: MOAT_TYPE_IDS.filter((id) => !have.has(id)), dropped, small, ranked: !!segmentLines(segments).length };
}

// The check aiCall uses to retry an unusable answer: something must survive
// when there is evidence to write from.
export function summaryPasses(json, items, segments = null) {
  if (!json || !Array.isArray(json.advantages) || !Array.isArray(json.threats)) return false;
  const s = validSummary(json, items, segments);
  const wrote = json.advantages.reduce((t, a) => t + (a?.sentences?.length || 0), 0) + json.threats.length;
  return wrote === 0 || s.dropped / wrote <= 0.5;
}

// Rough cost: input chars and output tokens for one call.
export const SUMMARY_ESTIMATE = { charsPerToken: 3.8, systemTokens: 900, outTokens: 900 };
export function summaryTokens(items, name = "") {
  return { input: SUMMARY_ESTIMATE.systemTokens + Math.ceil(summaryInput(items, name).length / SUMMARY_ESTIMATE.charsPerToken), output: SUMMARY_ESTIMATE.outTokens };
}

// For the page: the stored summary, or one built in code from the quotes
// when there's none (an older read, or the summary call failed): each kind's
// strongest specific "for" point, and the strongest specific "against"
// points. Threats come from the quotes too when the summary found none.
// ranked: byType(items) from ./moatEvidence.js.
export function pageSummary(summary, items, ranked) {
  const byId = new Map((items || []).map((it) => [it.id, it]));
  const line = (it) => ({ text: it.point ? (/[.!?]$/.test(it.point) ? it.point : `${it.point}.`) : null, quotes: [it.id] });
  const generic = new Set(summary?.generic || []);
  const specificAgainst = () => MOAT_TYPE_IDS.flatMap((id) => (ranked[id]?.against || []).filter((it) => it.specific && !generic.has(it.id) && it.point))
    .sort((a, b) => (a.change === "dropped") - (b.change === "dropped"))
    .slice(0, MAX_THREATS).map((it) => ({ ...line(it), types: [it.type] }));
  if (summary && summary.version) {
    const valid = (s) => s.quotes.every((q) => byId.has(q));
    const advantages = summary.advantages.map((a) => ({ ...a, sentences: a.sentences.filter(valid) })).filter((a) => a.sentences.length);
    const threats = summary.threats.filter(valid);
    const have = new Set(advantages.map((a) => a.type));
    return { advantages, threats: threats.length ? threats : specificAgainst(), generic, noSign: MOAT_TYPE_IDS.filter((id) => !have.has(id)), written: true };
  }
  const advantages = MOAT_TYPE_IDS
    .map((id) => ({ type: id, sentences: (ranked[id]?.for || []).filter((it) => it.specific && it.point).slice(0, MAX_SENTENCES_PER_TYPE).map(line) }))
    .filter((a) => a.sentences.length);
  const have = new Set(advantages.map((a) => a.type));
  return { advantages, threats: specificAgainst(), generic, noSign: MOAT_TYPE_IDS.filter((id) => !have.has(id)), written: false };
}
