import test from "node:test";
import assert from "node:assert/strict";
import { annotateGlossary, GLOSSARY } from "./glossary.js";
import { parseStepHeader, guardedReply, numbersFromUserText } from "./lessonAI.js";
import { formatMessage } from "./format.js";
import { renderStep, buildLesson, TEMPLATE_KINDS } from "./lessons/index.js";

// ── Glossary ──

test("glossary terms get a dotted-underline span with a plain definition", () => {
  const html = annotateGlossary("<p>EBITDA grows, and EBITDA margins matter.</p>");
  assert.equal((html.match(/class="gloss"/g) || []).length, 2, html); // EBITDA once, margin once
  assert.match(html, /<span class="gloss" tabindex="0" data-def="A company&#39;s profit before paying interest[^"]*|data-def="A company's profit before paying interest[^"]*">EBITDA<\/span> grows/);
  assert.ok(html.includes("and EBITDA <span"), "only the first mention of a term is wrapped");
});

test("the glossary never touches HTML tags or attributes, and prefers longer terms", () => {
  const html = annotateGlossary('<p><a href="/terminal-value-WACC">link</a> The terminal value uses WACC.</p>');
  assert.ok(html.includes('<a href="/terminal-value-WACC">'), html);
  assert.match(html, />terminal value<\/span>/);
  assert.match(html, />WACC<\/span>/);
  const gm = annotateGlossary("Gross margin is high.");
  assert.match(gm, />Gross margin<\/span>/);
  assert.ok(!gm.includes(">margin</span>"));
});

test("glossary definitions are short, plain, have an example, and are safe inside an attribute", () => {
  for (const g of GLOSSARY) {
    const [def, example] = g.def.split(" Example: ");
    assert.ok(def.length > 10 && def.length < 260, g.term);
    assert.ok(example && example.length > 10 && example.length < 220, `${g.term} needs a short example`);
    assert.ok(g.def.trim().endsWith("."), g.term);
    assert.ok(def.split(/(?<=\.)\s/).length <= 3, `${g.term}: at most three short sentences`);
  }
  const html = annotateGlossary("D&A matters");
  assert.ok(!/data-def="[^"]*"[^>]*"[^>]*>D&A/.test(html));
});

test("the key terms in every lesson are defined", () => {
  for (const term of ["EBITDA", "WACC", "terminal value", "dilution", "CAC", "LTV", "IRR", "MOIC", "pre-money", "liquidation preference"]) {
    assert.ok(GLOSSARY.some((g) => g.term === term), term);
  }
  for (const kind of TEMPLATE_KINDS) {
    const { steps } = buildLesson(kind, {});
    const html = annotateGlossary(formatMessage(steps.map((_, i) => renderStep(kind, {}, i).text).join("\n\n")));
    assert.ok((html.match(/class="gloss"/g) || []).length >= 5, `${kind} lesson should underline several terms`);
  }
});

// ── AI-written lessons ──

test("step headers from AI-written lessons are recognized", () => {
  assert.deepEqual(parseStepHeader("**Step 2 of 6 · Revenue build**\n\nText"), { step: 2, total: 6, title: "Revenue build" });
  assert.deepEqual(parseStepHeader("Step 1 of 5: Income statement"), { step: 1, total: 5, title: "Income statement" });
  assert.equal(parseStepHeader("EBITDA is a measure of profit."), null);
  assert.equal(parseStepHeader("Step 7 of 5: impossible"), null);
});

// ── AI replies may only use engine numbers ──

test("an AI reply with only allowed numbers is used as is", async () => {
  const calls = [];
  const call = async (system) => { calls.push(system); return "Think of it like rent: $8,000,000 grows by 60.0%."; };
  const reply = await guardedReply({ system: "S", messages: [], maxTokens: 10, allowed: [8000000, 0.6], call });
  assert.equal(reply, "Think of it like rent: $8,000,000 grows by 60.0%.");
  assert.equal(calls.length, 1);
});

test("an AI reply that invents a number is retried, then rejected", async () => {
  const replies = ["Revenue is about $9,100,000.", "Revenue is the starting point for everything."];
  const calls = [];
  const call = async (system) => { calls.push(system); return replies.shift(); };
  const ok = await guardedReply({ system: "S", messages: [], maxTokens: 10, allowed: [8000000], call });
  assert.equal(ok, "Revenue is the starting point for everything.");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /Don't write any number that isn't already in the lesson text/);

  const bad = async () => "It's roughly $7,777,777.";
  assert.equal(await guardedReply({ system: "S", messages: [], maxTokens: 10, allowed: [8000000], call: bad }), null);
});

test("numbers the user typed may be repeated back", () => {
  assert.deepEqual(numbersFromUserText("what if WACC were 10%?"), [10, 0.1]);
  assert.deepEqual(numbersFromUserText("I got 1.2M"), [1200000]);
});

test("glossSegments marks each term once per page, longest match first", async () => {
  const { glossSegments } = await import("./glossary.js");
  const used = new Set();
  const a = glossSegments("Free cash flow and the P/E. Free cash flow again.", used);
  assert.equal(a.map((p) => p.text).join(""), "Free cash flow and the P/E. Free cash flow again.");
  assert.deepEqual(a.filter((p) => p.entry).map((p) => p.entry.term), ["free cash flow", "P/E"]);
  const b = glossSegments("The P/E is high and goodwill is large.", used);
  assert.deepEqual(b.filter((p) => p.entry).map((p) => p.entry.term), ["goodwill"]);
  assert.deepEqual(glossSegments(""), []);
});

test("glossSegments marks a block the same way when it renders twice (no hydration mismatch)", async () => {
  const { glossSegments } = await import("./glossary.js");
  const used = new Set();
  const note = "It reads the yearly report (the 10-K).";
  const first = glossSegments(note, used);
  const again = glossSegments(note, used); // React's second development render
  assert.deepEqual(again, first);
  assert.deepEqual(again.filter((p) => p.entry).map((p) => p.entry.term), ["10-K"]);
  // A different block later on the page still doesn't repeat the term.
  assert.deepEqual(glossSegments("Its 10-K was filed in February.", used).filter((p) => p.entry), []);
});

test("glossary terms render inline inside their sentence, never as separate flex/grid items", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
    .flatMap((d) => d.isDirectory() ? walk(`${dir}${d.name}/`) : d.name.endsWith(".js") ? [`${dir}${d.name}`] : []);
  const css = read("../app/globals.css");

  // Glossed returns one inline wrapper, not a bare list of spans.
  const term = read("../app/valuation/components/report/Term.js");
  const body = term.slice(term.indexOf("export function Glossed"));
  assert.match(body, /return \(\s*<span className="glossed">/, "Glossed must wrap its pieces in one span");
  assert.match(css, /\.glossed\s*\{[^}]*display:\s*inline;/);
  assert.match(css, /\.gloss\s*\{[^}]*display:\s*inline;/);

  // Classes laid out as flex or grid.
  const flexy = new Set();
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!/display:\s*(inline-)?(flex|grid)/.test(m[2])) continue;
    for (const sel of m[1].split(",")) {
      const last = sel.trim().split(/\s+|>/).pop() || "";
      for (const c of last.matchAll(/\.([\w-]+)/g)) flexy.add(c[1]);
    }
  }
  // The element directly around a <Glossed> or <Term> must not be flex/grid.
  for (const f of walk("../app/")) {
    const src = read(f);
    for (const m of src.matchAll(/<(\w[\w.]*)\b([^<>]*)>[^<]*<(Glossed|Term)\b/g)) {
      const cls = (m[2].match(/className="([^"]+)"/) || [])[1] || "";
      for (const c of cls.split(/\s+/)) assert.ok(!flexy.has(c), `${f}: <${m[3]}> sits directly in flex/grid ".${c}" — its words would break apart`);
    }
  }
});
