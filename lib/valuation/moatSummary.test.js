import { test } from "node:test";
import assert from "node:assert/strict";
import { validSummary, summaryPasses, summaryInput, SUMMARY_SYSTEM } from "./moatSummary.js";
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
  assert.ok(p.noSign.includes("switching"));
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
  const it = (id, type, side = "for") => ({ id, type, side, specific: true, quote: "q", point: "p" });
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
  const it = (id, type) => ({ id, type, side: "for", specific: true, quote: "q", point: "p" });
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
