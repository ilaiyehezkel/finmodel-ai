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
  assert.match(summaryInput(items, "ICE"), /^Company: ICE\n\ne1 \[network, for, specific\]/);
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
