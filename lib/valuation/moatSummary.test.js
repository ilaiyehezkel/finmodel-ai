import { test } from "node:test";
import assert from "node:assert/strict";
import { validSummary, summaryPasses, summaryInput, pageSummary, littleNote, SUMMARY_SYSTEM } from "./moatSummary.js";
import { byType } from "./moatEvidence.js";
import { hasForbiddenWords } from "./wording.js";

const items = [
  { id: "e1", type: "network", side: "for", specific: true, quote: "Our Brent futures contract is the leading global benchmark for crude oil pricing", point: "Brent is the main oil benchmark" },
  { id: "e2", type: "switching", side: "for", specific: true, quote: "Most of our data revenue is recurring and subscription based each year" },
  { id: "e3", type: "network", side: "against", specific: true, quote: "CME Group launched competing Brent futures contracts that attract some trading volume" },
  { id: "e4", type: "cost", side: "against", specific: false, quote: "We face intense competition from exchanges, brokers and other trading venues worldwide" },
];

test("summary: sentences must cite quotes of the same kind and side", () => {
  const s = validSummary({
    advantages: [
      { type: "network", sentences: [{ text: "ICE runs the main exchange for Brent crude, and traders go where other traders already are.", quotes: ["e1"] }] },
      { type: "switching", sentences: [{ text: "Most of its data sales come from subscriptions that renew each year.", quotes: ["e3"] }] },
    ],
    threats: [
      { text: "CME Group started its own Brent futures to win some of that trading.", quotes: ["e3"] },
      { text: "Many exchanges and brokers compete with it around the world.", quotes: ["e4"] },
    ],
    generic: ["e4"],
  }, items);
  assert.deepEqual(s.advantages.map((a) => a.type), ["network"]);
  assert.deepEqual(s.threats.map((t) => t.quotes), [["e3"]]);
  assert.deepEqual(s.threats[0].types, ["network"]);
  assert.deepEqual(s.generic, ["e4"]);
  assert.ok(s.noSign.includes("switching") && s.noSign.includes("cost"));
  assert.equal(s.dropped, 2);
});

test("summary: verdicts, banned words, long dashes and filler are dropped", () => {
  const bad = ["ICE has a wide moat thanks to its Brent futures contract.", "Brent futures make ICE a stock to b" + "uy for the long run.", "ICE runs Brent futures — the main oil benchmark for traders.", "ICE can lever" + "age its Brent benchmark to win more traders."];
  const s = validSummary({ advantages: [{ type: "network", sentences: bad.map((text) => ({ text, quotes: ["e1"] })) }], threats: [], generic: [] }, items);
  assert.equal(s.advantages.length, 0);
  assert.equal(s.dropped, 4);
  assert.equal(summaryPasses({ advantages: [{ type: "network", sentences: bad.map((text) => ({ text, quotes: ["e1"] })) }], threats: [] }, items), false);
});

test("summary: the prompt and the input stay within the wording rules", () => {
  assert.equal(hasForbiddenWords(SUMMARY_SYSTEM), false);
  assert.match(summaryInput(items, "ICE"), /^Company: ICE\n\nRevenue by part of the business: not available\.\n\nEvidence:\ne1 \[network, for, specific\]/);
});

test("page summary: built from the quotes when no summary was written", async () => {
  const { byType } = await import("./moatEvidence.js");
  const { pageSummary } = await import("./moatSummary.js");
  const p = pageSummary(null, items, byType(items));
  assert.equal(p.written, false);
  assert.deepEqual(p.advantages.map((a) => [a.type, a.sentences[0].quotes[0]]), [["network", "e1"]]);
  assert.equal(p.advantages[0].sentences[0].text, "Brent is the main oil benchmark.");
  // A kind with a quote pointing toward it, and no line, is listed apart.
  assert.ok(p.quotedOnly.includes("switching") && !p.noSign.includes("switching"));
  const w = pageSummary({ version: 3, advantages: [{ type: "network", sentences: [{ text: "x y z a b.", quotes: ["e1"] }, { text: "gone", quotes: ["e99"] }] }], threats: [], generic: ["e4"] }, items, byType(items));
  assert.equal(w.advantages[0].sentences.length, 1);
  assert.equal(w.written, true);
});

test("summary: sentences are ranked by the revenue they touch; small corners are dropped; at most 3 per kind", async () => {
  const { validSummary, revenueWeight, MAX_SENTENCES_PER_TYPE } = await import("./moatSummary.js");
  const { segmentLines } = await import("./segments.js");
  const segments = {
    total: 100,
    segments: [{ name: "Exchanges", share: 0.64 }, { name: "Mortgage Technology", share: 0.17 }, { name: "Fixed Income and Data Services", share: 0.19 }],
    products: [{ name: "Energy futures and options", share: 0.17 }, { name: "Servicing software", share: 0.07 }, { name: "Listings", share: 0.04 }],
  };
  assert.ok(segmentLines(segments).includes("Segment: Exchanges: 64% of revenue"));
  const it = (id, type, side = "for") => ({ id, type, side, specific: true, quote: "we list most of the exchange traded funds in the US", point: "p" });
  const items = [it("e1", "intangible"), it("e2", "intangible"), it("e3", "network"), it("e4", "switching"), it("e5", "intangible"), it("e6", "intangible")];
  const S = (text, quotes, parts, reach) => ({ text, quotes, parts, reach });
  const j = {
    advantages: [
      { type: "intangible", sentences: [
        S("A license lets it offer one small service in one country.", ["e1"], ["Listings"], "small"),
        S("It lists most of the funds that trade like stocks in the US.", ["e2"], ["Listings"], "all"),
        S("Its brand is known by every trader on its main exchanges.", ["e5"], ["Exchanges"], "most"),
        S("Its name is on many of the data products it sells to banks.", ["e6"], ["Fixed Income and Data Services"], "some"),
      ] },
      { type: "network", sentences: [S("Its oil futures draw traders because other traders are already there.", ["e3"], ["Energy futures and options"], "all")] },
      { type: "switching", sentences: [S("Lenders run their loans on its software every day, so moving is hard.", ["e4"], ["Mortgage Technology"], "all")] },
    ],
    threats: [], generic: [],
  };
  const v = validSummary(j, items, segments);
  const intangible = v.advantages.find((a) => a.type === "intangible");
  assert.equal(intangible.sentences.length, Math.min(3, MAX_SENTENCES_PER_TYPE));
  assert.ok(!intangible.sentences.some((x) => /one small service/.test(x.text)), "the small license is dropped");
  assert.match(intangible.sentences[0].text, /main exchanges/); // 64% × most beats 4% × all
  assert.deepEqual(v.advantages.map((a) => a.type), ["intangible", "network", "switching"]); // 0.38, 0.17, 0.17
  assert.equal(v.small, 1);
  assert.deepEqual(revenueWeight({ parts: ["Whole company"], reach: "all" }, segments).weight, 1);
  assert.equal(revenueWeight({ parts: ["Nope"], reach: "all" }, segments).share, null);
});

test("summary: a sentence that names no part of the business ranks after every one that does", async () => {
  const { validSummary, SUMMARY_SYSTEM } = await import("./moatSummary.js");
  const segments = { total: 100, segments: [{ name: "Exchanges", share: 0.64 }, { name: "Listings", share: 0.04 }], products: [] };
  const it = (id, type) => ({ id, type, side: "for", specific: true, quote: "we list most of the exchange traded funds in the US", point: "p" });
  const items = [it("e1", "intangible"), it("e2", "intangible"), it("e3", "network")];
  const S = (text, quotes, parts, reach) => ({ text, quotes, parts, reach });
  const v = validSummary({
    advantages: [
      { type: "intangible", sentences: [S("It holds a license that a new rival would have to get first.", ["e1"], [], "most"), S("It lists most of the funds that trade like stocks in the US.", ["e2"], ["Listings"], "all")] },
      { type: "network", sentences: [S("Its futures draw traders because other traders are already there.", ["e3"], ["Exchanges"], "some")] },
    ],
    threats: [], generic: [],
  }, items, segments);
  const intangible = v.advantages.find((a) => a.type === "intangible");
  assert.match(intangible.sentences[0].text, /lists most of the funds/); // 0.04 named beats 0.3 unnamed
  assert.equal(intangible.sentences[1].named, false);
  assert.deepEqual(v.advantages.map((a) => a.type), ["network", "intangible"]);
  // A kind whose only sentence names nothing comes last.
  const v2 = validSummary({ advantages: [{ type: "intangible", sentences: [S("It holds a license that a new rival would have to get first.", ["e1"], ["Nope"], "all")] }, { type: "network", sentences: [S("Its futures draw traders because other traders are already there.", ["e3"], ["Exchanges"], "some")] }], threats: [], generic: [] }, items, segments);
  assert.deepEqual(v2.advantages.map((a) => a.type), ["network", "intangible"]);
  assert.match(SUMMARY_SYSTEM, /NRSRO/);
  assert.match(SUMMARY_SYSTEM, /accounting amounts/);
});

test("grounding: a claim of size, rank or count must be in the quotes", async () => {
  const { groundingProblems } = await import("./moatSummary.js");
  const nrsro = "S&P Global Ratings is a credit rating agency that is registered with the SEC as a Nationally Recognized Statistical Rating Organization (“NRSRO”).";
  assert.deepEqual(groundingProblems("Credit ratings are given by only a small group of SEC-registered firms, and S&P Global Ratings is one of them.", [nrsro]).length > 0, true);
  assert.deepEqual(groundingProblems("S&P Global Ratings is registered with the SEC as a credit rating agency, an NRSRO.", [nrsro]), []);
  assert.deepEqual(groundingProblems("Nasdaq runs the largest single place for trading U.S.-listed stocks.", ["largest single venue of liquidity for trading U.S.-listed cash"]), []);
  assert.match(groundingProblems("Nasdaq is the leading venue for stocks.", ["a venue for trading U.S.-listed cash equities"]).join(), /leading/);
  // Numbers must match; written-out counts may be digits or ordinals in the quote.
  assert.deepEqual(groundingProblems("Visa cards were used for 355 billion payments.", ["355 billion payments and cash transactions"]), []);
  assert.match(groundingProblems("Visa cards were used for 400 billion payments.", ["355 billion payments and cash transactions"]).join(), /400/);
  assert.deepEqual(groundingProblems("Interest rate volume set records three years in a row.", ["a third consecutive year of volume records"]), []);
  assert.match(groundingProblems("Only five firms compete.", ["several firms compete"]).join(), /only.*five|five/i);
  assert.match(groundingProblems("Most car makers use it.", ["used by many car makers"]).join(), /most/);
  assert.deepEqual(groundingProblems("Most car makers use it.", ["provide insights to all global OEMs"]), []);
});

test("grounding: unbacked sentences go back for a rewrite, which is checked again; empty rewrites are dropped", async () => {
  const { validSummary, applyRewrites, groundInput } = await import("./moatSummary.js");
  const items = [{ id: "e1", type: "scale", side: "for", specific: true, quote: "S&P Global Ratings is a credit rating agency that is registered with the SEC as an NRSRO." }, { id: "e2", type: "intangible", side: "for", specific: true, quote: "S&P Global Ratings is a credit rating agency that is registered with the SEC as an NRSRO." }];
  const j = { advantages: [
    { type: "scale", sentences: [{ text: "Credit ratings are given by only a small group of SEC-registered firms.", quotes: ["e1"], parts: [], reach: "all" }] },
    { type: "intangible", sentences: [{ text: "It is the leading registered agency in the world.", quotes: ["e2"], parts: [], reach: "all" }] },
  ], threats: [], generic: [] };
  const v = validSummary(j, items);
  assert.equal(v.advantages.length, 0);
  assert.equal(v.ungrounded.length, 2);
  assert.match(groundInput(v.ungrounded, items), /G2: Credit ratings[\s\S]*Problem: .*only[\s\S]*NRSRO/);
  const fixed = validSummary(applyRewrites(j, v.ungrounded, { sentences: [{ id: "G2", text: "S&P Global Ratings is registered with the SEC as a credit rating agency, an NRSRO." }, { id: "G1", text: "" }] }), items);
  assert.deepEqual(fixed.advantages.map((a) => [a.type, a.sentences[0].text]), [["scale", "S&P Global Ratings is registered with the SEC as a credit rating agency, an NRSRO."]]);
  assert.equal(fixed.ungrounded.length, 0);
  // A rewrite that keeps the claim is still caught.
  const again = validSummary(applyRewrites(j, v.ungrounded, { sentences: [{ id: "G2", text: "Only a few firms are registered, and S&P is one." }, { id: "G1", text: "" }] }), items);
  assert.equal(again.advantages.length, 0);
  assert.equal(again.ungrounded.length, 1);
});

test("coverage: a major segment the summary leaves out gets its own sentences, kept past the cap", async () => {
  const { validSummary, uncoveredSegments, mergeCoverage, majorSegments, summaryInput, MAX_SENTENCES_PER_TYPE } = await import("./moatSummary.js");
  const segments = { total: 100, segments: [{ name: "Exchanges", share: 0.64 }, { name: "Fixed Income and Data Services", share: 0.19 }, { name: "Mortgage Technology", share: 0.17 }, { name: "Tiny", share: 0.05 }], products: [] };
  assert.deepEqual(majorSegments(segments).map((x) => x.name), ["Exchanges", "Fixed Income and Data Services", "Mortgage Technology"]);
  assert.deepEqual(majorSegments({ segments: [{ name: "Only one", share: 1 }], products: [] }), []);
  const q = "our origination network is a system of record for mortgage transactions";
  const items = [1, 2, 3, 4].map((n) => ({ id: `e${n}`, type: "network", side: "for", specific: true, quote: q }))
    .concat([{ id: "e9", type: "switching", side: "for", specific: true, quote: q, segments: ["Mortgage Technology"] }, { id: "e10", type: "network", side: "for", specific: true, quote: q, segments: ["Mortgage Technology"] }]);
  assert.match(summaryInput(items, "ICE", segments), /segment: Mortgage Technology/);
  assert.match(summaryInput(items, "ICE", segments), /Major segments \(10% of revenue or more\): Exchanges, Fixed Income and Data Services, Mortgage Technology/);
  const S = (text, quotes, parts) => ({ text, quotes, parts, reach: "all" });
  const main = validSummary({ advantages: [{ type: "network", sentences: ["stock", "futures", "options"].map((k, i) => S(`Its ${k} exchange draws traders who want other traders.`, [`e${i + 1}`], ["Exchanges"])) }], threats: [], generic: [] }, items, segments);
  assert.deepEqual(uncoveredSegments(main, items, segments), ["Mortgage Technology"]); // Fixed income has no segment evidence
  const extra = validSummary({ advantages: [
    { type: "network", sentences: [S("Lenders and others in mortgages connect through its system of record.", ["e10"], ["Mortgage Technology"])] },
    { type: "switching", sentences: [S("Its system is the record of each mortgage, so moving away is hard.", ["e9"], ["Mortgage Technology"])] },
  ], threats: [], generic: [] }, items, segments);
  const merged = mergeCoverage(main, extra, "Mortgage Technology");
  const net = merged.advantages.find((a) => a.type === "network");
  assert.equal(net.sentences.length, MAX_SENTENCES_PER_TYPE + 1);
  assert.ok(net.sentences.some((x) => x.coverage === "Mortgage Technology"));
  assert.deepEqual(uncoveredSegments(merged, items, segments), []);
  assert.deepEqual(merged.covered, ["Mortgage Technology"]);
  assert.ok(!merged.noSign.includes("switching"));
});

test("grounding: ownership and exclusivity words need the same claim in the quotes", async () => {
  const { groundingProblems } = await import("./moatSummary.js");
  const asx = "required to and has obtained a license from and is subject to the supervision of the Australian Securities and Investment Commission regarding its administration of the S&P ASX 200 index";
  assert.match(groundingProblems("Indices owns benchmarks such as the S&P ASX 200.", [asx]).join(), /owns/);
  assert.deepEqual(groundingProblems("Indices runs benchmarks such as the S&P ASX 200 under an Australian license.", [asx]), []);
  assert.deepEqual(groundingProblems("Indices owns some of the indexes funds track.", ["asset-linked fees when investors direct funds into its proprietary designed or owned indexes"]), []);
  assert.match(groundingProblems("CME has the exclusive right to list S&P 500 futures.", ["we list futures based on the S&P 500 Index"]).join(), /exclusiv/);
  assert.deepEqual(groundingProblems("CME has the exclusive right to list S&P 500 futures.", ["a long-term, ownership-linked, exclusive license to list futures and options based on the S&P 500 Index"]), []);
  assert.match(groundingProblems("OCC is the sole clearer, and Cboe is the only provider of VIX options.", ["Cboe lists VIX options"]).join(), /sole/);
  assert.match(groundingProblems("Visa controls the network that handles card payments.", ["through VisaNet, our proprietary advanced transaction processing network"]).join(), /control/);
  assert.deepEqual(groundingProblems("Visa runs VisaNet, its own network for card payments.", ["through VisaNet, our proprietary advanced transaction processing network"]), []);
});

const gone = { change: "dropped", specific: true, side: "for" };
const now = { change: "repeated", specific: true, side: "for", fiscalYear: 2026 };
const said = (text, ...quotes) => ({ text, quotes });

test("a line the latest 10-K doesn't repeat never reaches the summary, and the page says little is left", () => {
  const items = [
    { ...gone, id: "e1", type: "intangible", fiscalYear: 2025, quote: "The OpenAI API is exclusive to Azure", point: "Exclusive API" },
    { ...now, id: "e2", type: "switching", quote: "cloud services depend on the desktop applications", point: "Cloud and desktop work together" },
    { ...gone, id: "e3", type: "network", side: "against", fiscalYear: 2024, quote: "a rule was proposed", point: "Rule proposed" },
  ];
  const p = pageSummary({ version: 7, generic: [], advantages: [
    { type: "intangible", sentences: [said("The OpenAI API is exclusive to Azure.", "e1")] },
    { type: "switching", sentences: [said("Its cloud services depend on its desktop applications.", "e2")] },
  ], threats: [said("A new rule was proposed.", "e3")] }, items, byType(items));
  assert.deepEqual(p.advantages.map((a) => a.type), ["switching"]);
  assert.deepEqual(p.threats, []);
  assert.deepEqual(p.olderOnly, ["intangible"]);
  assert.ok(!p.noSign.includes("intangible") && p.noSign.includes("network"));
  assert.deepEqual([p.left, p.little, p.latestYear], [2, true, 2026]);
  assert.match(littleNote(2026), /fiscal 2026.*All quotes/);
  // The quotes stay in the full list.
  assert.equal(byType(items).intangible.for[0].id, "e1");
  // The same when no summary was written.
  const q = pageSummary(null, items, byType(items));
  assert.deepEqual([q.advantages.map((a) => a.type), q.threats, q.olderOnly], [["switching"], [], ["intangible"]]);
});

test("a line that takes a fact from an older quote is replaced by the current quote's note", () => {
  const items = [
    { ...gone, id: "e1", type: "intangible", fiscalYear: 2024, quote: "we had 20,870 patents", point: "20,870 patents" },
    { ...now, id: "e2", type: "intangible", quote: "our patents expire from 2026 to 2045", point: "Patents expire 2026 to 2045" },
  ];
  const run = (text) => pageSummary({ version: 7, generic: [], threats: [], advantages: [{ type: "intangible", sentences: [said(text, "e1", "e2")] }] }, items, byType(items)).advantages[0].sentences[0];
  assert.deepEqual(run("It holds 20,870 patents that expire from 2026 to 2045."), { text: "Patents expire 2026 to 2045.", quotes: ["e2"], parts: [] });
  assert.deepEqual(run("Its patents expire from 2026 to 2045."), said("Its patents expire from 2026 to 2045.", "e2"));
});

test("new summaries can't be written from an older report's quotes", () => {
  const items = [{ ...gone, id: "e1", type: "intangible", fiscalYear: 2024, quote: "our brand is known in many countries", point: "Known brand" }];
  assert.match(summaryInput(items, "X"), /e1 \[intangible, for, specific, older report\]/);
  assert.equal(validSummary({ advantages: [{ type: "intangible", sentences: [said("Its brand is known in many countries.", "e1")] }], threats: [], generic: [] }, items).advantages.length, 0);
});
