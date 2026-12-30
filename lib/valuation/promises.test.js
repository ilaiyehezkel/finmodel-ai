// Management promise tracker: quote validation, numeric rules, statuses,
// the track record summary, and a full run with the network mocked.
import test from "node:test";
import { MODELS } from "../ai/config.js";
import assert from "node:assert/strict";
import {
  quoteInPassage, parseNumbers, formatValue, METRICS, buildChains, compactTarget, mergeRepeats, trackScore, SCORE, rankPromises, originalJudgement, mergeScaleless, excludesMore, excludedItem, rebasedGuidance, ONE_TIME, headline, oneLiner, mainLists, importanceOf, explanationCandidates, applyExplanation, cantVerifyNote, revisionKind, revisionStats, chainText, isApprox, resultSentences, resultPassages, parseTarget, numericStatus, guidanceGap, validatePromise, resolveEnds, dedupePromises,
  scoreFromFinancials, tooEarly, latestReported, codeCheckable, applyMatch, evidenceCandidates, trackRecord, summaryLine,
  dcfGuidanceNotes, trackerSentences, filingText, trackerFilings, submissionRows, needsOlderPages, pickRelease, actualFor,
  STATUS, RULES, OUTLOOK_ROW, FILTER_SYSTEM, guidanceDistance,
} from "./promises.js";
import { runTracker, costMeter } from "./promiseStore.js";
import { costOf } from "../claude.js";
import { hasForbiddenWords } from "./wording.js";

const F = (over = {}) => ({
  accession: "0000000001-25-000010", form: "8-K", filed: "2025-01-30", reportDate: "2025-01-30",
  url: "https://www.sec.gov/Archives/edgar/data/1/000000000125000010/ex99.htm",
  forward: [
    "For the full year 2025, Acme expects revenue of $94 billion to $98 billion.",
    "Business Outlook: Q1 2025 GAAP Non-GAAP | Gross margin 41.0% 43.5%",
    "We expect to open approximately 120 new stores by the end of 2026.",
  ],
  results: [],
  ...over,
});
const filings = { F1: F() };
const raw = (over = {}) => ({
  passage: "F1.1", quote: "Acme expects revenue of $94 billion to $98 billion", metric: "revenue", measurable: true,
  target_text: "$94 billion to $98 billion", comparison: "range", unit: "usd", basis: "reported",
  period: { kind: "year", ends: "2025-12" }, ...over,
});

// ── Quote validation ──────────────────────────────────────────

test("quotes must appear word for word in the passage", () => {
  const passage = "For the full year 2025, Acme expects revenue of $94 billion to $98 billion.";
  assert.equal(quoteInPassage("Acme expects revenue of $94 billion to $98 billion", passage), true);
  // Case, curly quotes, dash style and spacing don't matter.
  assert.equal(quoteInPassage("acme  EXPECTS revenue of $94 billion to $98 billion", passage), true);
  assert.equal(quoteInPassage("“Acme expects revenue of $94 billion to $98 billion”", passage), true);
  assert.equal(quoteInPassage("Gross margin 41.0% – 43.5%", "Gross margin 41.0% - 43.5%"), true);
  // Altered quotes are rejected.
  assert.equal(quoteInPassage("Acme expects revenue of $95 billion to $98 billion", passage), false, "changed number");
  assert.equal(quoteInPassage("Acme now expects revenue of $94 billion to $98 billion", passage), false, "added word");
  assert.equal(quoteInPassage("Acme expects revenue of $94 billion to $98 billion in 2025", passage), false, "added words at the end");
  assert.equal(quoteInPassage("Acme expects ... $98 billion", passage), false, "stitched with an ellipsis");
  assert.equal(quoteInPassage("expects revenue", passage), false, "too short to mean anything");
});

test("a promise whose quote was altered is dropped", () => {
  assert.ok(validatePromise(raw(), filings));
  assert.equal(validatePromise(raw({ quote: "Acme expects revenue of $96 billion to $98 billion" }), filings), null);
  assert.equal(validatePromise(raw({ quote: "Acme confidently expects revenue of $94 billion to $98 billion" }), filings), null);
  // Quote from a different passage than the one cited.
  assert.equal(validatePromise(raw({ passage: "F1.3" }), filings), null);
  // Unknown filing or passage.
  assert.equal(validatePromise(raw({ passage: "F9.1" }), filings), null);
  assert.equal(validatePromise(raw({ passage: "F1.7" }), filings), null);
});

test("the AI never supplies a number that isn't in the quote", () => {
  // Target words not in the quote: the promise stays, but without any number.
  const p = validatePromise(raw({ target_text: "$96 billion to $98 billion" }), filings);
  assert.ok(p);
  assert.equal(p.target, null);
  assert.equal(p.measurable, false);
  // Target words in the quote: the numbers come from those words.
  const q = validatePromise(raw(), filings);
  assert.deepEqual([q.target.lo, q.target.hi, q.target.kind], [94e9, 98e9, "range"]);
  // A dollar amount that lost its scale ("$94") is dropped rather than read as $94.
  const r = validatePromise(raw({ target_text: "$94" }), { F1: F({ forward: ["Acme expects revenue of $94 next year."] }) });
  assert.equal(r?.target ?? null, null);
});

test("evidence quotes are validated the same way", () => {
  const later = { F2: F({ accession: "0000000001-26-000005", filed: "2026-01-29", results: ["Full-year 2025 revenue was $97.1 billion, up 9%."] }) };
  const p = validatePromise(raw({ metric: "other" }), filings); // not on a stored metric, so checked against filings
  const cands = evidenceCandidates(p, later);
  assert.equal(cands.length, 1);
  const good = applyMatch(p, { verdict: "kept", evidence: [{ ref: cands[0].ref, quote: "Full-year 2025 revenue was $97.1 billion" }], actual_text: "$97.1 billion" }, later, cands);
  assert.equal(good.status, "kept");
  assert.equal(good.actual.value, 97.1e9);
  // Altered evidence quote: dropped, so nothing can be shown and nothing scored.
  const bad = applyMatch(p, { verdict: "kept", evidence: [{ ref: cands[0].ref, quote: "Full-year 2025 revenue was $99.1 billion" }], actual_text: "$99.1 billion" }, later, cands);
  assert.equal(bad.status, "cant-verify");
  assert.deepEqual(bad.evidence, []);
  // A figure that isn't inside the evidence quote is never used.
  const noNum = applyMatch(p, { verdict: "kept", evidence: [{ ref: cands[0].ref, quote: "Full-year 2025 revenue was $97.1 billion" }], actual_text: "$99 billion" }, later, cands);
  assert.equal(noNum.status, "cant-verify");
  // The AI's verdict never overrides the numeric rules.
  const low = applyMatch(p, { verdict: "kept", evidence: [{ ref: cands[0].ref, quote: "Full-year 2025 revenue was $97.1 billion" }], actual_text: "$97.1 billion" }, later, cands);
  assert.equal(low.status, numericStatus(p.target, 97.1e9, "other"));
  // A qualitative "missed" needs evidence; silence is "can't verify".
  const q = validatePromise(raw({ passage: "F1.3", quote: "We expect to open approximately 120 new stores by the end of 2026", metric: "store_count", measurable: false, target_text: null, period: { kind: "date", ends: "2026-12" } }), filings);
  assert.equal(applyMatch(q, { verdict: "missed", evidence: [] }, later, []).status, "cant-verify");
});

// ── Numbers and targets ───────────────────────────────────────

test("numbers are read with their units, ranges and accounting negatives", () => {
  const v = (t) => parseNumbers(t).map((n) => n.value);
  assert.deepEqual(v("$13.6-14.6 billion"), [13.6, 14.6]);
  assert.deepEqual(v("EPS of $(0.24) and $0.00"), [-0.24, 0]);
  assert.deepEqual(v("in 2025 about $3.5B"), [3.5], "years are not numbers");
  assert.deepEqual(parseTarget("$13.6-14.6 billion", "usd", "range"), { lo: 13.6e9, hi: 14.6e9, kind: "range", unit: "usd" });
  assert.deepEqual(parseTarget("between 46% and 47%", "percent", "range"), { lo: 0.46, hi: 0.47, kind: "range", unit: "percent" });
  assert.equal(parseTarget("$15.0 - $16.0", "usd", "range", "Revenue ($B) $15.0 - $16.0").hi, 16e9, "scale from the table label");
  assert.equal(parseTarget("at least $5 billion", "usd", "at_least").kind, "min");
  assert.equal(parseTarget("$5 billion", "usd", "at_least", "about $5 billion").kind, "point", "no 'at least' words: a point");
  assert.equal(parseTarget("12%", "usd", "point"), null, "unit must match");
  assert.equal(parseTarget("$2", "percent", "point"), null);
});

test("numeric rules: ranges, points, bounds and tolerances", () => {
  const range = { lo: 94e9, hi: 98e9, kind: "range", unit: "usd" };
  assert.equal(numericStatus(range, 96e9, "capex"), "kept", "inside the range");
  assert.equal(numericStatus(range, 94e9, "capex"), "kept", "on the edge");
  assert.equal(numericStatus(range, 94e9 * 0.96, "capex"), "partly", "4% below the low end");
  assert.equal(numericStatus(range, 94e9 * 0.94, "capex"), "missed", "6% below the low end");
  assert.equal(numericStatus(range, 98e9 * 1.04, "capex"), "partly", "capex above the range is not a beat");
  assert.equal(numericStatus(range, 98e9 * 1.10, "revenue"), "kept", "revenue above the range beats guidance");
  const point = { lo: 10e9, hi: 10e9, kind: "point", unit: "usd" };
  assert.equal(numericStatus(point, 10.15e9, "capex"), "kept", "within 2%");
  assert.equal(numericStatus(point, 9.8e9, "capex"), "kept", "exactly 2% off");
  assert.equal(numericStatus(point, 9.6e9, "capex"), "partly", "4% off");
  assert.equal(numericStatus(point, 9.4e9, "capex"), "missed", "6% off");
  assert.equal(numericStatus(point, 9.4e9, "revenue"), "missed", "revenue below a point target");
  const min = { lo: 5e9, hi: 5e9, kind: "min", unit: "usd" };
  assert.equal(numericStatus(min, 6e9, "buybacks"), "kept");
  assert.equal(numericStatus(min, 4.8e9, "buybacks"), "partly");
  assert.equal(numericStatus(min, 4e9, "buybacks"), "missed");
  const max = { lo: 20e9, hi: 20e9, kind: "max", unit: "usd" };
  assert.equal(numericStatus(max, 19e9, "total_debt"), "kept");
  assert.equal(numericStatus(max, 22e9, "total_debt"), "missed");
  // Percentages: tolerances in percentage points.
  const gm = { lo: 0.41, hi: 0.41, kind: "point", unit: "percent" };
  assert.equal(numericStatus(gm, 0.414, "capex"), "kept", "0.4 point off");
  assert.equal(numericStatus(gm, 0.40, "gross_margin"), "partly", "1 point below");
  assert.equal(numericStatus(gm, 0.39, "gross_margin"), "missed", "2 points below");
  assert.equal(numericStatus(gm, 0.43, "gross_margin"), "kept", "above a margin target beats it");
  // Per share: a cent either way is on target, even near zero.
  const eps = { lo: 0, hi: 0, kind: "point", unit: "usd_per_share" };
  assert.equal(numericStatus(eps, 0.01, "capex"), "kept");
  assert.equal(numericStatus(eps, -0.02, "eps"), "partly", "2 cents short");
  assert.equal(numericStatus(eps, -0.05, "eps"), "missed");
  assert.equal(numericStatus({ lo: 2.5, hi: 2.5, kind: "point", unit: "usd_per_share" }, 2.46, "capex"), "kept", "1.6% off a $2.50 target");
  assert.equal(RULES.relative.kept, 0.02);
});

test("guidance gaps: relative, points, and dollars per share", () => {
  assert.equal(guidanceGap({ lo: 94e9, hi: 98e9, kind: "range", unit: "usd" }, 92e9).toFixed(4), (-4 / 96).toFixed(4));
  assert.ok(Math.abs(guidanceGap({ lo: 0.41, hi: 0.41, kind: "point", unit: "percent" }, 0.43) - 0.02) < 1e-12);
  assert.ok(Math.abs(guidanceGap({ lo: 0.2, hi: 0.2, kind: "point", unit: "usd_per_share" }, 0.1) + 0.1) < 1e-12);
});

// ── Periods, statuses and actuals ─────────────────────────────

const rows = [
  { period_type: "FY", period_end: "2025-12-27", revenue: 96e9, gross_profit: 40e9, operating_income: 20e9, eps_diluted: 2.1, capex: -9e9, share_repurchases: -5e9, total_debt: 30e9, revenue_src: 7 },
  { period_type: "FY", period_end: "2024-12-28", revenue: 88e9, gross_profit: 36e9, operating_income: 17e9, eps_diluted: 1.8, capex: -8e9, total_debt: 34e9 },
  { period_type: "Q", period_end: "2026-03-28", revenue: 25e9, gross_profit: 10.5e9, operating_income: 5e9, eps_diluted: 0.6 },
];

test("a deadline month without a year gets one, and deadlines must be plausible", () => {
  const f = { reportDate: "2025-07-24", filed: "2025-07-24" };
  assert.equal(resolveEnds("2025-09", "", f), "2025-09");
  assert.equal(resolveEnds("09", "third-quarter EPS", f), "2025-09");
  assert.equal(resolveEnds("03", "first-quarter revenue", f), "2026-03");
  assert.equal(resolveEnds("12", "for 2027", f), "2027-12");
  assert.equal(resolveEnds("Q4", "", f), null);
  const old = validatePromise(raw({ period: { kind: "year", ends: "2023-12" } }), filings);
  assert.equal(old.deadline, null, "a deadline before the filing's period is ignored");
});

test("Too early: the deadline is after the latest period reported", () => {
  const asOf = latestReported(rows, [{ form: "10-Q", reportDate: "2026-03-28" }]);
  assert.equal(asOf, "2026-03-28");
  const p = validatePromise(raw({ period: { kind: "year", ends: "2026-12" } }), filings);
  assert.equal(tooEarly(p, asOf), true);
  assert.equal(scoreFromFinancials(p, rows, { asOf }).status, "too-early");
  const done = validatePromise(raw(), filings);
  assert.equal(tooEarly(done, asOf), false);
  assert.equal(STATUS["too-early"], "Too early");
});

test("measurable promises on stored metrics are scored from SEC data, not the AI", () => {
  const p = validatePromise(raw(), filings);
  assert.equal(codeCheckable(p), true);
  const s = scoreFromFinancials(p, rows, { asOf: "2026-03-28", srcUrl: () => "https://www.sec.gov/x/" });
  assert.equal(s.status, "kept");
  assert.equal(s.actual.value, 96e9);
  assert.equal(s.actual.source, "sec-data");
  assert.equal(s.evidence[0].url, "https://www.sec.gov/x/");
  // Growth and margins come from the stored figures.
  const g = validatePromise(raw({ quote: "Acme expects revenue of $94 billion", target_text: "$94 billion" }), { F1: F({ forward: ["Acme expects revenue of $94 billion for 2025."] }) });
  assert.ok(g);
  const growth = actualFor({ metric: "revenue_growth", deadline: { kind: "year", ends: "2025-12" }, dateMade: "2025-01-30" }, rows);
  assert.ok(Math.abs(growth.value - (96 / 88 - 1)) < 1e-12);
  const debt = actualFor({ metric: "debt_reduction", deadline: { kind: "year", ends: "2025-12" }, dateMade: "2025-01-30" }, rows);
  assert.equal(debt.value, 4e9);
  // Adjusted measures are never compared with reported figures.
  const adj = validatePromise(raw({ quote: "Acme expects revenue of $94 billion to $98 billion", basis: "adjusted" }), filings);
  assert.equal(codeCheckable(adj), false);
  const nonGaap = validatePromise({ ...raw(), passage: "F1.1", quote: "Acme expects revenue of $94 billion to $98 billion" }, { F1: F({ forward: ["Acme expects organic revenue growth; Acme expects revenue of $94 billion to $98 billion."] }) });
  assert.equal(nonGaap.adjusted, false, "the quote itself has no adjusted words");
});

test("outlook tables keep their column labels; GAAP and non-GAAP are separate promises", () => {
  const html = "<p>Business Outlook</p><p>Intel's guidance for the third quarter includes both GAAP and non-GAAP estimates as follows:</p>"
    + "<table><tr><td>Q3 2025</td><td>GAAP</td><td>Non-GAAP</td></tr><tr><td><p>Revenue</p></td><td>$12.6-13.6 billion</td></tr>"
    + "<tr><td>Gross margin</td><td>34.1%</td><td>36.0%</td></tr></table><p>Earnings Webcast</p>";
  const s = trackerSentences(filingText(html));
  assert.ok(s.includes("Business Outlook: Q3 2025 GAAP Non-GAAP | Revenue $12.6-13.6 billion"));
  assert.ok(s.includes("Business Outlook: Q3 2025 GAAP Non-GAAP | Gross margin 34.1% 36.0%"));
  assert.ok(OUTLOOK_ROW.test(s.find((x) => x.includes("Gross margin"))));
  const fl = { F1: F() };
  const gaap = validatePromise(raw({ passage: "F1.2", quote: "Business Outlook: Q1 2025 GAAP Non-GAAP | Gross margin 41.0% 43.5%", metric: "gross_margin", target_text: "41.0%", comparison: "point", unit: "percent", period: { kind: "quarter", ends: "2025-03" } }), fl);
  const non = validatePromise(raw({ passage: "F1.2", quote: "Business Outlook: Q1 2025 GAAP Non-GAAP | Gross margin 41.0% 43.5%", metric: "gross_margin", target_text: "43.5%", comparison: "point", unit: "percent", basis: "adjusted", period: { kind: "quarter", ends: "2025-03" } }), fl);
  assert.equal(gaap.adjusted, false);
  assert.equal(non.adjusted, true);
  assert.notEqual(gaap.id, non.id);
  assert.equal(dedupePromises([gaap, non]).length, 2);
});

test("a promise repeated in a later filing is kept once, from the first time it was said", () => {
  const a = validatePromise(raw(), filings);
  const b = validatePromise(raw(), { F1: F({ accession: "0000000001-25-000020", filed: "2025-04-30", reportDate: "2025-03-31" }) });
  const out = dedupePromises([b, a]);
  assert.equal(out.length, 1);
  assert.equal(out[0].dateMade, "2025-01-30");
});

// ── Filings ───────────────────────────────────────────────────

test("filings: last five years of 10-K, 10-Q and earnings 8-Ks, newest first", () => {
  const block = {
    form: ["8-K", "8-K", "10-Q", "10-K", "10-K/A", "4", "10-Q"],
    accessionNumber: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"],
    filingDate: ["2026-10-30", "2026-09-01", "2026-10-31", "2026-02-01", "2026-03-01", "2026-10-01", "2020-05-01"],
    reportDate: ["", "", "2026-09-27", "2025-12-27", "", "", "2020-03-28"],
    primaryDocument: ["x.htm", "y.htm", "q.htm", "k.htm", "ka.htm", "f.xml", "old.htm"],
    items: ["2.02,9.01", "5.02", "", "", "", "", ""],
  };
  const list = trackerFilings(submissionRows(block), { now: new Date("2026-12-12T00:00:00Z") });
  assert.deepEqual(list.map((f) => f.accession), ["a3", "a1", "a4"]);
  const subs = { filings: { recent: block, files: [{ name: "CIK-001.json", filingFrom: "2018-01-01", filingTo: "2020-04-30" }, { name: "CIK-002.json", filingFrom: "2021-01-01", filingTo: "2022-12-31" }] } };
  assert.deepEqual(needsOlderPages({ filings: { ...subs.filings, recent: { ...block, filingDate: block.filingDate.map((d) => (d < "2021" ? "2023-01-01" : d)) } } }, { now: new Date("2026-12-12T00:00:00Z") }), ["CIK-002.json"]);
  assert.deepEqual(needsOlderPages(subs, { now: new Date("2026-12-12T00:00:00Z") }), [], "recent reaches back far enough");
});

test("the press release is found even when it isn't named EX-99.1", () => {
  const index = { directory: { item: [
    { name: "intc-20261029.htm", size: "27163" }, { name: "q326earningsrelease.htm", size: "422857" }, { name: "R1.htm", size: "38079" },
  ] } };
  assert.equal(pickRelease(index, "intc-20261029.htm").name, "q326earningsrelease.htm");
  assert.equal(pickRelease({ directory: { item: [{ name: "d1ex991.htm", size: "1" }, { name: "big.htm", size: "999" }] } }, "x.htm").name, "d1ex991.htm");
});

// ── Summary ───────────────────────────────────────────────────

test("track record: counts by status and average gaps, facts only", () => {
  const mk = (status, metric, gap, unit = "usd") => ({ status, metric, gap, target: { unit } });
  const r = trackRecord([
    mk("kept", "revenue", 0.01), mk("missed", "revenue", -0.07), mk("partly", "revenue", -0.03),
    mk("kept", "gross_margin", 0.004, "percent"), mk("too-early", "revenue"), mk("cant-verify", "launch"),
    mk("kept", "eps", -0.05, "usd_per_share"), mk("kept", "launch", 0),
  ]);
  assert.equal(r.total, 8);
  assert.deepEqual(r.counts, { kept: 4, partly: 1, missed: 1, "too-early": 1, "cant-verify": 1 });
  const rev = r.gaps.find((g) => g.metric === "revenue");
  assert.equal(rev.n, 3);
  assert.equal(rev.text, "Revenue came in 3.0% below guidance on average across 3 forecasts (1 above, 2 at or below).");
  assert.equal(r.gaps.find((g) => g.metric === "gross_margin").text, "Gross margin came in 0.4 percentage points above guidance on average across 1 forecast (1 above, 0 at or below).");
  assert.match(r.gaps.find((g) => g.metric === "eps").text, /\$0\.05 per share below/);
  assert.equal(r.gaps.find((g) => g.metric === "launch"), undefined, "no average for non-numeric promises");
  for (const t of [...r.gaps.map((g) => g.text), summaryLine(r, 40)]) {
    assert.equal(hasForbiddenWords(t), false, t);
    assert.doesNotMatch(t, /trustworth|reliable|credible|honest/i, "never a label on management");
  }
  const notes = dcfGuidanceNotes(r);
  assert.equal(notes.revenue.metric, "revenue");
  assert.equal(notes.margin.metric, "gross_margin");
  assert.equal(notes.capex, undefined);
});

// ── A full run, with the SEC and Claude mocked ────────────────

function fakeReader(finRows) {
  const q = (data) => {
    const chain = { select: () => chain, eq: () => chain, in: () => chain, order: () => chain, limit: () => chain, then: (res) => res({ data, error: null }) };
    return chain;
  };
  return { from: (t) => q(t === "financials" ? finRows : []) };
}

async function withMockedFetch(handler, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => handler(String(url), opts);
  try { return await fn(); } finally { globalThis.fetch = real; }
}
const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
const text = (b) => new Response(b, { status: 200 });
const ENV = { SEC_USER_AGENT: "test agent", ANTHROPIC_API_KEY: "test" };
const SUBS = (cik) => ({ filings: { recent: {
  form: ["10-K", "8-K"], accessionNumber: [`000000${cik}-26-000002`, `000000${cik}-26-000001`], filingDate: ["2026-02-10", "2026-01-29"],
  reportDate: ["2025-12-31", "2026-01-29"], primaryDocument: ["k.htm", "cover.htm"], items: ["", "2.02,9.01"],
} } });

test("a company that gives no guidance: no promises, a plain summary, no extraction cost", async () => {
  const calls = [];
  const r = await withMockedFetch((url, opts) => {
    if (url.includes("submissions")) return json(SUBS(91));
    if (url.endsWith("index.json")) return json({ directory: { item: [{ name: "cover.htm", size: "10" }, { name: "ex991.htm", size: "500" }] } });
    if (url.endsWith("ex991.htm")) return text("<p>Quiet Co reported revenue of $1.2 billion for the fourth quarter, up 3% from a year ago.</p>");
    if (url.endsWith("k.htm")) return text("<p>Management's Discussion and Analysis of Financial Condition and Results of Operations</p><p>Revenue increased 4% in 2025 driven by higher volumes across our segments.</p><p>Quantitative and Qualitative Disclosures About Market Risk</p>");
    if (url.includes("anthropic")) { calls.push(JSON.parse(opts.body)); return json({ content: [{ type: "text", text: '{"keep":[]}' }], usage: { input_tokens: 100, output_tokens: 5 }, model: "claude-haiku-5-5" }); }
    return new Response("", { status: 404 });
  }, () => runTracker({ cik: 91, ticker: "QUIET", name: "Quiet Co", fiscal_year_end: "1231" }, { env: ENV, db: null, reader: fakeReader([]), now: new Date("2026-12-12T00:00:00Z") }));
  assert.equal(r.promises.length, 0);
  assert.equal(r.filingsRead, 2);
  // Too few measurable promises in five years: the tracker reads ten.
  assert.equal(r.years, 10);
  assert.equal(r.summary, "No specific forward-looking statements by management were found in 2 filings from the last ten years.");
  assert.match(r.dataReason, /^Quiet's reports from the last ten years have few specific promises to check/);
  assert.deepEqual(r.record.gaps, []);
  assert.equal(calls.filter((c) => c.model === "claude-sonnet-5-5").length, 0, "nothing to extract, so no extraction call");
  assert.equal(hasForbiddenWords(r.summary), false);
});

test("a full run: validated promises, SEC-scored statuses, cost per company", async () => {
  const fin = [
    { period_type: "FY", period_end: "2025-12-31", revenue: 10.4e9, capex: -2.4e9 },
    { period_type: "Q", period_end: "2026-09-30", revenue: 2.9e9 },
  ];
  const r = await withMockedFetch((url, opts) => {
    if (url.includes("submissions")) return json(SUBS(92));
    if (url.endsWith("index.json")) return json({ directory: { item: [{ name: "ex991.htm", size: "500" }] } });
    if (url.endsWith("ex991.htm")) return text("<p>For the full year 2026, Acme expects revenue of $11.0 billion to $11.5 billion.</p>");
    if (url.endsWith("k.htm")) return text("<p>Management's Discussion and Analysis</p><p>For 2025, we expected capital expenditures of approximately $2.5 billion, and we plan to complete the Ohio plant by the end of 2027.</p><p>Quantitative and Qualitative Disclosures About Market Risk</p>");
    if (url.includes("anthropic")) {
      const body = JSON.parse(opts.body);
      const sys = typeof body.system === "string" ? body.system : body.system[0].text;
      if (sys === FILTER_SYSTEM) {
        const ids = [...body.messages[0].content.matchAll(/\[(F\d+\.\d+)\]/g)].map((m) => m[1]);
        return json({ content: [{ type: "text", text: JSON.stringify({ keep: ids }) }], usage: { input_tokens: 1000, output_tokens: 20 }, model: body.model });
      }
      const promises = [];
      const c = typeof body.messages[0].content === "string" ? body.messages[0].content : body.messages[0].content[0].text;
      const ref = (needle) => (c.match(new RegExp(`(F\\d+\\.\\d+): [^\\n]*${needle}`)) || [])[1];
      if (ref("Acme expects revenue")) promises.push({ passage: ref("Acme expects revenue"), quote: "Acme expects revenue of $11.0 billion to $11.5 billion", metric: "revenue", measurable: true, target_text: "$11.0 billion to $11.5 billion", comparison: "range", unit: "usd", basis: "reported", period: { kind: "year", ends: "2026-12" } });
      if (ref("capital expenditures")) {
        // One honest promise and one with a quote the filing never said
        // (Haiku only: a third of its quotes fail, so Sonnet is asked again).
        promises.push({ passage: ref("capital expenditures"), quote: "we plan to complete the Ohio plant by the end of 2027", metric: "launch", measurable: false, target_text: null, comparison: null, unit: null, basis: "reported", period: { kind: "date", ends: "2027-12" } });
        if (body.model === MODELS.haiku) promises.push({ passage: ref("capital expenditures"), quote: "we plan to complete the Ohio plant by the end of 2026", metric: "launch", measurable: false, target_text: null, comparison: null, unit: null, basis: "reported", period: { kind: "date", ends: "2026-12" } });
      }
      return json({ content: [{ type: "text", text: JSON.stringify({ promises }) }], usage: { input_tokens: 2000, output_tokens: 300 }, model: body.model });
    }
    return new Response("", { status: 404 });
  }, () => runTracker({ cik: 92, ticker: "ACME", name: "Acme", fiscal_year_end: "1231" }, { env: ENV, db: null, reader: fakeReader(fin), now: new Date("2026-12-12T00:00:00Z") }));
  assert.equal(r.promises.length, 2, "Sonnet's answer, without the made-up quote");
  assert.ok(r.promises.every((p) => p.status === "too-early"), "both deadlines are after the latest period reported");
  assert.equal(r.asOf, "2026-09-30");
  // Cost: Haiku filter, Haiku extraction that failed validation, then the
  // Sonnet retry, each priced per model.
  const expected = costOf(MODELS.haiku, { input_tokens: 1000, output_tokens: 20 }) + costOf(MODELS.haiku, { input_tokens: 2000, output_tokens: 300 }) + costOf(MODELS.sonnet, { input_tokens: 2000, output_tokens: 300 });
  assert.ok(Math.abs(r.cost.usd - expected) < 1e-9);
  assert.deepEqual(r.cost.steps.map((s) => s.step).sort(), ["extract", "filter"]);
  assert.equal(r.cost.escalations, 1);
  assert.equal(r.models.filter, MODELS.haiku);
});

test("cost meter and model prices", () => {
  const m = costMeter();
  m.add("filter", MODELS.haiku, { input_tokens: 1e6, output_tokens: 1e6 });
  m.add("extract", MODELS.sonnet, { input_tokens: 1e6, output_tokens: 0 });
  assert.ok(Math.abs(m.total().usd - (0.1 + 0.5 + 2)) < 1e-9);
});

test("output fixes: percent ranges, lost scale, free cash flow direction, wording", () => {
  assert.deepEqual(parseNumbers("35.0%-40.0%").map((n) => n.value), [35, 40]);
  const t = parseTarget("35.0%-40.0%", "percent", "range");
  assert.equal(t.lo, 0.35); assert.equal(t.hi, 0.4);
  const passage = "Outlook: we expect free cash flow of $ 9.8 for the full year 2025 and capital expenditures of approximately $2.2 billion in 2025.";
  const fcf = validatePromise({ passage: "F1.1", quote: "we expect free cash flow of $ 9.8 for the full year 2025", metric: "other", measurable: true, target_text: "$ 9.8", unit: "usd", comparison: "point", period: { kind: "year", ends: "2025-12" } }, { F1: F({ forward: [passage] }) });
  assert.ok(fcf, "kept as a promise");
  assert.equal(fcf.metric, "free_cash_flow");
  assert.equal(fcf.target, null, "an unscaled dollar figure is dropped");
  assert.equal(METRICS.free_cash_flow.dir, 1);
  assert.equal(formatValue(9.8, "usd"), "$9.8");
  const rec = trackRecord([{ status: "kept", metric: "dividends", measurable: true, target: { lo: 0.26, hi: 0.26, kind: "point", unit: "usd_per_share" }, actual: { value: 0.26, unit: "usd_per_share" }, gap: 0, adjusted: false }]);
  assert.ok(rec.gaps[0] && !/in in/.test(rec.gaps[0].text) && /matched guidance/.test(rec.gaps[0].text), rec.gaps[0]?.text);
});

test("a run where AI calls fail throws and saves nothing (no wrong \"can't verify\" cached)", async () => {
  const { TrackerIncomplete, readCachedResult } = await import("./promiseStore.js");
  const writes = [];
  const db = { from: (t) => {
    const chain = { select: () => chain, eq: () => chain, in: () => chain, order: () => chain, limit: () => chain, maybeSingle: () => chain, single: async () => ({ data: { id: 1 }, error: null }), gte: () => chain, gt: () => chain, then: (res) => res({ data: null, error: null }) };
    return { ...chain, insert: () => chain, update: () => chain, delete: () => chain, upsert: async (row) => { writes.push([t, row]); return { error: null }; } };
  } };
  await assert.rejects(withMockedFetch((url) => {
    if (url.includes("submissions")) return json(SUBS(93));
    if (url.endsWith("index.json")) return json({ directory: { item: [{ name: "ex991.htm", size: "500" }] } });
    if (url.endsWith("ex991.htm")) return text("<p>For the full year 2026, Acme expects revenue of $11.0 billion to $11.5 billion.</p>");
    if (url.endsWith("k.htm")) return text("<p>Management's Discussion and Analysis</p><p>We expect capital expenditures of approximately $2.5 billion in 2026.</p><p>Quantitative and Qualitative Disclosures About Market Risk</p>");
    // The AI service refuses every call (for example, no credit left).
    if (url.includes("anthropic")) return new Response(JSON.stringify({ error: { type: "invalid_request_error" } }), { status: 400 });
    return new Response("", { status: 404 });
  }, () => runTracker({ cik: 93, ticker: "FAIL", name: "Fail Co", fiscal_year_end: "1231" }, { env: ENV, db, reader: fakeReader([]), now: new Date("2026-12-12T00:00:00Z") })),
  (err) => err instanceof TrackerIncomplete && /nothing was saved/.test(err.message));
  assert.deepEqual(writes.filter(([t]) => t === "management_promises"), [], "no result stored");
  assert.equal(await readCachedResult(93, { db: null }), null, "nothing in memory either");
});

// ── Guidance chains ───────────────────────────────────────────

const step = (date, lo, hi, { adjusted = false, accession = `acc-${date}`, quote = `capex guidance ${date}`, ends = "2025-12", kind = "year", unit = "usd", metric = "capex", approx } = {}) => ({
  id: `${accession}:${quote}`, quote, metric, measurable: true, adjusted,
  target: { lo, hi, kind: lo === hi ? "point" : "range", unit, text: "x", ...(approx ? { approx } : {}) },
  deadline: { kind, ends, date: `${ends}-31` }, dateMade: date,
  filing: { accession, form: "8-K", filed: date, url: `https://www.sec.gov/${accession}`, label: "Earnings release" },
});

test("guidance for one figure becomes one chain, judged on the last guidance before the period ended", () => {
  const B = 1e9;
  const list = [
    step("2025-01-29", 60 * B, 65 * B),
    step("2025-04-30", 64 * B, 72 * B, { adjusted: true }),
    step("2025-07-30", 66 * B, 72 * B, { adjusted: true }),
    step("2025-07-31", 66 * B, 72 * B, { adjusted: true, accession: "10q" }),  // the 10-Q repeats it
    step("2025-10-29", 70 * B, 72 * B, { adjusted: true }),
    step("2026-01-28", 72.22 * B, 72.22 * B),                                   // after the year ended: not guidance
  ];
  const out = buildChains(list);
  assert.equal(out.length, 1);
  const c = out[0];
  assert.equal(c.dateMade, "2025-10-29", "judged against October's guidance");
  assert.equal(c.target.lo, 70 * B);
  assert.equal(c.adjusted, true);
  assert.deepEqual(c.chain.map((s) => s.change), ["original", "raised", "narrowed", "narrowed"]);
  assert.equal(c.chain[2].reaffirmed, 1);
  assert.equal(c.revisions, 3);
  const withActual = { ...c, actual: { value: 72.22 * B, unit: "usd" } };
  assert.equal(chainText(withActual), "Forecast $60–65B (Jan 2025), raised to $64–72B (Apr 2025), narrowed to $66–72B (Jul 2025, repeated once), narrowed to $70–72B (Oct 2025). Actual $72.22B.");
});

test("GAAP and non-GAAP figures given side by side stay separate chains", () => {
  const list = [
    step("2025-01-30", 0.1, 0.1, { metric: "eps", unit: "usd_per_share", ends: "2025-03", kind: "quarter", accession: "a", quote: "gaap eps" }),
    step("2025-01-30", 0.2, 0.2, { metric: "eps", unit: "usd_per_share", ends: "2025-03", kind: "quarter", accession: "a", quote: "non-gaap eps", adjusted: true }),
  ];
  const out = buildChains(list);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((p) => p.adjusted).sort(), [false, true]);
});

test("revision kinds and the revision summary", () => {
  const t = (lo, hi) => ({ lo, hi, kind: lo === hi ? "point" : "range", unit: "usd" });
  assert.equal(revisionKind(t(60, 65), t(64, 72)), "raised");
  assert.equal(revisionKind(t(64, 72), t(70, 72)), "narrowed");
  assert.equal(revisionKind(t(64, 72), t(60, 75)), "widened");
  assert.equal(revisionKind(t(10, 10), t(9, 9)), "lowered");
  assert.equal(revisionKind(t(10, 12), t(10, 12)), "reaffirmed");
  const B = 1e9;
  const chains = buildChains([
    step("2025-01-29", 60 * B, 65 * B), step("2025-10-29", 70 * B, 72 * B),
    step("2025-02-01", 10 * B, 10 * B, { metric: "revenue", ends: "2025-03", kind: "quarter" }),
  ]);
  const r = revisionStats(chains);
  assert.equal(r.figures, 2);
  assert.equal(r.revised, 1);
  assert.equal(r.kinds.raised, 1);
  assert.match(r.text, /^They changed 1 of their 2 forecasts before the results came in\. There was 1 change: 1 raised\. From the first forecast to the last, the middle of the range moved 13\.6% for amounts on average\.$/);
  assert.equal(hasForbiddenWords(r.text), false);
  assert.ok(trackRecord(chains).revisions);
  // A forecast with no result isn't "before the results came in".
  assert.equal(revisionStats(chains.map((p) => ({ ...p, status: "cant-verify" }))), null);
});

// ── "Approximately" ───────────────────────────────────────────

test("approximately or about widens the band for point targets: kept within 5%, partly within 10%", () => {
  assert.equal(isApprox("we expect capital expenditures to be approximately $9.00 billion in 2025", "$9.00 billion"), true);
  assert.equal(isApprox("Total revenue growth of ~20.0%", "~20.0%"), true);
  assert.equal(isApprox("we expect capital expenditures of $9.00 billion in 2025", "$9.00 billion"), false);
  assert.equal(isApprox("About the outlook: in 2025 we expect capital expenditures of $9.00 billion", "$9.00 billion"), false, "'about' far from the number");
  const t = (approx) => ({ lo: 9e9, hi: 9e9, kind: "point", unit: "usd", ...(approx ? { approx: true } : {}) });
  assert.equal(numericStatus(t(true), 8.6e9, "capex"), "kept");      // −4.4%
  assert.equal(numericStatus(t(false), 8.6e9, "capex"), "partly");
  assert.equal(numericStatus(t(true), 8.53e9, "capex"), "partly");   // −5.2%
  assert.equal(numericStatus(t(false), 8.53e9, "capex"), "missed");
  assert.equal(numericStatus(t(true), 8.0e9, "capex"), "missed");    // −11.1%
  const pct = { lo: 0.2, hi: 0.2, kind: "point", unit: "percent", approx: true };
  assert.equal(numericStatus(pct, 0.209, "revenue_growth"), "kept");
  assert.equal(numericStatus(pct, 0.185, "capex"), "partly");
  // Ranges keep the normal rules.
  assert.equal(numericStatus({ lo: 60e9, hi: 65e9, kind: "range", unit: "usd", approx: true }, 69.69e9, "capex"), "missed");
  // The flag comes from the quote when the promise is validated.
  const passage = "We currently expect our capital expenditures to be approximately $9.00 billion in 2025.";
  const v = validatePromise(raw({ passage: "F1.1", quote: "expect our capital expenditures to be approximately $9.00 billion in 2025", metric: "capex", target_text: "$9.00 billion", comparison: "point" }), { F1: F({ forward: [passage] }) });
  assert.equal(v.target.approx, true);
});

// ── Net buybacks ──────────────────────────────────────────────

test("buyback guidance net of employee stock proceeds is compared with net repurchases", () => {
  const passage = "During 2022, we also expect to repurchase approximately $500 million of shares, net of proceeds from the issuance of stock due to the exercise of employee stock options.";
  const fl = { F1: F({ filed: "2022-02-22", reportDate: "2021-12-31", forward: [passage] }) };
  const v = validatePromise(raw({ passage: "F1.1", quote: "During 2022, we also expect to repurchase approximately $500 million of shares", metric: "buybacks", target_text: "approximately $500 million", comparison: "point", period: { kind: "year", ends: "2022-12" } }), fl);
  assert.equal(v.net, true);
  const rows = [{ period_type: "FY", period_end: "2022-12-31", share_repurchases: -1418e6, stock_issued: 837e6 }];
  const s = scoreFromFinancials(v, rows, { asOf: "2025-12-31" });
  assert.equal(s.actual.value, 581e6);
  assert.equal(s.basisUsed, "net");
  assert.match(s.evidence[0].label, /net of stock issued to employees/);
  assert.deepEqual(s.evidence[0].parts, { repurchased: 1418e6, issued: 837e6 });
  // Without "net of", gross repurchases, and the label says so.
  const g = scoreFromFinancials({ ...v, net: undefined }, rows, { asOf: "2025-12-31" });
  assert.equal(g.actual.value, 1418e6);
  assert.equal(g.basisUsed, "gross");
  assert.match(g.evidence[0].label, /gross repurchases/);
  // Net, but no stock-issued figure: not compared with gross.
  assert.equal(scoreFromFinancials(v, [{ ...rows[0], stock_issued: null }], { asOf: "2025-12-31" }).status, "cant-verify");
});

// ── Results passages ──────────────────────────────────────────

test("results passages keep table rows with their period labels, launches, and drop boilerplate", () => {
  const text = [
    "Three Months Ended Sep 27, 2025 Sep 28, 2024",
    "Non-GAAP earnings per share $0.23 $(0.46)",
    "Revenue ($B) $13.7 $13.3",
    "In February 2024, the Company released Apple Vision Pro, its first spatial computer, in the U.S. market.",
    "These forward-looking statements involve risks and uncertainties that could cause actual results to differ.",
  ].join("\n");
  const rows = resultSentences(text);
  assert.ok(rows.includes("Three Months Ended Sep 27, 2025 Sep 28, 2024 | Non-GAAP earnings per share $0.23 $(0.46)"));
  const kept = resultPassages(text);
  assert.ok(kept.some((x) => x.includes("released Apple Vision Pro")));
  assert.ok(kept.some((x) => x.includes("Non-GAAP earnings per share")));
  assert.ok(!kept.some((x) => /forward-looking/.test(x)));
});

// ── Regressions found on real filings ─────────────────────────

test("different items with the same metric and period don't join one chain", () => {
  const B = 1e9;
  const q = (date, quote, text, lo, hi, extra = {}) => ({ ...step(date, lo, hi, { metric: "expenses", accession: `a-${date}`, quote, ...extra }), target: { lo, hi, kind: lo === hi ? "point" : "range", unit: extra.unit || "usd", text } });
  // META: a depreciation cut and total expenses, both in January's release.
  const meta = buildChains([
    q("2025-01-29", "We expect full year 2025 total expenses to be in the range of $114-119 billion.", "$114-119 billion", 114 * B, 119 * B),
    q("2025-01-29", "we expect this change in accounting estimate will reduce our full year 2025 depreciation expense by approximately $2.9 billion.", "approximately $2.9 billion", 2.9 * B, 2.9 * B),
    q("2025-04-30", "We expect full year 2025 total expenses to be in the range of $113-118 billion, lowered from our prior outlook of $114-119 billion.", "$113-118 billion", 113 * B, 118 * B),
  ]);
  assert.equal(meta.length, 2);
  const total = meta.find((p) => p.chain.length === 2);
  assert.deepEqual(total.chain.map((x) => compactTarget(x.target)), ["$114–119B", "$113–118B"]);
  // KO: a 1-2% currency headwind and 5-6% organic growth in the same release.
  const ko = buildChains([
    q("2025-04-29", "The company expects to deliver organic revenue (non-GAAP) growth of 5% to 6%.", "5% to 6%", 0.05, 0.06, { metric: "revenue_growth", unit: "percent" }),
    q("2025-07-22", "the company expects a 1% to 2% currency headwind based on the current rates", "1% to 2%", 0.01, 0.02, { metric: "revenue_growth", unit: "percent" }),
    q("2025-07-22", "The company expects to deliver organic revenue (non-GAAP) growth of 5% to 6%.", "5% to 6%", 0.05, 0.06, { metric: "revenue_growth", unit: "percent" }),
  ].map((p) => ({ ...p, metric: "revenue_growth" })));
  const organic = ko.find((p) => /organic/.test(p.quote));
  assert.equal(organic.chain.length, 1, "repeated, not revised");
  assert.equal(organic.chain[0].reaffirmed, 1);
  assert.ok(ko.some((p) => /headwind/.test(p.quote) && p.chain.length === 1));
  // FWRG: company-owned and franchise openings in the same sentence.
  const quote = "We expect to open 30 to 35 company-owned restaurants and 8 to 13 franchise-owned restaurants";
  const fw = buildChains(["2024-03-05", "2024-05-07"].flatMap((d) => [
    q(d, quote, "30 to 35", 30, 35, { metric: "store_count", unit: "count" }),
    q(d, quote, "8 to 13", 8, 13, { metric: "store_count", unit: "count" }),
  ]).map((p) => ({ ...p, metric: "store_count" })));
  assert.equal(fw.length, 2);
  assert.ok(fw.every((p) => p.chain.length === 1 && p.chain[0].reaffirmed === 1));
});

test("an actual that lost its scale (a table in millions) is not used", () => {
  const p = { id: "x", quote: "q", metric: "free_cash_flow", adjusted: true, target: { lo: 2e9, hi: 4e9, kind: "range", unit: "usd", text: "$2-4 billion" }, deadline: { kind: "year", ends: "2022-12", date: "2022-12-31" }, dateMade: "2022-10-27" };
  const filings = { F1: { accession: "a", form: "10-K", filed: "2023-01-27", url: "u", results: ["Year Ended Dec 31, 2022 Dec 25, 2021 | Adjusted free cash flow $ (4,075) $ 1,927"] } };
  const cands = [{ ref: "F1.1", fid: "F1", text: filings.F1.results[0] }];
  const r = applyMatch(p, { verdict: "missed", evidence: [{ ref: "F1.1", quote: "Adjusted free cash flow $ (4,075) $ 1,927" }], actual_text: "$ (4,075)" }, filings, cands);
  assert.equal(r.status, "cant-verify");
  assert.equal(r.actual, undefined);
});

test("negative and flat in targets", () => {
  assert.deepEqual(parseNumbers("negative 2.0%").map((n) => n.value), [-2]);
  const t = parseTarget("negative 2.0%-to-flat", "percent", "range");
  assert.equal(t.kind, "range");
  assert.equal(t.lo, -0.02);
  assert.equal(t.hi, 0);
});

test("buyback guidance 'in addition to repurchasing shares equivalent to the proceeds' is net", () => {
  const passage = "During 2022, we also expect to repurchase approximately $500 million of shares in addition to repurchasing shares equivalent to the proceeds from the issuances of stock under our stock-based compensation plans.";
  const v = validatePromise(raw({ passage: "F1.1", quote: "During 2022, we also expect to repurchase approximately $500 million of shares", metric: "buybacks", target_text: "approximately $500 million", comparison: "point", period: { kind: "year", ends: "2022-12" } }), { F1: F({ filed: "2022-02-22", reportDate: "2021-12-31", forward: [passage] }) });
  assert.equal(v.net, true);
});

test("rare words (a product name) rank evidence above common ones", () => {
  const common = Array.from({ length: 30 }, (_, i) => `Apple total net sales increased during the quarter driven by iPhone and Services ${i}.`);
  const filings = { F1: { accession: "a", form: "8-K", filed: "2024-05-02", url: "u", results: [...common, "During the quarter, we were thrilled to launch Apple Vision Pro and to show the world the potential that spatial computing unlocks."] } };
  const p = { quote: "Apple Vision Pro, the Company's first spatial computer featuring its new visionOS, expected to be available in early calendar year 2024", metric: "launch", dateMade: "2023-11-03", deadline: { kind: "date", ends: "2024-03", date: "2024-03-31" } };
  const c = evidenceCandidates(p, filings);
  assert.match(c[0].text, /Vision Pro/);
});

test("an average gap that rounds to zero reads as matched", () => {
  const pr = (gap) => ({ status: "kept", metric: "expenses", target: { lo: 1, hi: 1, kind: "point", unit: "usd" }, gap });
  const r = trackRecord([pr(0.0003), pr(-0.0001)]);
  assert.match(r.gaps[0].text, /^Expenses matched guidance on average across 2 forecasts/);
});

// ── Repeats, one-time items, the Can't verify group ──────────

test("near-duplicate promises from different filings merge into the earliest, later ones listed as repeats", () => {
  const vp = (date, accession, quote) => ({ id: `${accession}:x`, quote, metric: "launch", measurable: false, target: null, adjusted: false,
    deadline: { kind: "date", ends: "2024-03", date: "2024-03-31" }, dateMade: date,
    filing: { accession, form: "10-K", filed: date, url: `https://www.sec.gov/${accession}`, label: "10-K" } });
  const out = mergeRepeats([
    vp("2024-02-02", "q1", "Apple Vision Pro, the Company's first spatial computer featuring its new visionOS, is expected to be available in early calendar year 2024"),
    vp("2023-11-03", "k", "Apple Vision Pro™, the Company’s first spatial computer featuring its new visionOS™, expected to be available in early calendar year 2024"),
    { ...vp("2023-11-03", "k", "We plan to open a new campus in Austin by the end of 2024"), id: "k:y", deadline: { kind: "date", ends: "2024-12", date: "2024-12-31" } },
  ]);
  assert.equal(out.length, 2);
  const v = out.find((p) => /Vision/.test(p.quote));
  assert.equal(v.dateMade, "2023-11-03", "earliest quote kept");
  assert.equal(v.repeats.length, 1);
  assert.equal(v.repeats[0].accession, "q1");
  assert.equal(out.find((p) => /Austin/.test(p.quote)).repeats, undefined);
});

test("a one-time explanation in the reporting filing becomes a note, validated word for word, and is counted separately", () => {
  const passage = "Absent the valuation allowance charge as of the enactment date, our full year 2025 effective tax rate would have decreased by 17 percentage points to 13%, compared to the reported effective tax rate of 30%.";
  const filings = {
    F1: { accession: "0001628280-26-003832", form: "8-K", filed: "2026-01-28", url: "https://www.sec.gov/Archives/edgar/data/1326801/000162828026003832/ex991.htm", results: [passage, "Revenue was $59.89 billion, an increase of 24% year-over-year."] },
    F2: { accession: "0001326801-25-000014", form: "8-K", filed: "2025-01-29", url: "u0", results: [] },
  };
  const p = { id: "t", quote: "we expect our full year 2025 tax rate to be in the range of 12-15%.", metric: "tax_rate", status: "missed",
    target: { lo: 0.12, hi: 0.15, kind: "range", unit: "percent" }, actual: { value: 0.3, unit: "percent", source: "filing" }, gap: 0.165,
    deadline: { kind: "year", ends: "2025-12", date: "2025-12-31" }, dateMade: "2025-01-29",
    evidence: [{ kind: "filing", accession: "0001628280-26-003832", quote: "compared to the reported effective tax rate of 30%", url: filings.F1.url }] };
  const cands = explanationCandidates(p, filings);
  assert.equal(cands.length, 1);
  assert.equal(cands[0].ref, "F1.1");
  const quote = "Absent the valuation allowance charge as of the enactment date, our full year 2025 effective tax rate would have decreased by 17 percentage points to 13%";
  const ok = applyExplanation(p, { ref: "F1.1", quote }, filings, cands);
  assert.equal(ok.oneTime.quote, quote);
  assert.equal(ok.status, "missed", "status unchanged");
  // An altered quote, or a reason that isn't a one-time item, is dropped.
  assert.equal(applyExplanation(p, { ref: "F1.1", quote: quote.replace("13%", "12%") }, filings, cands).oneTime, undefined);
  assert.equal(applyExplanation(p, { ref: "F1.1", quote: "compared to the reported effective tax rate of 30%" }, filings, cands).oneTime, undefined);
  // A full-year explanation doesn't explain a quarterly miss.
  const q4 = { ...p, deadline: { kind: "quarter", ends: "2025-12", date: "2025-12-31" } };
  assert.equal(applyExplanation(q4, { ref: "F1.1", quote }, filings, explanationCandidates(q4, filings)).oneTime, undefined);
  // Kept results aren't explained.
  assert.deepEqual(explanationCandidates({ ...p, status: "kept" }, filings), []);
  // Counted separately in the summary.
  const rec = trackRecord([ok, { ...p, id: "u", status: "missed" }]);
  assert.deepEqual(rec.oneTime, { missed: 1, partly: 0 });
  assert.match(summaryLine(rec, 40), /2 missed \(1 due to a one-time item\)/);
  assert.equal(hasForbiddenWords(summaryLine(rec, 40)), false);
});

test("the Can't verify group explains why in one line", () => {
  const cv = (adjusted, evidence = []) => ({ status: "cant-verify", adjusted, evidence });
  assert.equal(cantVerifyNote([cv(true), cv(true), cv(false, [{}]), cv(false), { status: "kept" }]),
    "4 promises couldn't be checked. 2 are the company's own adjusted figures, which later reports describe in a different way or not at all. 1 is mentioned later without a clear result. For 1, we couldn't find a clear result in later reports.");
  assert.equal(cantVerifyNote([{ status: "kept" }]), null);
});

// ── Track record score and the main view ──────────────────────

const res = (status, metric, ends, extra = {}) => ({ id: `${metric}-${ends}-${status}-${Math.random()}`, status, metric, quote: `${metric} promise for ${ends}`, deadline: { kind: "year", ends, date: `${ends}-28` }, dateMade: `${Number(ends.slice(0, 4)) - 1}-02-01`, evidence: [], ...extra });

test("score: kept 1, partly 0.5, missed 0 (0.5 with a one-time item), weighted by importance and recency", () => {
  const asOf = "2026-09-30";
  // Two revenue promises (×3), recent (×2): one kept, one missed → 50.
  const base = Array.from({ length: 4 }, () => res("kept", "revenue", "2026-03")).concat(Array.from({ length: 4 }, () => res("missed", "revenue", "2026-03")));
  const s = trackScore(base, { asOf });
  assert.equal(s.base, 50);
  assert.equal(s.score, 50);
  assert.equal(s.band, "Mixed record");
  // A miss explained by a one-time item counts 0.5.
  const ot = trackScore(base.map((p) => (p.status === "missed" ? { ...p, oneTime: { quote: "x" } } : p)), { asOf });
  assert.equal(ot.base, 75);
  assert.equal(ot.counts.missedOneTime, 4);
  // Importance: a kept revenue promise (×3) and a missed "other" one (×1) → 75.
  const imp = trackScore([...Array(4)].flatMap(() => [res("kept", "revenue", "2026-03"), res("missed", "other", "2026-03")]), { asOf });
  assert.equal(imp.base, 75);
  // Recency: kept recent (×2) and missed old (×1), same importance → 66.7.
  const rec = trackScore([...Array(4)].flatMap(() => [res("kept", "other", "2026-03"), res("missed", "other", "2021-03")]), { asOf });
  assert.ok(Math.abs(rec.base - 200 / 3) < 1e-9);
  assert.equal(importanceOf({ metric: "eps" }), 3);
  assert.equal(importanceOf({ metric: "capex" }), 2);
  assert.equal(importanceOf({ metric: "store_count" }), 1);
});

test("score: accuracy is closeness to guidance in both directions; revisions; capped at 15 points", () => {
  const asOf = "2026-09-30";
  const B = 1e9;
  const t = { lo: 10 * B, hi: 11 * B, kind: "range", unit: "usd" };
  const at = (v, status, extra = {}) => res(status, "revenue", "2026-03", { target: t, actual: { value: v * B, unit: "usd" }, ...extra });
  // Inside the range every time: +8.
  assert.equal(trackScore([...Array(8)].map(() => at(10.5, "kept")), { asOf }).accuracy.points, SCORE.accuracyMax);
  // Far above guidance (sandbagging, 20% over the top) counts the same as far below: −8 both ways.
  const high = trackScore([...Array(8)].map(() => at(13.2, "kept")), { asOf });
  const low = trackScore([...Array(8)].map(() => at(8, "missed")), { asOf });
  assert.equal(high.accuracy.points, -SCORE.accuracyMax);
  assert.equal(low.accuracy.points, -SCORE.accuracyMax);
  assert.equal(high.accuracy.above, 8);
  assert.equal(low.accuracy.below, 8);
  // At the Partly kept edge (5% past the range): 0. Capex counts too.
  const edge = trackScore([...Array(8)].map(() => res("kept", "capex", "2026-03", { target: t, actual: { value: 11.55 * B, unit: "usd" } })), { asOf });
  assert.ok(Math.abs(edge.accuracy.points) < 1e-9);
  // Ten cuts on revenue guidance: −12; with −8 accuracy the adjustment is capped at −15.
  const cuts = [...Array(8)].map((_, i) => at(8, "missed", i < 2 ? { chain: [{ change: "original", target: t }, ...Array(5).fill({ change: "lowered", target: t })] } : {}));
  const c = trackScore(cuts, { asOf });
  assert.equal(c.revisions.bad, 10);
  assert.equal(c.revisions.points, -SCORE.revisionMax);
  assert.equal(c.adjustment, -SCORE.adjustmentCap);
  assert.equal(c.score, 0);
  assert.equal(c.band, "Weak record");
  // Few revisions are scaled down: one cut is −12 × 1/5.
  const one = trackScore([...Array(8)].map((_, i) => at(10.5, "kept", i === 0 ? { chain: [{ change: "original", target: t }, { change: "lowered", target: t }] } : {})), { asOf });
  assert.ok(Math.abs(one.revisions.points + SCORE.revisionMax / 5) < 1e-9);
  // Raises never add points; they only dilute the share of cuts.
  const raises = trackScore([...Array(8)].map((_, i) => at(10.5, "kept", i < 2 ? { chain: [{ change: "original", target: t }, ...Array(5).fill({ change: "raised", target: t })] } : {})), { asOf });
  assert.equal(raises.revisions.good, 10);
  assert.equal(raises.revisions.points, 0);
  const mixed = trackScore([...Array(8)].map((_, i) => at(10.5, "kept", i === 0 ? { chain: [{ change: "original", target: t }, ...Array(3).fill({ change: "raised", target: t }), { change: "lowered", target: t }, { change: "lowered", target: t }] } : {})), { asOf });
  assert.ok(Math.abs(mixed.revisions.points + SCORE.revisionMax * 2 / 5) < 1e-9);
});

test("score: changed guidance is judged 70% on the final figure and 30% on the original", () => {
  const asOf = "2026-09-30";
  const orig = { lo: 4.19, hi: 4.19, kind: "point", unit: "usd_per_share" };
  const fin = { lo: 2.0, hi: 2.0, kind: "point", unit: "usd_per_share" };
  const cut = res("kept", "eps", "2026-03", { target: fin, actual: { value: 2.0, unit: "usd_per_share" }, chain: [{ change: "original", target: orig, date: "2025-01-26" }, { change: "lowered", target: fin, date: "2025-10-27" }] });
  const o = originalJudgement(cut);
  assert.equal(o.status, "missed");
  assert.equal(o.date, "2025-01-26");
  const s = trackScore([cut, ...[...Array(7)].map(() => res("kept", "eps", "2026-03"))], { asOf });
  // One of eight equal-weight promises counts 0.7 instead of 1.
  assert.ok(Math.abs(s.base - 100 * (7 + 0.7) / 8) < 1e-9);
  assert.deepEqual(s.changed, { n: 1, worse: 1 });
  // Reaffirmed guidance (same figure) is judged once.
  assert.equal(originalJudgement({ ...cut, chain: [{ change: "original", target: fin }, { change: "reaffirmed", target: fin }] }), null);
});

test("outlook rows without a scale merge into the sentence with the same figure", () => {
  const f = (acc, date) => ({ accession: acc, url: `u/${acc}`, label: `8-K ${date}` });
  const row = { id: "r", metric: "capex", quote: "Projected GAAP Purchases of Property, Plant and Equipment (2.2)", target: null, deadline: { kind: "year", ends: "2025-12" }, dateMade: "2025-10-21", filing: f("b", "2025-10-21") };
  const sentence = { id: "s", metric: "capex", quote: "We currently expect 2025 capital expenditures to be approximately $2.2 billion.", target: { lo: 2.2e9, hi: 2.2e9, kind: "point", unit: "usd", approx: true }, deadline: { kind: "year", ends: "2025-12" }, dateMade: "2025-05-01", filing: f("a", "2025-05-01") };
  const other = { ...row, id: "o", quote: "Projected Free Cash Flow (Non-GAAP) $ 9.2", metric: "free_cash_flow" };
  const out = mergeScaleless([sentence, row, other]);
  assert.deepEqual(out.map((p) => p.id), ["s", "o"]);
  assert.equal(out[0].repeats[0].quote, row.quote);
  // A different figure stays separate.
  assert.equal(mergeScaleless([sentence, { ...row, quote: "Projected capital expenditures (3.1)" }]).length, 2);
});

test("a result excluding an item the guidance didn't exclude is not used", () => {
  assert.equal(excludesMore("Free cash flow excluding the IRS tax litigation deposit (non-GAAP) was $10.8 billion", "The company expects to generate free cash flow (non-GAAP) of approximately $9.2 billion"), true);
  assert.equal(excludesMore("Free cash flow excluding the fairlife contingent consideration payment (non-GAAP) was $11.4 billion.", "free cash flow excluding the fairlife contingent consideration payment (non-GAAP) of approximately $9.5 billion"), false);
  assert.equal(excludesMore("Free cash flow was $4.7 billion", "free cash flow of approximately $9.2 billion"), false);
  // Unless the company re-based its guidance before the period ended to exclude the same item.
  const p = { quote: "free cash flow (non-GAAP) of approximately $9.2 billion", deadline: { kind: "year", ends: "2024-12", date: "2024-12-31" } };
  const item = excludedItem("Free cash flow excluding the IRS tax litigation deposit (non-GAAP) was $10.8 billion", p.quote);
  assert.equal(item.key, "litigation");
  const rebase = { quote: "The company expects to generate free cash flow excluding the IRS tax litigation deposit (non-GAAP) of approximately $9.2 billion.", filed: "2024-10-23" };
  assert.equal(rebasedGuidance(p, [rebase], item), rebase);
  assert.equal(rebasedGuidance(p, [{ ...rebase, filed: "2025-02-11" }], item), null);
  assert.match("Plus: IRS Tax Litigation Deposit 6,041", ONE_TIME);
  assert.match("excluding the fairlife contingent consideration payment", ONE_TIME);
});

test("score: bands, not enough data, and no trust wording", () => {
  const asOf = "2026-09-30";
  const seven = [...Array(7)].map(() => res("kept", "revenue", "2026-03"));
  const s = trackScore(seven, { asOf });
  assert.equal(s.score, null);
  assert.equal(s.enough, false);
  assert.equal(s.band, null);
  assert.match(s.lines.join(" "), /Not enough data/);
  const eight = trackScore([...seven, res("kept", "revenue", "2026-03")], { asOf });
  assert.equal(eight.score, 100);
  assert.equal(eight.band, "Strong record");
  const at = (k, m) => trackScore([...Array(k)].map(() => res("kept", "other", "2026-03")).concat([...Array(m)].map(() => res("missed", "other", "2026-03"))), { asOf });
  assert.equal(at(3, 1).band, null, "4 resolved: not enough");
  assert.equal(at(6, 2).band, "Strong record");   // 75
  assert.equal(at(5, 3).band, "Mixed record");    // 62.5 → 63
  assert.equal(at(3, 5).band, "Weak record");     // 37.5 → 38
  for (const text of [...eight.lines, ...SCORE.bands.map((b) => b.label)]) {
    assert.doesNotMatch(text, /trust/i);
    assert.equal(hasForbiddenWords(text), false);
  }
});

test("main view: ranked lists, headline and one-line items", () => {
  const list = [
    res("kept", "store_count", "2026-03"),
    res("kept", "revenue", "2024-12"),
    res("kept", "revenue", "2025-12"),
    res("kept", "capex", "2026-06"),
    res("missed", "eps", "2025-06"),
    res("partly", "other", "2026-06"),
    res("too-early", "revenue", "2027-12"),
    res("cant-verify", "revenue", "2025-12"),
  ];
  const ranked = rankPromises(list.filter((p) => p.status === "kept")).map((p) => `${p.metric} ${p.deadline.ends}`);
  assert.deepEqual(ranked, ["revenue 2025-12", "revenue 2024-12", "capex 2026-06", "store_count 2026-03"]);
  const { kept, missed } = mainLists(list);
  assert.equal(kept.length, 4);
  assert.deepEqual(missed.map((p) => p.status), ["missed", "partly"]);
  assert.ok(![...kept, ...missed].some((p) => ["too-early", "cant-verify"].includes(p.status)));
  assert.equal(headline(list), "Kept 4 of the 6 promises that can be measured (1 partly kept, 1 missed).");
  const B = 1e9;
  const line = oneLiner({ metric: "capex", status: "partly", target: { lo: 70 * B, hi: 72 * B, kind: "range", unit: "usd" }, adjusted: true, actual: { value: 72.22 * B, unit: "usd" }, deadline: { kind: "year", ends: "2025-12" } });
  assert.deepEqual(line, { promised: "Capital spending, year ending Dec 2025: forecast $70–72B (adjusted)", happened: "actual $72.22B" });
  const q = oneLiner({ metric: "launch", quote: "Apple Vision Pro is expected to be available in early calendar year 2024", deadline: { kind: "date", ends: "2024-03" }, evidence: [{ quote: "we were thrilled to launch Apple Vision Pro" }] });
  assert.equal(q.happened, "“we were thrilled to launch Apple Vision Pro”");
});

test("compact figures put the minus sign before the dollar sign", () => {
  assert.equal(compactTarget({ lo: -2.16, hi: -2.16, kind: "point", unit: "usd_per_share" }), "−$2.16");
  assert.equal(compactTarget({ lo: 0.2, hi: 0.25, kind: "range", unit: "usd_per_share" }), "$0.20–0.25");
  assert.equal(compactTarget({ lo: -4e9, hi: -4e9, kind: "point", unit: "usd" }), "−$4B");
  assert.equal(compactTarget({ lo: 60e9, hi: 65e9, kind: "range", unit: "usd" }), "$60–65B");
});

test("growth and strategy goals: their own group, word targets, investor and proxy sources", async () => {
  const { promiseGroup, groupCounts, groupLine, wordTarget, parseTarget, trackerFilings, filingLabel, isInvestor8K, INVESTOR_DOC } = await import("./promises.js");
  assert.equal(promiseGroup({ metric: "revenue", deadline: { kind: "year" } }), "financial");
  assert.equal(promiseGroup({ metric: "revenue_growth", deadline: { kind: "multi_year" } }), "goals");
  for (const m of ["store_count", "customers", "expansion", "segment", "deal", "launch", "cost_savings", "debt_reduction"]) assert.equal(promiseGroup({ metric: m }), "goals", m);
  assert.equal(promiseGroup({ metric: "eps", source: "proxy" }), "goals");
  assert.equal(promiseGroup({ metric: "other", target: { unit: "usd" }, deadline: { kind: "year" } }), "financial");
  assert.equal(promiseGroup({ metric: "other", deadline: { kind: "year" } }), "goals");
  const g = groupCounts([{ metric: "eps", status: "kept" }, { metric: "customers", status: "missed" }, { metric: "deal", status: "kept" }, { metric: "launch", status: "too-early" }]);
  assert.equal(g.financial.kept, 1);
  assert.equal(groupLine(g.goals), "1 kept, 0 partly kept, 1 missed of 2 with a result; 1 too early.");
  assert.deepEqual(wordTarget("high-teens net revenue growth"), { lo: 0.17, hi: 0.19, kind: "range", unit: "percent", words: true });
  assert.equal(wordTarget("double-digit growth").kind, "min");
  assert.deepEqual(parseTarget("mid-single-digit", "percent", "range"), { lo: 0.04, hi: 0.06, kind: "range", unit: "percent", words: true });
  const rows = [
    { form: "DEF 14A", accession: "a", filed: "2026-03-01", items: "" },
    { form: "8-K", accession: "b", filed: "2026-03-02", items: "7.01,9.01" },
    { form: "8-K", accession: "c", filed: "2026-03-03", items: "5.02" },
    { form: "8-K", accession: "d", filed: "2026-03-04", items: "2.02,9.01" },
  ];
  assert.deepEqual(trackerFilings(rows, { now: new Date("2026-12-01T00:00:00Z") }).map((r) => r.accession), ["d", "b", "a"]);
  assert.equal(filingLabel(rows[0]), "Proxy statement");
  assert.equal(filingLabel(rows[1]), "Investor presentation or letter");
  assert.equal(isInvestor8K(rows[3]), false);
  assert.ok(INVESTOR_DOC.test("Mastercard 2024 Investor Day"));
  assert.ok(INVESTOR_DOC.test("Dear Fellow Shareholders,"));
});

test("older promises count half; CEO changes from 8-K Item 5.02; data reasons", async () => {
  const { trackScore, namesNewCeo, dataReason, shortName } = await import("./promises.js");
  const p = (status, older) => ({ metric: "eps", status, dateMade: "2020-01-01", deadline: { date: "2020-12-31" }, ...(older ? { older: true } : {}) });
  const s = trackScore([p("kept"), p("missed", true)], { asOf: "2026-06-30" });
  assert.equal(Math.round(s.base), 67);
  assert.match(s.lines[0], /1 made more than five years ago, counted at half weight/);
  assert.equal(namesNewCeo("The Board of Directors appointed Michael Miebach as Chief Executive Officer, effective January 1, 2021."), true);
  assert.equal(namesNewCeo("Jane Doe will succeed John Roe as the Company's President and Chief Executive Officer."), true);
  assert.equal(namesNewCeo("The Company appointed Jane Doe as Chief Executive Officer of Mastercard Europe."), false);
  assert.equal(namesNewCeo("The Board elected John Smith as a director."), false);
  assert.equal(namesNewCeo("On December 6, 2018, the Board elected James Quincey, who currently serves as the Company’s President and Chief Executive Officer, to serve as Chairman of the Board"), false);
  assert.equal(namesNewCeo("Mr. Smith was appointed President of the Latin America Group in January 2013. James Quincey, the Company’s current President and Chief Executive Officer, will continue as Chief Executive Officer of the Company"), false);
  assert.equal(namesNewCeo("The appointment of a president and COO will allow Quincey, who has served as CEO since May 2017, to focus on strategy."), false);
  assert.equal(namesNewCeo("The Board appointed John Ternus, Apple’s Senior Vice President of Hardware Engineering, as Chief Executive Officer"), true);
  assert.equal(namesNewCeo("Mastercard’s Board of Directors (the “Board”) elected Michael Miebach, 52, to become the President & Chief\nExecutive Officer and a member of the Board"), true);
  assert.equal(namesNewCeo("Ajay Banga, Mastercard’s President and Chief Executive Officer, will transition from the role of Chief Executive Officer on December 31, 2020"), true);
  assert.equal(shortName("COCA COLA CO"), "Coca Cola");
  assert.equal(shortName("Mastercard Inc"), "Mastercard");
  assert.equal(shortName("Apple Inc."), "Apple");
  const none = [{ status: "cant-verify" }];
  assert.equal(dataReason("Mastercard Inc", none, { releases: 20, releasesWithPromises: 2 }), "Mastercard gives most of its forecasts on calls with investors, which FinModel can't read. Its reports from the last five years have few specific targets to check.");
  assert.match(dataReason("X Corp", [{ status: "too-early" }, { status: "too-early" }], {}), /haven't ended yet/);
  assert.equal(dataReason("X", Array.from({ length: 8 }, () => ({ status: "kept" }))), null);
});

test("proxy goals: target and result both from the quote, beating the goal is kept", async () => {
  const { proxyGoal, proxyPassages } = await import("./promises.js");
  const filings = { F1: { accession: "0001-26-1", form: "DEF 14A", filed: "2026-03-10", url: "u", proxy: ["Net revenue growth (currency-neutral) | Target 11% | Actual 13%", "Adjusted EPS | Target $15.20 | Actual $14.10"] } };
  const kept = proxyGoal({ passage: "F1.1", quote: "Net revenue growth (currency-neutral) | Target 11% | Actual 13%", metric: "revenue_growth", target_text: "11%", actual_text: "13%", unit: "percent", year: 2025 }, filings);
  assert.equal(kept.status, "kept");
  assert.equal(kept.source, "proxy");
  assert.equal(kept.deadline.ends, "2025-12");
  const missed = proxyGoal({ passage: "F1.2", quote: "Adjusted EPS | Target $15.20 | Actual $14.10", metric: "eps", target_text: "$15.20", actual_text: "$14.10", unit: "usd_per_share", year: 2025 }, filings);
  assert.equal(missed.status, "missed");
  assert.equal(proxyGoal({ passage: "F1.2", quote: "Adjusted EPS | Target $15.20", metric: "eps", target_text: "$15.20", actual_text: "$16.00", unit: "usd_per_share", year: 2025 }, filings), null, "result not in the quote");
  assert.equal(proxyGoal({ passage: "F1.1", quote: "Net revenue growth (currency-neutral) | Target 11% | Actual 13%", metric: "revenue_growth", target_text: "11%", actual_text: "13%", unit: "percent", year: 2031 }, filings), null, "year after the filing");
  assert.deepEqual(proxyPassages("Fiscal 2025 Fiscal 2024\nAnnual incentive plan: Net revenue target $ 28.0 billion actual $ 28.2 billion\nThe Compensation Committee met six times."), ["Fiscal 2025 Fiscal 2024 | Annual incentive plan: Net revenue target $ 28.0 billion actual $ 28.2 billion"]);
});

test("results under a 'reports results and updates guidance' headline are not promises; units must match", async () => {
  const { validatePromise, codeCheckable, parseTarget, proxyGoal } = await import("./promises.js");
  const f = { accession: "0000021344-25-1", form: "8-K", items: "2.02", filed: "2025-10-21", reportDate: "2025-10-21", url: "u",
    forward: ["Coca-Cola Reports Third Quarter 2025 Results and Updates Full Year Guidance: Operating Income Grew 63%; Full year guidance expects 2025 comparable EPS growth of 3%", "We expect operating income to grow 15% in 2026.", "Comparable net revenues are expected to include an approximate 4% currency headwind in 2025."] };
  const filings = { F1: f };
  assert.equal(validatePromise({ passage: "F1.1", quote: "and Updates Full Year Guidance: Operating Income Grew 63%", metric: "operating_income", measurable: true, target_text: "63%", unit: "percent", comparison: "point", period: { kind: "year", ends: "2025-12" } }, filings), null);
  const growth = validatePromise({ passage: "F1.2", quote: "We expect operating income to grow 15% in 2026.", metric: "operating_income", measurable: true, target_text: "15%", unit: "percent", comparison: "point", period: { kind: "year", ends: "2026-12" } }, filings);
  assert.equal(growth.target.unit, "percent");
  assert.equal(codeCheckable(growth), false, "a growth rate isn't compared with operating income in dollars");
  const fx = validatePromise({ passage: "F1.3", quote: "Comparable net revenues are expected to include an approximate 4% currency headwind in 2025.", metric: "revenue", measurable: true, target_text: "approximate 4%", unit: "percent", comparison: "point", period: { kind: "year", ends: "2025-12" } }, filings);
  assert.equal(fx, null, "a currency headwind isn't a promise");
  const g = { F1: { ...f, forward: ["Comparable EPS (Non-GAAP) Grew 7% to $0.84", "Based on current spot rates, we expect foreign currency exchange rate fluctuations will have an unfavorable impact on our full year 2025 net operating revenues.", "We expect to open 25 new stores in 2026."] } };
  assert.equal(validatePromise({ passage: "F1.1", quote: "Comparable EPS (Non-GAAP) Grew 7% to $0.84", metric: "eps", measurable: true, target_text: "$0.84", unit: "usd_per_share", comparison: "point", period: { kind: "year", ends: "2024-12" } }, g), null, "a past result");
  assert.equal(validatePromise({ passage: "F1.2", quote: g.F1.forward[1], metric: "other", measurable: false, target_text: null, period: { kind: "year", ends: "2025-12" } }, g), null, "outside conditions");
  assert.ok(validatePromise({ passage: "F1.3", quote: "We expect to open 25 new stores in 2026.", metric: "store_count", measurable: true, target_text: "25", unit: "count", comparison: "point", period: { kind: "year", ends: "2026-12" } }, g));
  assert.equal(parseTarget("1 billion people and 50 million micro and small businesses", "count", "point"), null);
  assert.deepEqual(parseTarget("$13.6-14.6 billion", "usd", "range"), { lo: 13.6e9, hi: 14.6e9, kind: "range", unit: "usd" });
  const pf = { F1: { accession: "a", form: "DEF 14A", filed: "2026-04-01", url: "u", proxy: ["Michael Miebach $1,000,000 200% $2,000,000 148.5% $2,970,000", "a corporate score of 135% of target"] } };
  assert.equal(proxyGoal({ passage: "F1.1", quote: "Michael Miebach $1,000,000 200% $2,000,000 148.5% $2,970,000", metric: "other", target_text: "200%", actual_text: "148.5%", unit: "percent", year: 2025 }, pf), null);
  assert.equal(proxyGoal({ passage: "F1.2", quote: "a corporate score of 135% of target", metric: "revenue_growth", target_text: "135%", actual_text: "135%", unit: "percent", year: 2025 }, pf), null);
});

test("CEO changes are read from 8-K Item 5.02 filings", async () => {
  const { ceoChanges } = await import("./promiseStore.js");
  const subs = { filings: { recent: {
    form: ["8-K", "8-K", "10-K"], accessionNumber: ["0001-20-1", "0001-21-1", "0001-21-2"], filingDate: ["2020-02-25", "2021-06-01", "2021-02-10"],
    reportDate: ["", "", ""], primaryDocument: ["ceo.htm", "dir.htm", "k.htm"], items: ["5.02,9.01", "5.02", ""],
  } } };
  const get = async (url) => (url.includes("submissions") ? subs
    : url.endsWith("ceo.htm") ? "<p>The Board elected Michael Miebach to become the President &amp; Chief Executive Officer, effective January 1, 2021.</p>"
      : url.endsWith("dir.htm") ? "<p>The Board elected Jane Doe as a director.</p>" : url.endsWith("index.json") ? { directory: { item: [] } } : null);
  const out = await ceoChanges(9, { get, db: null, now: new Date("2026-12-01T00:00:00Z") });
  assert.deepEqual(out.map((c) => c.filed), ["2020-02-25"]);
});

test("CEO changes date from when the new CEO takes over, not the announcement", async () => {
  const { ceoChange } = await import("./promises.js");
  assert.deepEqual(ceoChange("On April 20, 2026, Apple Inc. (“Apple”) announced that Tim Cook will transition from his role as Chief Executive Officer to Executive Chair of Apple’s Board of Directors (the “Board”), effective September 1, 2026 (the “Transition Date”). On April 17, 2026, the Board appointed John Ternus, Apple’s Senior Vice President of Hardware Engineering, as Chief Executive Officer and a member of the Board, in each case effective on the Transition Date."), { effective: "2026-09-01" });
  assert.deepEqual(ceoChange("Ajay Banga, 60, Mastercard’s President and Chief Executive Officer, will transition from the role of Chief Executive Officer on December 31, 2020 to the role of Executive Chairman of the Board of Directors of Mastercard, beginning January 1, 2021. On February 25, 2020, Mastercard’s Board of Directors (the “Board”) elected Michael Miebach, 52, to become the President & Chief Executive Officer and a member of the Board, effective January 1, 2021."), { effective: "2021-01-01" });
  assert.deepEqual(ceoChange("Henrique Braun, currently Executive Vice President and Chief Operating Officer of The Coca-Cola Company (the “Company”), will become Chief Executive Officer of the Company effective as of March 31, 2026."), { effective: "2026-03-31" });
  assert.equal(ceoChange("The Board elected Jane Doe as a director."), null);
  assert.deepEqual(ceoChange("The Board appointed Jane Doe as Chief Executive Officer."), { effective: null });
});

test("a sentence promising several products becomes one promise per product; a launch never mentioned again is missed", async () => {
  const { splitRespectively, silentLaunch } = await import("./promises.js");
  const quote = "the HomePod™ wireless speaker and in September 2017, announced AirPower™, a new wireless charging accessory, which are expected to be available in December 2017 and calendar year 2018, respectively.";
  const p = { id: "x", metric: "launch", quote, dateMade: "2017-11-03", deadline: { kind: "date", ends: "2017-12", date: "2017-12-31" }, filing: { label: "10-K" } };
  const parts = splitRespectively(p, ["Apple"]);
  assert.deepEqual(parts.map((x) => [x.item, x.deadline.ends]), [["HomePod", "2017-12"], ["AirPower", "2018-12"]]);
  assert.notEqual(parts[0].id, parts[1].id);
  assert.deepEqual(splitRespectively({ ...p, quote: "We expect to launch the Semi in 2025." }), [{ ...p, quote: "We expect to launch the Semi in 2025." }]);
  const filings = {
    F1: { filed: "2018-02-02", results: ["The Company began shipping iPhone X in November 2017 and iMac Pro in December 2017."], forward: [] },
    F2: { filed: "2018-05-02", results: ["The Company began shipping HomePod in February 2018."], forward: [] },
    F3: { filed: "2019-02-01", results: ["The Company released iPhone XS and Apple Watch Series 4 in September 2018."], forward: [] },
  };
  const air = silentLaunch({ ...parts[1], status: "cant-verify", evidence: [] }, filings, "2026-09-26");
  assert.equal(air.status, "missed");
  assert.equal(air.silent.withLaunches, 3);
  assert.equal(silentLaunch({ ...parts[0], status: "cant-verify", evidence: [] }, filings, "2026-09-26"), null, "HomePod is mentioned later");
  assert.equal(silentLaunch({ ...parts[1], status: "cant-verify", evidence: [] }, filings, "2019-06-30"), null, "less than a year after the date");
  assert.equal(silentLaunch({ ...p, quote: "macOS Sonoma is expected to be available in the fall of 2023.", status: "cant-verify", evidence: [] }, filings, "2026-09-26"), null, "only items split from a sentence promising several");
});

test("amounts owed (tax payments, settlements) are not goals; tax rate guidance is", async () => {
  const { validatePromise } = await import("./promises.js");
  const f = { F1: { accession: "a", form: "10-Q", filed: "2024-05-02", reportDate: "2024-03-29", url: "u", forward: [
    "We expect the payment to be made at that time related to the 2007 through 2009 tax years, which is included in the above estimate of the potential aggregate incremental tax and interest liability, would be approximately $5.9 billion.",
    "We expect our effective tax rate for 2024 to be approximately 18.6%.",
    "During 2025, we expect to pay the remaining milestone payment related to the acquisition of fairlife.",
  ] } };
  const raw = (n, extra) => ({ passage: `F1.${n}`, quote: f.F1.forward[n - 1], period: { kind: "year", ends: "2024-12" }, ...extra });
  assert.equal(validatePromise(raw(1, { metric: "other", measurable: true, target_text: "approximately $5.9 billion", unit: "usd", comparison: "point" }), f), null);
  assert.equal(validatePromise(raw(3, { metric: "other", measurable: false }), f), null);
  assert.ok(validatePromise(raw(2, { metric: "tax_rate", measurable: true, target_text: "approximately 18.6%", unit: "percent", comparison: "point" }), f).target);
  const g = { F1: { ...f.F1, forward: ["The company expects to generate free cash flow excluding the fairlife contingent consideration payment (non-GAAP) of at least $9.8 billion."] } };
  assert.ok(validatePromise({ passage: "F1.1", quote: g.F1.forward[0], metric: "free_cash_flow", measurable: true, target_text: "at least $9.8 billion", unit: "usd", comparison: "at_least", period: { kind: "year", ends: "2025-12" } }, g), "guidance that only excludes a payment stays");
});

test("a promise's matching answer is cached on its own: other promises never change it", async () => {
  const { matchKey } = await import("./promiseStore.js");
  const mk = (id, q) => ({ p: { id, key: "p9", quote: q, dateMade: "2017-05-02", filing: { label: "Earnings release" }, deadline: { ends: "2019-03" }, metric: "buybacks" }, cands: [{ ref: "E1", filed: "2018-11-05", text: "raised the total size of the program to $300 billion" }] });
  const a = mk("a", "Apple plans to spend a cumulative total of $300 billion by the end of March 2019.");
  assert.equal(matchKey("SYS", a), matchKey("SYS", { ...a, p: { ...a.p, key: "p3" } }), "batch position doesn't matter");
  assert.notEqual(matchKey("SYS", a), matchKey("SYS", { ...a, cands: [] }), "different evidence, different answer");
  assert.notEqual(matchKey("SYS", a), matchKey("OTHER", a));
});

test("finishing a buyback program is not a new spending target; a goal said again is not a result", async () => {
  const { validatePromise, restatedOnly } = await import("./promises.js");
  const f = { F1: { accession: "a", form: "10-Q", filed: "2018-05-01", reportDate: "2018-03-31", url: "u", forward: ["The Company will complete the execution of the previous $210 billion share repurchase authorization during the third fiscal quarter."] } };
  const p = validatePromise({ passage: "F1.1", quote: f.F1.forward[0], metric: "buybacks", measurable: true, target_text: "$210 billion", unit: "usd", comparison: "point", period: { kind: "quarter", ends: "2018-06" } }, f);
  assert.ok(p);
  assert.equal(p.target, null);
  const goal = { status: "kept", quote: "we maintain our target of reaching a net cash neutral position over time", evidence: [{ quote: "We also returned over $30 billion to shareholders during the quarter as we maintain our target of reaching a net cash neutral position over time." }] };
  assert.equal(restatedOnly(goal).status, "cant-verify");
  assert.equal(restatedOnly({ ...goal, evidence: [{ quote: "We reached a net cash neutral position in 2024." }] }), null);
});

test("the same multi-year program said different ways is one promise, kept only when completed", async () => {
  const { mergePrograms, programOutcome, programName } = await import("./promises.js");
  const fl = (label) => ({ label, url: "u", accession: "a" });
  const usd = { text: "$300 billion", lo: 300e9, hi: 300e9, unit: "usd" };
  const a = { id: "a", metric: "buybacks", dateMade: "2017-05-02", filing: fl("Earnings release"), deadline: { kind: "date", ends: "2019-03", date: "2019-03-31" }, target: usd, quote: "Under the expanded program, Apple plans to spend a cumulative total of $300 billion by the end of March 2019." };
  const b = { id: "b", metric: "buybacks", dateMade: "2017-11-03", filing: fl("10-K"), deadline: { kind: "multi_year", ends: "2019-03", date: "2019-03-31" }, target: usd, quote: "In May 2017, the Company announced an increase to its capital return program by raising the expected total size of the program from $250 billion to $300 billion through March 2019." };
  const c = { id: "c", metric: "other", dateMade: "2017-11-03", filing: fl("10-K"), deadline: { kind: "date", ends: "2019-03", date: "2019-03-31" }, target: null, quote: "The Company expects to execute its capital return program by the end of March 2019 by paying dividends and dividend equivalents, repurchasing shares and remitting withheld taxes." };
  const short = { id: "d", metric: "buybacks", dateMade: "2018-05-01", filing: fl("10-Q"), deadline: { kind: "quarter", ends: "2018-06", date: "2018-06-30" }, target: null, quote: "The Company will complete the execution of the previous $210 billion share repurchase authorization during the third fiscal quarter." };
  assert.deepEqual(programName(c.quote), ["capital return"]);
  const out = mergePrograms([a, b, c, short]);
  assert.equal(out.length, 2);
  const m = out.find((p) => p.program);
  assert.equal(m.id, "a");
  assert.equal(m.sameProgram, 2);
  assert.deepEqual(m.repeats.map((r) => r.quote.slice(0, 20)), [b.quote.slice(0, 20), c.quote.slice(0, 20)]);
  assert.ok(out.includes(short), "a one-quarter promise isn't a multi-year program");
  const progress = { ...m, status: "kept", evidence: [{ filed: "2019-05-01", quote: "Cash used in financing activities of $43.1 billion during the six months ended March 30, 2019 consisted primarily of cash used to repurchase common stock of $32.5 billion" }] };
  assert.equal(programOutcome(progress).status, "cant-verify");
  assert.equal(programOutcome({ ...progress, evidence: [{ filed: "2019-05-01", quote: "The $300 billion capital return program was completed in the second quarter of 2019." }] }), null);
  assert.equal(programOutcome({ ...progress, status: "missed", evidence: [{ filed: "2018-05-01", quote: "Through March 2018, Apple has returned $275 billion to shareholders." }] }).status, "cant-verify", "partway figures aren't a miss");
});

test("units: a dollar target uses the units the filing states; size is only the fallback", async () => {
  const { validatePromise, unitStatements, unitsAt, passageUnits } = await import("./promises.js");
  const sentence = "We expect to spend approximately $4,400 to $4,600 during fiscal 2024.";
  const raw = { passage: "F1.1", quote: sentence, metric: "capex", measurable: true, target_text: "approximately $4,400 to $4,600", unit: "usd", comparison: "range", period: { kind: "year", ends: "2024-08" } };
  const filing = (scales) => ({ F1: { accession: "a", form: "10-Q", filed: "2024-03-07", reportDate: "2024-02-18", url: "u", forward: [sentence], scales } });
  // Stated in millions (COST): $4.4B to $4.6B.
  let p = validatePromise(raw, filing(["millions"]));
  assert.equal(p.target.lo, 4.4e9);
  assert.equal(p.target.scaleStated, "millions");
  // Stated in thousands: $4.4M, not millions just because the number is small.
  p = validatePromise(raw, filing(["thousands"]));
  assert.equal(p.target.lo, 4.4e6);
  // Nothing stated: the size rule.
  p = validatePromise(raw, filing([]));
  assert.equal(p.target.lo, 4.4e9);
  assert.equal(p.target.scaleAssumed, "millions");
  // A figure with its own scale word is left alone; per-share figures too.
  p = validatePromise({ ...raw, quote: "We expect capital expenditures of $145.0 million in 2024.", target_text: "$145.0 million", comparison: "about" }, { F1: { ...filing(["thousands"]).F1, forward: ["We expect capital expenditures of $145.0 million in 2024."] } });
  assert.equal(p.target.lo, 145e6);
  // Reading the statements: general ones cover prose; a bare table header only nearby rows.
  const text = "(in thousands) Shares 1,000 " + ".".repeat(5000) + " (dollars in millions, except per share data) We intend to spend $5,000 in 2026. (in thousands) Restaurants 100";
  const st = unitStatements(text);
  assert.deepEqual(st.map((s) => [s.scale, s.general]), [["thousands", false], ["millions", true], ["thousands", false]]);
  assert.deepEqual(passageUnits(text, ["We intend to spend $5,000 in 2026.", "Restaurants 100", "Shares 1,000"]), ["millions", "thousands", "thousands"]);
  assert.equal(unitsAt(st, 4000), null, "a bare header far away doesn't reach");
  assert.equal(unitsAt([], 10), null);
});

test("an increase to revenue isn't a revenue target; a result 20x off the target isn't judged", async () => {
  const { validatePromise, actualFor } = await import("./promises.js");
  const f = (q) => ({ F1: { accession: "a", form: "10-K", filed: "2024-10-09", reportDate: "2024-09-01", url: "u", forward: [q], scales: ["millions"] } });
  const q1 = "We expect these fee changes to increase revenues approximately $370 over the next two years.";
  const p1 = validatePromise({ passage: "F1.1", quote: q1, metric: "revenue", measurable: true, target_text: "approximately $370", unit: "usd", comparison: "about", period: { kind: "year", ends: "2026-08" } }, f(q1));
  assert.equal(p1?.target ?? null, null);
  const rows = [{ period_type: "FY", period_end: "2025-08-31", revenue: 275e9 }];
  assert.equal(actualFor({ metric: "revenue", target: { lo: 190e6, hi: 190e6, unit: "usd" }, deadline: { kind: "year", ends: "2025-08" } }, rows), null);
  assert.equal(actualFor({ metric: "revenue", target: { lo: 270e9, hi: 280e9, unit: "usd" }, deadline: { kind: "year", ends: "2025-08" } }, rows).value, 275e9);
});

test('"up to N" is a ceiling: going over it is kept where more is better, and a later figure under it isn\'t a cut', () => {
  const upTo = (n) => ({ lo: n, hi: n, kind: "max", unit: "count" });
  const point = (n) => ({ lo: n, hi: n, kind: "point", unit: "count" });
  assert.equal(numericStatus(upTo(28), 30, "store_count"), "kept");
  assert.equal(numericStatus(upTo(35), 28, "store_count"), "kept");
  assert.equal(numericStatus({ ...upTo(100), unit: "usd" }, 130, "capex"), "missed"); // spending over a ceiling isn't better
  assert.equal(guidanceDistance(upTo(35), 28), 0);
  assert.ok(guidanceDistance(upTo(28), 30) > 0);
  assert.equal(revisionKind(upTo(35), point(33)), "narrowed");
  assert.equal(revisionKind(upTo(29), point(29)), "reaffirmed");
  assert.equal(revisionKind(upTo(28), point(33)), "raised");
  // Between two exact figures a lower one is still a cut.
  assert.equal(revisionKind(point(33), point(29)), "lowered");
});
