import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLesson, renderStep, renderSummary, practiceFor, practiceQuestionText, checkPractice,
  revealState, rowVisibility, resolveStepIndex, changeNote, allowedNumbers, newLessonState, TEMPLATE_KINDS,
} from "./lessons/index.js";
import { extractNumberTokens, findUnsupportedNumbers, isSupported, parseNumberToken } from "./lessons/numbers.js";
import { gradeAnswer, parseAnswer } from "./lessons/grade.js";
import { money, pct, price, mult, wordCount } from "./lessons/format.js";
import { computeDCF } from "./dcf.js";

// ── Assumption sets: defaults plus edge cases for every engine ──

const VARIANTS = {
  dcf: [
    {},
    { companyName: "Acme", baseRevenue: 12345678, revenueGrowth: [0.25, 0.2, 0.15, 0.1, 0.05], ebitdaMargin: 0.32, wacc: 0.095, terminalGrowth: 0.025, netDebt: 4500000, sharesOutstanding: 2500000 },
    { ebitdaMargin: -0.1 },                       // negative EBIT: no taxes
    { wacc: 0.03, terminalGrowth: 0.04 },         // terminal value can't be calculated
    { netDebt: -2000000, revenueGrowth: [0.1, 0.1, 0.1, 0.1, 0.1] }, // net cash, flat growth
  ],
  lbo: [
    {},
    { entryRevenue: 80000000, ebitdaMargin: 0.18, entryMultiple: 11, exitMultiple: 12, holdingPeriod: 3 },
    { seniorDebt: { multiple: 8, rate: 0.08, amortPct: 0.01 }, subDebt: { multiple: 3, rate: 0.12 } }, // no sponsor equity
    { revenueGrowth: [0.15, 0.12, 0.1, 0.08, 0.06], sweepPct: 1, feePct: 0.03 },
  ],
  unitEconomics: [
    {},
    { arpu: 49.99, grossMargin: 0.82, monthlyChurn: 0.021, cac: 1234.5 },
    { monthlyChurn: 0 },                           // zero churn
    { cac: 0 },                                    // LTV/CAC undefined
    { monthlyChurn: 0.2, cac: 5000 },              // never pays back
  ],
  capTable: [
    {},
    {
      companyName: "Rocket",
      founders: [{ name: "Ana", shares: 3000000 }, { name: "Ben", shares: 2000000 }, { name: "Chloe", shares: 1000000 }],
      optionPoolShares: 500000,
      rounds: [
        { name: "Seed", preMoney: 8000000, investment: 2000000, targetOptionPoolPct: 0.1, liquidationPreference: 1 },
        { name: "Series A", preMoney: 40000000, investment: 10000000, targetOptionPoolPct: 0.1, liquidationPreference: 1 },
      ],
      safes: [{ name: "Angel SAFE", amount: 500000, cap: 6000000, discount: 0.2 }],
    },
    { optionPoolShares: 0, rounds: [{ name: "Seed", preMoney: 5000000, investment: 5000000, targetOptionPoolPct: 0, liquidationPreference: 2 }] },
  ],
};

// Names (founders, rounds, SAFEs, holders) are labels, not numbers, so
// they're removed before scanning text for numbers ("Founder 1", "SAFE 2").
function stripNames(kind, a, text) {
  if (kind !== "capTable") return text;
  const { c } = buildLesson(kind, a);
  const names = [
    ...c.a.founders.map((f) => f.name),
    ...c.a.rounds.map((r) => r.name),
    ...c.a.safes.map((s) => s.name),
    ...c.r.holders.map((h) => h.name),
  ].sort((x, y) => y.length - x.length);
  return names.reduce((t, n) => t.split(n).join("NAME"), text);
}

function* everyLessonText() {
  for (const kind of TEMPLATE_KINDS) {
    for (const a of VARIANTS[kind]) {
      const { steps } = buildLesson(kind, a);
      const allowed = allowedNumbers(kind, a);
      for (let i = 0; i < steps.length; i++) {
        const step = renderStep(kind, a, i);
        // Step numbering ("Step 2 of 8") and the constant 1 in "(1 + growth)".
        yield { kind, a, where: `${kind} step ${step.id}`, text: step.text, allowed: [...allowed, i + 1, steps.length, 1], isStep: true };
        const practice = practiceFor(kind, a, step.id);
        if (practice) {
          yield { kind, a, where: `${kind} practice ${step.id}`, text: practiceQuestionText(practice), allowed: [...allowed, 1] };
          yield { kind, a, where: `${kind} feedback ${step.id}`, text: checkPractice(practice, String(practice.answer)).text, allowed: [...allowed, 1, practice.answer] };
        }
      }
      yield { kind, a, where: `${kind} summary`, text: renderSummary(kind, a), allowed: [...allowed, 1] };
    }
  }
}

// ── Every number comes from the engine ──

test("every number in template lesson text matches an engine output", () => {
  let checked = 0;
  for (const item of everyLessonText()) {
    const text = stripNames(item.kind, item.a, item.text);
    const bad = findUnsupportedNumbers(text, item.allowed);
    assert.deepEqual(bad, [], `${item.where} (${JSON.stringify(item.a)}) has numbers not from the engine: ${bad.join(", ")}\n${item.text}`);
    checked += extractNumberTokens(text).length;
  }
  assert.ok(checked > 500, `expected to check many numbers, checked ${checked}`);
});

test("lesson steps show the engine's own values, formatted", () => {
  const a = VARIANTS.dcf[1];
  const r = computeDCF(a);
  const y1 = r.years[0];
  const text = (id) => {
    const { steps } = buildLesson("dcf", a);
    return renderStep("dcf", a, steps.findIndex((s) => s.id === id)).text;
  };
  assert.ok(text("revenue").includes(`= ${money(y1.revenue)}`));
  assert.ok(text("ebitda").includes(`= ${money(y1.ebitda)}`));
  assert.ok(text("fcf").includes(`= ${money(y1.ufcf)}`));
  assert.ok(text("discount").includes(money(r.sumPV)));
  assert.ok(text("terminal").includes(`= ${money(r.terminalValue)}`));
  assert.ok(text("equity").includes(`= ${price(r.impliedSharePrice)}`));
  assert.ok(text("discount").includes(pct(a.wacc)));
});

test("each step is under about 120 words and has the four required parts", () => {
  for (const item of everyLessonText()) {
    if (!item.isStep) continue;
    assert.ok(wordCount(item.text) <= 120, `${item.where} is ${wordCount(item.text)} words:\n${item.text}`);
    for (const part of ["**Assumptions:**", "**Why it's reasonable:**", "**Calculated:**", "**Why it matters:**"]) {
      assert.ok(item.text.includes(part), `${item.where} is missing ${part}`);
    }
    assert.ok(!/^\|/m.test(item.text), `${item.where} must not contain a table`);
  }
});

test("the summary has 3 to 5 bullet points and a suggestion of what to try next", () => {
  for (const kind of TEMPLATE_KINDS) {
    for (const a of VARIANTS[kind]) {
      const s = renderSummary(kind, a);
      const bullets = s.split("\n").filter((l) => l.startsWith("- "));
      assert.ok(bullets.length >= 3 && bullets.length <= 5, `${kind}: ${bullets.length} bullets`);
      assert.match(s, /^\*\*What you learned\*\*/);
      assert.match(s, /\*\*Try next:\*\* \S/);
    }
  }
});

// ── Step order ──

test("steps come in the required order", () => {
  const ids = (kind, a = {}) => buildLesson(kind, a).steps.map((s) => s.id);
  assert.deepEqual(ids("dcf"), ["intro", "revenue", "ebitda", "fcf", "discount", "terminal", "equity", "sensitivity"]);
  assert.deepEqual(ids("lbo"), ["intro", "entry", "sources", "operations", "debt", "exit", "returns", "sensitivity"]);
  assert.deepEqual(ids("unitEconomics"), ["intro", "grossProfit", "ltv", "ltvCac", "payback", "discounting", "sensitivity"]);
  assert.deepEqual(ids("capTable"), ["intro", "pricing", "pool", "investor", "final", "payout"]);
  // SAFEs and later rounds add steps; no pool target removes one.
  assert.deepEqual(ids("capTable", VARIANTS.capTable[1]), ["intro", "pricing", "pool", "safes", "investor", "later", "final", "payout"]);
  assert.deepEqual(ids("capTable", VARIANTS.capTable[2]), ["intro", "pricing", "investor", "final", "payout"]);
});

test("step headers count up through the lesson", () => {
  for (const kind of TEMPLATE_KINDS) {
    const { steps } = buildLesson(kind, {});
    steps.forEach((s, i) => {
      assert.ok(renderStep(kind, {}, i).text.startsWith(`**Step ${i + 1} of ${steps.length} · ${s.title}**`));
    });
  }
});

test("the lesson starts at step 1 and resumes by step id", () => {
  const state = newLessonState("dcf", 42, {});
  assert.equal(state.stepId, "intro");
  assert.equal(state.stepIndex, 0);
  assert.equal(state.rootMessageId, 42);
  assert.equal(state.done, false);

  const { steps } = buildLesson("capTable", VARIANTS.capTable[1]);
  assert.equal(resolveStepIndex(steps, { stepId: "safes", stepIndex: 0 }), steps.findIndex((s) => s.id === "safes"));
  // The SAFE step disappears if the user removes the SAFE: fall back to the saved position.
  const { steps: fewer } = buildLesson("capTable", { ...VARIANTS.capTable[1], safes: [] });
  assert.equal(resolveStepIndex(fewer, { stepId: "safes", stepIndex: 3 }), 3);
  assert.equal(resolveStepIndex(fewer, { stepId: "gone", stepIndex: 99 }), fewer.length - 1);
});

// ── Row reveal ──

test("panel rows are revealed step by step: earlier rows stay, current rows highlighted, future rows hidden", () => {
  for (const kind of TEMPLATE_KINDS) {
    for (const a of VARIANTS[kind]) {
      const { steps } = buildLesson(kind, a);
      const allRows = new Set(steps.flatMap((s) => s.rows));
      steps.forEach((step, i) => {
        const reveal = revealState(kind, a, { kind, stepId: step.id, stepIndex: i, done: false });
        assert.equal(reveal.index, i);
        const earlier = new Set(steps.slice(0, i).flatMap((s) => s.rows));
        const later = new Set(steps.slice(i + 1).flatMap((s) => s.rows));
        for (const key of allRows) {
          const v = rowVisibility(reveal, key);
          if (step.rows.includes(key)) assert.equal(v, "current", `${kind} step ${step.id}: ${key}`);
          else if (earlier.has(key)) assert.equal(v, "shown", `${kind} step ${step.id}: ${key}`);
          else if (later.has(key)) assert.equal(v, "hidden", `${kind} step ${step.id}: ${key}`);
        }
      });
    }
  }
});

test("DCF example: at the EBITDA step, revenue rows show, EBITDA is highlighted, cash flow rows are hidden", () => {
  const reveal = revealState("dcf", {}, { kind: "dcf", stepId: "ebitda", stepIndex: 2, done: false });
  assert.equal(rowVisibility(reveal, "revenue"), "shown");
  assert.equal(rowVisibility(reveal, "in.baseRevenue"), "shown");
  assert.equal(rowVisibility(reveal, "ebitda"), "current");
  assert.equal(rowVisibility(reveal, "in.ebitdaMargin"), "current");
  assert.equal(rowVisibility(reveal, "ufcf"), "hidden");
  assert.equal(rowVisibility(reveal, "terminalValue"), "hidden");
  assert.equal(rowVisibility(reveal, "sensitivity"), "hidden");
});

test("everything is visible with no lesson, a finished lesson, or a different model", () => {
  assert.equal(revealState("dcf", {}, null), null);
  assert.equal(revealState("dcf", {}, { kind: "dcf", stepId: "intro", stepIndex: 0, done: true }), null);
  assert.equal(revealState("dcf", {}, { kind: "lbo", stepId: "intro", stepIndex: 0, done: false }), null);
  assert.equal(revealState("dcf", {}, { kind: "ai", stepIndex: 0, done: false }), null);
  assert.equal(rowVisibility(null, "ufcf"), "shown");
});

// ── Try it yourself ──

test("grading accepts reasonable rounding and common formats", () => {
  const ok = (input, expected, unit) => assert.equal(gradeAnswer(input, expected, unit).correct, true, `${input} for ${expected}`);
  const no = (input, expected, unit) => assert.equal(gradeAnswer(input, expected, unit).correct, false, `${input} for ${expected}`);

  // money
  ok("8000000", 8000000, "money");
  ok("$8,000,000", 8000000, "money");
  ok("8M", 8000000, "money");
  ok("8 million", 8000000, "money");
  ok("8000k", 8000000, "money");
  ok("1234567", 1234567, "money");
  ok("1.23M", 1234567, "money");
  ok("1.2M", 1234567, "money");         // rounded to the precision written
  ok("1,235,000", 1234567, "money");    // within 1%
  no("1M", 1234567, "money");           // too rough
  no("1.3M", 1234567, "money");
  no("12345670", 1234567, "money");     // an extra zero
  ok("(340,000)", -340000, "money");

  // percent: percentage points, with %, or as a decimal
  ok("12.5%", 0.125, "pct");
  ok("12.5", 0.125, "pct");
  ok("0.125", 0.125, "pct");
  ok("13%", 0.1274, "pct");
  no("15%", 0.125, "pct");

  // multiples and prices
  ok("2.45x", 2.4512, "multiple");
  ok("2.45", 2.4512, "multiple");
  ok("2.5", 2.4512, "multiple");
  no("3", 2.4512, "multiple");
  ok("$12.34", 12.3412, "price");
  ok("12.3", 12.3412, "price");
  no("1.23", 12.3412, "price");

  // not a number
  assert.equal(gradeAnswer("about a million", 1000000, "money").valid, false);
  assert.equal(gradeAnswer("", 1, "money").valid, false);
});

test("every practice question accepts its exact answer and a rounded one, and rejects a wrong one", () => {
  for (const kind of TEMPLATE_KINDS) {
    for (const a of VARIANTS[kind]) {
      for (const step of buildLesson(kind, a).steps) {
        const p = practiceFor(kind, a, step.id);
        if (!p) continue;
        const exact = String(p.answer);
        const rounded = p.unit === "pct" ? `${(p.answer * 100).toFixed(1)}%` : String(Number(p.answer.toPrecision(3)));
        const wrong = String(p.answer * 1.5 + 1);
        assert.equal(checkPractice(p, exact).correct, true, `${kind}/${step.id} exact ${exact}`);
        assert.equal(checkPractice(p, rounded).correct, true, `${kind}/${step.id} rounded ${rounded}`);
        const w = checkPractice(p, wrong);
        assert.equal(w.correct, false, `${kind}/${step.id} wrong ${wrong}`);
        assert.equal(w.aiNeeded, true);
        assert.ok(w.text.includes(p.formula), "wrong-answer fallback shows the correct calculation");
      }
    }
  }
});

test("parseAnswer understands suffixes and precision", () => {
  assert.deepEqual(
    { v: parseAnswer("1.25M").value, h: parseAnswer("1.25M").halfUnit },
    { v: 1250000, h: 5000 }
  );
  assert.equal(parseAnswer("12.5%").isPct, true);
  assert.equal(parseAnswer("-3").value, -3);
  assert.equal(parseAnswer("abc"), null);
});

// ── Edits during a lesson ──

test("editing an assumption mid-lesson describes the change and its effect, with engine numbers", () => {
  const before = { wacc: 0.12 };
  const after = { wacc: 0.10 };
  const note = changeNote("dcf", before, after, "discount");
  assert.match(note, /You changed WACC from 12\.0% to 10\.0%\./);
  const r0 = computeDCF(before);
  const r1 = computeDCF(after);
  assert.ok(note.includes(`${money(r0.sumPV)} to ${money(r1.sumPV)}`), note);
  assert.ok(note.includes(`${price(r0.impliedSharePrice)} to ${price(r1.impliedSharePrice)}`), note);
  const allowed = [...allowedNumbers("dcf", before), ...allowedNumbers("dcf", after)];
  assert.deepEqual(findUnsupportedNumbers(note, allowed), []);
});

test("no change note when nothing changed, including floating-point noise from the inputs", () => {
  assert.equal(changeNote("dcf", { wacc: 0.12 }, { wacc: 0.12 }, "discount"), null);
  assert.equal(changeNote("dcf", { revenueGrowth: [0.6, 0.45, 0.3, 0.2, 0.15] }, { revenueGrowth: [60.00000000000001 / 100, 0.45, 0.3, 0.2, 0.15] }, "revenue"), null);
});

test("change notes work for every engine", () => {
  const cases = [
    ["lbo", { entryMultiple: 8 }, { entryMultiple: 9 }, "entry", /entry multiple from 8\.0x to 9\.0x/],
    ["unitEconomics", { monthlyChurn: 0.03 }, { monthlyChurn: 0.05 }, "ltv", /monthly churn from 3\.0% to 5\.0%/],
    ["capTable", {}, { rounds: [{ name: "Seed", preMoney: 10000000, investment: 2000000, targetOptionPoolPct: 0.1, liquidationPreference: 1 }] }, "pricing", /first round pre-money from \$8,000,000 to \$10,000,000/],
  ];
  for (const [kind, b, a, stepId, re] of cases) {
    const note = changeNote(kind, b, a, stepId);
    assert.match(note, re);
    assert.match(note, /As a result, /);
  }
});

// ── The number checker itself must be strict ──

test("the number checker rejects numbers the engine didn't produce", () => {
  assert.equal(isSupported(parseNumberToken("$1,234,567"), [1234567.2]), true);
  assert.equal(isSupported(parseNumberToken("$1,234,000"), [1234567.2]), false);
  assert.equal(isSupported(parseNumberToken("12.0%"), [0.12]), true);
  assert.equal(isSupported(parseNumberToken("12.5%"), [0.12]), false);
  assert.equal(isSupported(parseNumberToken("0.893"), [0.89286]), true);
  assert.equal(isSupported(parseNumberToken("0.900"), [0.89286]), false);
  assert.equal(isSupported(parseNumberToken("8.0x"), [8]), true);
  assert.equal(isSupported(parseNumberToken("$1.2M"), [1234567]), true);
  assert.deepEqual(findUnsupportedNumbers("Revenue is $5,000,000 and grows 7.5% to $9,999,999.", [5000000, 0.075]), ["$9,999,999"]);
  assert.deepEqual(extractNumberTokens("8.3 months").map((t) => t.value), [8.3]);
  assert.equal(mult(2.456, 2), "2.46x");
});
