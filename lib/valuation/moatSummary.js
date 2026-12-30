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
import { joinedName } from "../market/splitNames.js";

export const SUMMARY_VERSION = 7;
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

An item marked "older report" is gone from the latest 10-K and may no longer be true. Never write an advantage or a threat from it; it only counts for the generic list.

Write three things.

1. advantages: for each kind with real evidence for it, one to three sentences, most important first, that name the specific source of the advantage for this company: what it owns, runs or does that others can't easily copy, and why that keeps customers. Example for an exchange operator: "ICE runs the main exchanges for Brent crude and other futures, and traders go where other traders already are." Each sentence says both what it is and why it helps: why customers stay, or why a rival would find it hard to copy. Only write a kind if its "for" quotes name something specific to this company and show how it keeps customers or rivals out. Skip a kind when its only evidence is general ("we have a strong brand" with no name or reach, "we are a leader", "we have operated for 50 years").
A named brand counts when the quotes show how widely it is used, recognized or licensed (Visa: the brand is globally recognized and carried on hundreds of billions of payments). A benchmark index the company owns or licenses (the S&P 500) and a registration few firms hold (a credit rating agency registered with the SEC as an NRSRO) count as intangible assets. Efficient scale from a licensed or registered market counts only when the quotes say how few firms serve it (a number of firms, "only", "few", a duopoly). A registration on its own is intangible assets, not efficient scale.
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

// ── Grounding: claims of size, rank or count must be in the quotes ──
//
// A sentence that says "only", "few", "small group", "largest", "leading",
// "most", or gives a number, must find the same kind of claim in the quotes
// it cites. SPGI's quote says it is registered as an NRSRO; "only a small
// group of firms" was the AI's addition. Unsupported sentences are sent
// back once to be rewritten to match their quotes, then dropped if they
// still don't match.
const CLAIMS = [
  { name: "scarcity", says: /\b(?:only|sole(?:ly)?|few|fewer|small (?:group|number|club|set)|handful|limited number|one of (?:a|the) (?:few|only))\b/i, backed: /\b(?:only|sole(?:ly)?|few|fewer|small (?:group|number)|handful|limited number|exclusiv\w*|duopol\w*|monopol\w*)\b/i },
  { name: "rank", says: /\b(?:largest|biggest|leading|leader|top|dominant|number one|no\. ?1|#1)\b/i, backed: /\b(?:largest|biggest|leading|leader|top|dominant|number one|#1|flagship|most)\b/i },
  // Ownership and exclusivity: "owns" needs the quote to say owned or
  // proprietary (SPGI's quote says Indices administers the S&P ASX 200).
  { name: "ownership", says: /\b(?:owns|owned|owner|ownership)\b/i, backed: /\b(?:own(?:s|ed|er|ership)?|proprietary)\b/i },
  { name: "exclusivity", says: /\bexclusiv\w*/i, backed: /\bexclusiv\w*/i },
  { name: "sole provider", says: /\b(?:sole|only (?:provider|operator|exchange|venue|source|supplier|company|firm))\b/i, backed: /\b(?:sole|only|exclusiv\w*|monopol\w*)\b/i },
  { name: "control", says: /\b(?:controls?|controlled|controlling)\b/i, backed: /\b(?:control\w*|own(?:s|ed|ership)?)\b/i },
  { name: "most", says: /\b(?:most|majority|nearly all|almost all)\b/i, backed: /\b(?:most|majority|all|largest|\d+(?:\.\d+)?\s?%)/i },
];
const WORD_NUMBERS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, hundred: 100, thousand: 1000 };
const ORDINALS = { 2: "second", 3: "third", 4: "fourth", 5: "fifth", 6: "sixth", 7: "seventh", 8: "eighth", 9: "ninth", 10: "tenth" };
const digitsIn = (t) => (String(t).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((d) => d.replace(/,/g, "").replace(/\.0+$/, ""));

// The claims in a sentence that its quotes don't back: [] when grounded.
export function groundingProblems(text, quotes) {
  const t = String(text || "");
  const q = (quotes || []).join(" \n ");
  const problems = [];
  for (const c of CLAIMS) {
    const m = t.match(c.says);
    if (m && !c.backed.test(q)) problems.push(`"${m[0]}" (${c.name})`);
  }
  const have = new Set(digitsIn(q));
  for (const d of digitsIn(t)) if (!have.has(d)) problems.push(`the number ${d}`);
  for (const m of t.matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|hundred|thousand)\b/gi)) {
    const w = m[1].toLowerCase();
    const n = WORD_NUMBERS[w];
    const ok = new RegExp(`\\b(?:${w}|${n}${ORDINALS[n] ? `|${ORDINALS[n]}` : ""})\\b`, "i").test(q) || (n >= 100 && /\d{3}/.test(q));
    if (!ok) problems.push(`"${m[1]}" (a count)`);
  }
  return [...new Set(problems)];
}

export const GROUND_SYSTEM = `You fix sentences on a page for beginner investors. Each sentence below makes a claim of size, rank or count that the quotes it cites don't state. The problem words are listed.

Rewrite each sentence so it says only what its quotes say: remove or replace the unsupported claim, keep everything that the quotes do support, and keep it plain and short. Don't add any new fact. If nothing useful is left once the claim is removed, return an empty text for it.

Rules: plain words; no long dashes; never say the company has or lacks an advantage, never call it strong, weak, wide or narrow; never recommend anything about the stock.

Reply with JSON: {"sentences": [{"id": "G1", "text": "..."}]}.`;
export const GROUND_SCHEMA = { type: "object", properties: { sentences: { type: "array", items: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"], additionalProperties: false } } }, required: ["sentences"], additionalProperties: false };

export function groundInput(ungrounded, items) {
  const byId = new Map((items || []).map((it) => [it.id, it]));
  return ungrounded.map((u, i) => `G${i + 1}: ${u.text}\nProblem: ${u.problems.join(", ")}\nQuotes:\n${u.quotes.map((q) => `- "${one(byId.get(q)?.quote)}"`).join("\n")}`).join("\n\n");
}

// The summary JSON with the rewritten sentences put back (empty ones
// removed). Rewrites are checked again by validSummary like any sentence.
export function applyRewrites(json, ungrounded, reply) {
  const texts = new Map((reply?.sentences || []).map((r) => [String(r.id), one(r.text)]));
  const out = { ...json, advantages: (json?.advantages || []).map((a) => ({ ...a, sentences: [...(a?.sentences || [])] })), threats: [...(json?.threats || [])] };
  const remove = new Set();
  ungrounded.forEach((u, i) => {
    const t = texts.get(`G${i + 1}`);
    const list = u.where === "threats" ? out.threats : out.advantages.find((a) => a.type === u.type)?.sentences;
    if (!list?.[u.index]) return;
    if (t) list[u.index] = { ...list[u.index], text: t };
    else remove.add(list[u.index]);
  });
  out.threats = out.threats.filter((x) => !remove.has(x));
  for (const a of out.advantages) a.sentences = a.sentences.filter((x) => !remove.has(x));
  return out;
}

// The items sent: "for" items first within each kind, specific first.
// segments: segmentRevenue() from ./segments.js, or null.
export function summaryInput(items, name, segments = null) {
  const sorted = [...(items || [])].sort((a, b) => (a.side === b.side ? 0 : a.side === "for" ? -1 : 1) || (b.specific - a.specific));
  const lines = sorted.slice(0, MAX_ITEMS_SENT).map((it) => `${it.id} [${it.type}, ${it.side}, ${it.specific ? "specific" : "general"}${isOld(it) ? ", older report" : ""}${it.segments?.length ? `, segment: ${it.segments.join(" / ")}` : ""}] ${it.point ? `${one(it.point)} | ` : ""}"${one(it.quote).slice(0, QUOTE_CHARS_SENT)}"`);
  const seg = segmentLines(segments);
  const revenue = seg.length ? `Revenue by part of the business (latest 10-K):\n${seg.join("\n")}` : "Revenue by part of the business: not available.";
  const major = majorSegments(segments).map((x) => x.name);
  const cover = major.length ? `\n\nMajor segments (10% of revenue or more): ${major.join(", ")}. Write at least one advantage or threat sentence for each of them that has evidence.` : "";
  return `Company: ${name}\n\n${revenue}${cover}\n\nEvidence:\n${lines.join("\n")}`;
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
// that exist and fit (test(item) says which items fit), and claiming no size,
// rank or count its quotes don't state ({ ungrounded } when it does).
function cleanSentence(s, byId, fits, segments) {
  const text = one(s?.text);
  if (!text || text.length > MAX_SENTENCE_CHARS || text.split(" ").length < 5) return null;
  if (hasForbiddenWords(text) || styleProblem(text)) return null;
  const quotes = [...new Set((Array.isArray(s?.quotes) ? s.quotes : []).map(String))].filter((id) => byId.has(id) && fits(byId.get(id)));
  if (!quotes.length) return null;
  const problems = groundingProblems(text, quotes.map((id) => byId.get(id).quote));
  if (problems.length) return { ungrounded: true, text, quotes, problems };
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
  const ungrounded = [];
  const advantages = [];
  for (const id of MOAT_TYPE_IDS) {
    const entry = (Array.isArray(json?.advantages) ? json.advantages : []).find((a) => a?.type === id);
    let sentences = [];
    for (const [index, s] of (entry?.sentences || []).entries()) {
      const c = cleanSentence(s, byId, (it) => it.type === id && it.side === "for" && !isOld(it), segments);
      if (!c) { dropped++; continue; }
      if (c.ungrounded) { ungrounded.push({ where: "advantages", type: id, index, text: c.text, quotes: c.quotes, problems: c.problems }); continue; }
      if (c.weight < MIN_WEIGHT) { small++; continue; }
      sentences.push(c);
    }
    sentences = sentences.sort(byRevenue).slice(0, MAX_SENTENCES_PER_TYPE);
    if (sentences.length) advantages.push({ type: id, sentences, weight: sentences[0].weight, named: sentences[0].named });
  }
  // Kinds in order of the revenue their top sentence touches.
  advantages.sort(byRevenue);
  let threats = [];
  for (const [index, s] of (Array.isArray(json?.threats) ? json.threats : []).entries()) {
    const c = cleanSentence(s, byId, (it) => it.side === "against" && !isOld(it) && !generic.has(it.id), segments);
    if (!c) { dropped++; continue; }
    if (c.ungrounded) { ungrounded.push({ where: "threats", index, text: c.text, quotes: c.quotes, problems: c.problems }); continue; }
    if (c.weight < MIN_WEIGHT) { small++; continue; }
    threats.push({ ...c, types: [...new Set(c.quotes.map((q) => byId.get(q).type))] });
  }
  threats = threats.sort(byRevenue).slice(0, MAX_THREATS);
  const have = new Set(advantages.map((a) => a.type));
  return { version: SUMMARY_VERSION, advantages, threats, generic: [...generic], noSign: MOAT_TYPE_IDS.filter((id) => !have.has(id)), dropped, small, ungrounded, ranked: !!segmentLines(segments).length };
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

// Gone from the latest 10-K (combineEvidence in ./moatEvidence.js).
const isOld = (it) => it?.change === "dropped";
// With this many lines or fewer after leaving some out, the page says so.
const LITTLE = 3;

// Whether a line takes something from an old quote that the current quotes
// it cites don't say: a number, or a word of four letters or more.
const wordsOf = (t) => new Set((String(t).toLowerCase().replace(/[’']s\b/g, "").match(/\d[\d,.]*\d|\d|[a-z]{4,}/g) || []).map((w) => (/\d/.test(w) ? w.replace(/,/g, "") : w.replace(/(?:ies|es|s|ed|ing|e|y)$/, ""))));
export function leansOnOld(text, its) {
  const old = wordsOf(its.filter(isOld).map((it) => it.quote).join(" \n "));
  const now = wordsOf(its.filter((it) => !isOld(it)).map((it) => it.quote).join(" \n "));
  return [...wordsOf(text)].some((w) => old.has(w) && !now.has(w));
}

// For the page: the stored summary, or one built in code from the quotes
// when there's none (an older read, or the summary call failed): each kind's
// strongest specific "for" point, and the strongest specific "against"
// points. Threats come from the quotes too when the summary found none.
// ranked: byType(items) from ./moatEvidence.js.
export function pageSummary(summary, items, ranked) {
  const byId = new Map((items || []).map((it) => [it.id, it]));
  const line = (it) => ({ text: it.point ? (/[.!?]$/.test(it.point) ? it.point : `${it.point}.`) : null, quotes: [it.id] });
  // Only what the latest 10-K still says belongs here. A line whose quotes are
  // all gone from it may no longer be true (Microsoft's fiscal 2025 "The OpenAI
  // API is exclusive to Azure"), so it's left out; the quotes stay under "All
  // quotes" with their date. A line that takes something from an older quote
  // (Broadcom's old patent count beside a current expiry date) is replaced by
  // the note of the quote that still stands.
  let left = 0;
  const current = (list) => {
    const out = [];
    const swapped = [];
    for (const x of list) {
      const its = x.quotes.map((q) => byId.get(q));
      const now = its.filter((it) => !isOld(it));
      if (now.length === its.length) { out.push(x); continue; }
      if (!now.length) { left++; continue; }
      const quotes = now.map((it) => it.id);
      if (!leansOnOld(x.text, its)) { out.push({ ...x, quotes }); continue; }
      const it = now.find((i) => i.point && !hasForbiddenWords(i.point) && !styleProblem(i.point));
      if (it) swapped.push({ ...x, ...line(it), parts: [] }); else left++;
    }
    for (const x of swapped) if (!out.some((o) => o.text === x.text || o.quotes.includes(x.quotes[0]))) out.push(x);
    return out;
  };
  const kinds = (list) => list.map((a) => ({ ...a, sentences: current(a.sentences) })).filter((a) => a.sentences.length);
  const named = (list) => list.map((x) => (x.parts?.length ? { ...x, parts: x.parts.map((p) => ({ ...p, name: joinedName(p.name) })) } : x));
  // olderOnly: kinds an older report gave a line for and the latest doesn't.
  // That isn't the same as "no clear sign", so they're listed apart.
  const page = (before, advantages, threats, written) => {
    const have = new Set(advantages.map((a) => a.type));
    const olderOnly = before.filter((id) => !have.has(id));
    const lines = advantages.reduce((t, a) => t + a.sentences.length, 0);
    const years = (items || []).filter((it) => !isOld(it)).map((it) => it.fiscalYear).filter(Number.isFinite);
    // Quotes that point toward a kind, with no line in the summary, are a
    // sign all the same: that kind is listed apart from "no clear sign".
    const rest = MOAT_TYPE_IDS.filter((id) => !have.has(id) && !olderOnly.includes(id));
    const quotedOnly = rest.filter((id) => (items || []).some((it) => it.type === id && it.side === "for" && !isOld(it)));
    return {
      advantages: advantages.map((a) => ({ ...a, sentences: named(a.sentences) })), threats: named(threats), generic, olderOnly, quotedOnly,
      noSign: rest.filter((id) => !quotedOnly.includes(id)), written,
      left, little: left > 0 && lines + threats.length <= LITTLE, latestYear: years.length ? Math.max(...years) : null,
    };
  };
  const generic = new Set(summary?.generic || []);
  const specificAgainst = () => MOAT_TYPE_IDS.flatMap((id) => (ranked[id]?.against || []).filter((it) => it.specific && !isOld(it) && !generic.has(it.id) && it.point))
    .slice(0, MAX_THREATS).map((it) => ({ ...line(it), types: [it.type] }));
  if (summary && summary.version) {
    const valid = (s) => s.quotes.every((q) => byId.has(q));
    const before = summary.advantages.map((a) => ({ ...a, sentences: a.sentences.filter(valid) })).filter((a) => a.sentences.length);
    const advantages = kinds(before);
    const threats = current(summary.threats.filter(valid));
    return page(before.map((a) => a.type), advantages, threats.length ? threats : specificAgainst(), true);
  }
  const strongest = (id, fits) => (ranked[id]?.for || []).filter((it) => it.specific && it.point && fits(it));
  const advantages = MOAT_TYPE_IDS
    .map((id) => ({ type: id, sentences: strongest(id, (it) => !isOld(it)).slice(0, MAX_SENTENCES_PER_TYPE).map(line) }))
    .filter((a) => a.sentences.length);
  const old = MOAT_TYPE_IDS.filter((id) => strongest(id, isOld).length);
  left = old.filter((id) => !advantages.some((a) => a.type === id)).length;
  return page(old, advantages, specificAgainst(), false);
}

export const littleNote = (year) => `Not much is left here. The latest annual report${year ? ` (fiscal ${year})` : ""} says little that is specific about this. What only older reports said is left out, because it may have changed. You can read it under "All quotes", with its date.`;

// ── Coverage of major segments ──────────────────────────────────
//
// Every business segment with at least 10% of revenue gets its own search
// for evidence (./moatStore.js) and, when the summary leaves it out, its own
// summary call. Sentences written for coverage are kept even past the cap
// per kind, so a major segment can't fall off the page by ranking.
export const MAJOR_SEGMENT_SHARE = 0.10;
export const majorSegments = (segments) => ((segments?.segments || []).length >= 2 ? segments.segments.filter((x) => x.share >= MAJOR_SEGMENT_SHARE) : []);

// Whether a summary sentence touches a segment: it names it, or cites a
// quote found by that segment's search.
const touches = (x, seg, byId) => (x.parts || []).some((p) => p.name === seg) || x.quotes.some((q) => byId.get(q)?.segments?.includes(seg));
export function uncoveredSegments(summary, items, segments) {
  const byId = new Map((items || []).map((it) => [it.id, it]));
  const all = [...(summary?.advantages || []).flatMap((a) => a.sentences), ...(summary?.threats || [])];
  return majorSegments(segments).map((x) => x.name).filter((seg) => !all.some((x) => touches(x, seg, byId)) && (items || []).some((it) => it.segments?.includes(seg)));
}

export const segmentSummarySystem = (seg) => `${SUMMARY_SYSTEM}

This call is about one segment only: ${seg}. Write at most two advantage sentences and at most one threat about the ${seg} segment, from items about it. Name "${seg}" (or a product line inside it) in parts. Write nothing about other segments.`;

// The main summary with a segment's sentences added (marked coverage).
export function mergeCoverage(main, extra, seg) {
  const out = { ...main, advantages: main.advantages.map((a) => ({ ...a, sentences: [...a.sentences] })), threats: [...main.threats] };
  for (const a of extra?.advantages || []) {
    const mark = a.sentences.map((x) => ({ ...x, coverage: seg }));
    const have = out.advantages.find((b) => b.type === a.type);
    if (have) have.sentences.push(...mark); else out.advantages.push({ type: a.type, sentences: mark, weight: mark[0].weight, named: mark[0].named });
  }
  out.threats.push(...(extra?.threats || []).slice(0, 1).map((x) => ({ ...x, coverage: seg })));
  for (const a of out.advantages) {
    a.sentences.sort(byRevenue);
    const keep = a.sentences.filter((x) => x.coverage);
    a.sentences = [...a.sentences.filter((x) => !x.coverage).slice(0, MAX_SENTENCES_PER_TYPE), ...keep].sort(byRevenue);
    a.weight = a.sentences[0].weight;
    a.named = a.sentences[0].named;
  }
  out.advantages.sort(byRevenue);
  out.threats.sort(byRevenue);
  const have = new Set(out.advantages.map((a) => a.type));
  out.noSign = MOAT_TYPE_IDS.filter((id) => !have.has(id));
  out.covered = [...(main.covered || []), seg];
  return out;
}
