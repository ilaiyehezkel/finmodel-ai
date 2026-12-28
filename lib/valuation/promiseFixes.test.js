import test from "node:test";
import assert from "node:assert/strict";
import {
  isAccountingEstimate, madeAfterDeadline, noScoreReason,
  applyMatch, countSubject, closuresFor, reconciliationBlocks, reconciliationExplanation, applyExplanation, oneTimeHelps,
  explanationCandidates, coveredYears, splitMultiYear, buildChains, mainLists, revisionStats, trackScore, statusNote,
  codeGuidance, validatePromise, applyEvent, eventDate, oneTimeSize, spreadExplanations, sizedExplanation, groupEvents, subjectOf, factsLine, mergeByEvidence, isAccountingSchedule, correctedTracker, trackRecord,
} from "./promises.js";

// ── 1. Counts: same unit, net new ──

const FWRG = "Opened 64 system-wide restaurants (55 company-owned and 9 franchise-owned) across 23 states, resulting in a total of 633 system-wide restaurants (560 company-owned and 73 franchise-owned) across 32 states";
const store = (quote, text, lo, hi) => ({ quote, metric: "store_count", target: { lo, hi, kind: "range", unit: "count", text }, deadline: { kind: "year", ends: "2025-12", date: "2025-12-31" } });
const NET = store("Management intends to open 59 to 64 net new system-wide restaurants in 2025.", "59 to 64", 59, 64);
const release = { accession: "a1", form: "8-K", filed: "2026-02-20", url: "u1", results: [FWRG] };
const tenK = { accession: "a2", form: "10-K", filed: "2026-03-01", url: "u2", results: ["During 2025, there were 64 system-wide new restaurant openings (55 company-owned and nine franchise-owned), and three closures."] };
const match = (p, at, filings) => applyMatch(p, { verdict: "kept", evidence: [{ ref: "F1.1", quote: FWRG }], actual_text: at }, filings, [{ ref: "F1.1", fid: "F1", text: FWRG }]);

test("count: 23 states is not a restaurant count; the figure must count the same thing", () => {
  assert.deepEqual([...countSubject(NET)].sort(), ["restaurant", "system-wide"]);
  const plain = store("We plan to open 59 to 64 system-wide restaurants in 2025.", "59 to 64", 59, 64);
  const r = match(plain, "23", { F1: release });
  assert.equal(r.actual.value, 64, "64 system-wide restaurants, not 23 states");
  assert.equal(r.status, "kept");
  // A company-owned promise takes the company-owned figure, not the system-wide one.
  const own = store("We expect to open between 55 to 58 company-owned restaurants and 7 to 9 franchise-owned restaurants during 2025.", "between 55 to 58 company-owned restaurants", 55, 58);
  assert.equal(match(own, "64 system-wide restaurants", { F1: release }).actual.value, 55);
  // Nothing in the evidence counts restaurants: can't verify.
  const states = applyMatch(plain, { verdict: "kept", evidence: [{ ref: "F1.1", quote: "We now operate across 23 states" }], actual_text: "23" }, { F1: { ...release, results: ["We now operate across 23 states"] } }, [{ ref: "F1.1", fid: "F1", text: "We now operate across 23 states" }]);
  assert.equal(states.status, "cant-verify");
});

test("count: net new guidance uses openings minus closures, and says which was used", () => {
  const net = match(NET, "23", { F1: release, F2: tenK });
  assert.equal(net.actual.value, 61);
  assert.equal(net.actual.basis, "net");
  assert.match(net.actual.basisText, /64 opened − 3 closed = 61 net new/);
  assert.ok(net.evidence.some((e) => /three closures/.test(e.quote)), "the closures sentence is shown as evidence");
  assert.match(statusNote(net), /Net new: 64 opened − 3 closed/);
  // Reworded evidence: the number of restaurants, not of states, whatever the order.
  const reworded = "64 system-wide restaurants opened across 23 states";
  const rw = applyMatch(NET, { verdict: "kept", evidence: [{ ref: "F1.1", quote: reworded }], actual_text: reworded }, { F1: { ...release, results: [reworded] }, F2: tenK }, [{ ref: "F1.1", fid: "F1", text: reworded }]);
  assert.equal(rw.actual.value, 61);
  const open = match(NET, "64 system-wide restaurants", { F1: release });
  assert.equal(open.actual.value, 64);
  assert.equal(open.actual.basis, "openings");
  assert.match(open.note, /openings, not net new/);
  // Closure wording variants; quarterly and forward-looking sentences don't count.
  const year = (t) => closuresFor(NET, { F2: { ...tenK, results: [t] } })?.n ?? null;
  assert.equal(year("Three company-owned restaurants closed in 2025."), 3);
  assert.equal(year("During 2025, the Company opened 51 new restaurants and we closed one company-owned restaurant."), 1);
  assert.equal(year("Opened 16 system-wide restaurants in the first quarter of 2025, with 1 planned closure"), null);
  assert.equal(year("In 2025 we expect 2 closures."), null);
});

// ── 2. One-time check from the reconciliation table ──

const RECON = [
  "Supplemental Reconciliations",
  "(In Millions, Except Per Share Amounts; Unaudited) Jun 27, 2026 Jun 28, 2025",
  "GAAP earnings (loss) per share attributable to Intel—diluted $ (2.16) $ (0.67)",
  "Share-based compensation 0.13 0.15",
  "Restructuring and other charges 0.03 0.43",
  "(Gains) losses on mark-to-market of Escrowed Shares 2.45 —",
  "Income tax effects (0.05) 0.07",
  "Non-GAAP earnings (loss) per share attributable to Intel—diluted $ 0.42 $ (0.10)",
].join("\n");
const eps = (adjusted, lo, status, value) => ({ quote: "Business Outlook: Q2 2026 GAAP Non-GAAP | Earnings (Loss) Per Share Attributable to Intel—Diluted $0.08 $0.20", metric: "eps", adjusted, status, target: { lo, hi: lo, kind: "point", unit: "usd_per_share", text: `$${lo}` }, actual: { value }, deadline: { kind: "quarter", ends: "2026-06", date: "2026-06-27" } });

test("one-time: a GAAP miss with its non-GAAP version kept reads the release's reconciliation table", () => {
  const blocks = reconciliationBlocks(RECON);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].metric, "eps");
  assert.equal(blocks[0].gaap, -2.16);
  assert.equal(blocks[0].nonGaap, 0.42);
  const gaap = eps(false, 0.08, "missed", -2.16);
  const filings = { F1: { accession: "x", form: "8-K", filed: "2026-07-23", url: "u", reconciliation: blocks } };
  const r = reconciliationExplanation(gaap, [gaap, eps(true, 0.2, "kept", 0.42)], filings);
  assert.equal(r.item, "(Gains) losses on mark-to-market of Escrowed Shares");
  assert.equal(r.amount, 2.45);
  assert.ok(Math.abs(r.adjusted - 0.29) < 1e-9);
  assert.match(r.note, /closer to the \$0\.08 guided/);
  // Only when the non-GAAP version was kept.
  assert.equal(reconciliationExplanation(gaap, [gaap, eps(true, 0.2, "missed", 0.1)], filings), null);
  // Not when the table's GAAP figure is another period's.
  assert.equal(reconciliationExplanation(eps(false, 0.08, "missed", -1.5), [eps(false, 0.08, "missed", -1.5), eps(true, 0.2, "kept", 0.42)], filings), null);
});

test("one-time: every missed result with a passage naming a one-time item is checked (one shared word is enough)", () => {
  const p = { status: "missed", quote: "We expect gross margin of 40% for 2025.", metric: "gross_margin", deadline: { kind: "year", ends: "2025-12", date: "2025-12-31" }, evidence: [] };
  const filings = { F1: { accession: "b", form: "10-K", filed: "2026-02-10", results: ["Gross margin was reduced by a one-time inventory charge."] } };
  assert.equal(explanationCandidates(p, filings).length, 1);
});

// ── 3. One-time credit only when it helps ──

test("one-time credit only when taking the item out moves the result toward guidance", () => {
  const tax = { metric: "tax_rate", quote: "We expect an effective tax rate of 19% for 2022.", target: { lo: 0.19, hi: 0.19, kind: "point", unit: "percent" }, actual: { value: 0.181 }, status: "missed", deadline: { kind: "year", ends: "2022-12", date: "2022-12-31" } };
  assert.equal(oneTimeHelps(tax, "The effective tax rate included a net tax charge of $375 million related to a tax litigation matter."), false, "the charge raised the rate; removing it moves further below 19%");
  assert.equal(oneTimeHelps({ ...tax, actual: { value: 0.21 } }, "The effective tax rate included a net tax charge related to a tax litigation matter."), true);
  assert.equal(oneTimeHelps(tax, "absent the charge, our effective tax rate would have been 18.5%"), true, "the company's own adjusted figure decides");
  const pension = { metric: "expenses", target: { lo: 81e6, hi: 81e6, kind: "point", unit: "usd" }, actual: { value: 121e6 } };
  assert.equal(oneTimeHelps(pension, "which included charges of $27 million and $11 million for special termination benefits and a curtailment loss"), true);
  const filings = { F1: { accession: "k", form: "10-K", filed: "2023-02-20", url: "u", results: ["Includes net tax charges of $375 million (or a 3.0 percent impact on our effective tax rate) related to changes in tax laws."] } };
  const cands = [{ ref: "F1.1", fid: "F1", text: filings.F1.results[0] }];
  const out = applyExplanation(tax, { ref: "F1.1", quote: filings.F1.results[0] }, filings, cands);
  assert.equal(out.oneTime, undefined);
  assert.match(out.oneTimeNotCredited.reason, /further from guidance/);
  // A Q1 item doesn't explain Q2.
  const q2 = eps(false, 0.08, "missed", -2.16);
  const q1 = "net loss attributable to non-controlling interests was driven by a non-cash goodwill impairment charge in Q1 2026";
  assert.equal(applyExplanation(q2, { ref: "F1.1", quote: q1 }, { F1: { ...filings.F1, results: [q1] } }, [{ ref: "F1.1", fid: "F1", text: q1 }]).oneTime, undefined);
});

// ── 4. Multi-year guidance ──

const capex = (date, acc, quote, text, lo, hi, ends, kind = "range") => ({
  id: `${acc}:${text}`, quote, metric: "capex", adjusted: false, measurable: true, dateMade: date,
  target: { lo, hi, kind, unit: "usd", text }, deadline: { kind: "multi_year", ends, date: `${ends}-31` },
  filing: { accession: acc, form: "10-Q", filed: date, url: `u/${acc}`, label: "10-Q" },
});

test("multi-year guidance becomes one promise per year, each in that year's chain", () => {
  const a = capex("2022-07-25", "q1", "we currently expect our capital expenditures to be between $6.00 to $8.00 billion in 2022 and each of the next two fiscal years.", "between $6.00 to $8.00 billion", 6e9, 8e9, "2024-12");
  assert.deepEqual(coveredYears(a), [2022, 2023, 2024]);
  assert.deepEqual(coveredYears({ ...a, quote: "be between $8.00 to $10.00 billion in each of the following two fiscal years", target: { ...a.target, text: "between $8.00 to $10.00 billion" }, deadline: { ends: "2026-12" } }), [2025, 2026]);
  const parts = splitMultiYear(a);
  assert.deepEqual(parts.map((p) => p.deadline.ends), ["2022-12", "2023-12", "2024-12"]);
  assert.ok(parts.every((p) => p.deadline.kind === "year" && p.multiYear.from === 2022 && p.multiYear.to === 2024));
  const later = { ...capex("2024-07-24", "q2", "we currently expect our capital expenditures to exceed $10.00 billion in 2024", "exceed $10.00 billion", 10e9, 10e9, "2024-12", "at_least"), deadline: { kind: "year", ends: "2024-12", date: "2024-12-31" } };
  const chains = buildChains([...parts, later]);
  const y2024 = chains.find((p) => p.deadline.ends === "2024-12");
  assert.equal(y2024.chain.length, 2);
  assert.equal(y2024.chain[1].change, "raised");
  assert.equal(y2024.target.text, "exceed $10.00 billion");
  assert.equal(chains.filter((p) => p.deadline.ends === "2022-12").length, 1);
});

// ── 5 and 6. Lists and counts ──

const done = (status, metric, date) => ({ status, metric, deadline: { date }, dateMade: date, quote: "", id: `${status}${metric}${date}` });

test("biggest promises missed: Missed first, then Partly kept", () => {
  const list = [done("partly", "revenue", "2025-12-31"), done("partly", "eps", "2025-09-30"), done("missed", "launch", "2024-12-31"), done("missed", "other", "2023-12-31"), done("kept", "eps", "2025-12-31")];
  assert.deepEqual(mainLists(list).missed.map((p) => p.status), ["missed", "missed", "partly", "partly"]);
});

test("the headline and the score breakdown count revisions the same way", () => {
  const t = (lo) => ({ lo, hi: lo, kind: "point", unit: "usd" });
  const chain = (metric, ...los) => ({ metric, status: "kept", target: t(los[los.length - 1]), actual: { value: los[los.length - 1] }, deadline: { date: "2025-12-31" }, chain: los.map((lo, i) => ({ target: t(lo), change: i === 0 ? "original" : los[i] > los[i - 1] ? "raised" : "lowered" })) });
  const list = [chain("revenue", 10, 12), chain("expenses", 10, 8), chain("capex", 5, 6), chain("revenue", 10, 9)];
  const stats = revisionStats(list);
  const s = trackScore(list);
  assert.equal(s.revisions.figures, stats.figures);
  assert.deepEqual(s.revisions.kinds, stats.kinds);
  assert.equal(stats.kinds.raised, 2);
  assert.equal(stats.kinds.lowered, 2);
  assert.equal(s.revisions.cuts, 1, "only the revenue cut; lowering expenses isn't a cut, capex has no better direction");
  const line = s.lines.find((l) => l.startsWith("Revisions"));
  assert.match(line, /4 guided figures, 4 revisions: 2 raised, 2 lowered/);
  assert.match(stats.text, /There were 4 changes: 2 raised, 2 lowered/);
});

test("a reported figure matches its table row whatever the spacing", () => {
  const row = "Non-GAAP earnings (loss) per share attributable to Intel—diluted $ 0.13 $ 0.54";
  const p = { quote: "non-GAAP EPS attributable to Intel of $0.12", metric: "eps", adjusted: true, target: { lo: 0.12, hi: 0.12, kind: "point", unit: "usd_per_share", text: "$0.12" }, deadline: { kind: "quarter", ends: "2024-12", date: "2024-12-28" } };
  const r = applyMatch(p, { verdict: "kept", evidence: [{ ref: "F1.1", quote: row }], actual_text: "$0.13" }, { F1: { accession: "a", form: "8-K", filed: "2025-01-30", url: "u", results: [row] } }, [{ ref: "F1.1", fid: "F1", text: row }]);
  assert.equal(r.actual.value, 0.13);
  // The evidence quote itself may be spaced differently too.
  const r2 = applyMatch(p, { verdict: "kept", evidence: [{ ref: "F1.1", quote: "Non-GAAP earnings (loss) per share attributable to Intel—diluted $0.13" }], actual_text: "$0.13" }, { F1: { accession: "a", form: "8-K", filed: "2025-01-30", url: "u", results: [row] } }, [{ ref: "F1.1", fid: "F1", text: row }]);
  assert.equal(r2.actual.value, 0.13);
});

// ── Capex guidance read in code; one chain per year ──

const TSLA_CAPEX = [
  ["2022-01-31", "we currently expect our capital expenditures to be between $5.00 to $7.00 billion in 2022 and each of the next two fiscal years."],
  ["2022-07-25", "we currently expect our capital expenditures to be between $6.00 to $8.00 billion in 2022 and each of the next two fiscal years."],
  ["2023-01-31", "we currently expect our capital expenditures to be between $6.00 to $8.00 billion in 2023 and between $7.00 to $9.00 billion in each of the following two fiscal years."],
  ["2023-04-24", "we currently expect our capital expenditures to be between $7.00 to $9.00 billion in 2023 and in each of the following two fiscal years."],
  ["2023-10-23", "we currently expect our capital expenditures to exceed $9.00 billion in 2023 and be between $7.00 to $9.00 billion in each of the following two fiscal years."],
  ["2024-01-29", "we currently expect our capital expenditures to exceed $10.00 billion in 2024 and be between $8.00 to $10.00 billion in each of the following two fiscal years."],
];

test("capex guidance sentences: one figure for this year, another for later years, each year its own chain", () => {
  assert.deepEqual(codeGuidance(TSLA_CAPEX[4][1]).map((g) => [g.target_text, g.comparison, g.period.kind, g.period.ends]), [
    ["exceed $9.00 billion", "at_least", "year", "2023-12"],
    ["between $7.00 to $9.00 billion", "range", "multi_year", "2025-12"],
  ]);
  assert.deepEqual(codeGuidance(TSLA_CAPEX[3][1]).map((g) => [g.period.kind, g.period.ends]), [["multi_year", "2025-12"]]);
  const valid = [];
  TSLA_CAPEX.forEach(([filed, text], i) => {
    const f = { accession: `a${i}`, form: "10-Q", filed, reportDate: filed, url: "u", forward: [text] };
    for (const g of codeGuidance(text)) valid.push(...splitMultiYear(validatePromise({ ...g, passage: "F1.1" }, { F1: f })));
  });
  const chains = buildChains(valid);
  const y = (yr) => chains.find((p) => p.deadline.ends === `${yr}-12`);
  assert.deepEqual(y(2023).chain.map((c) => c.target.text), ["between $5.00 to $7.00 billion", "between $6.00 to $8.00 billion", "between $7.00 to $9.00 billion", "exceed $9.00 billion"]);
  assert.deepEqual(y(2024).chain.map((c) => c.target.text), ["between $5.00 to $7.00 billion", "between $6.00 to $8.00 billion", "between $7.00 to $9.00 billion", "exceed $10.00 billion"]);
  assert.deepEqual(y(2022).chain.map((c) => c.target.text), ["between $5.00 to $7.00 billion", "between $6.00 to $8.00 billion"]);
  assert.equal(chains.filter((p) => p.deadline.ends < "2022-12").length, 0);
});

// ── Launch and timing promises: status from facts ──

test("launch status is set in code from the date and scale facts", () => {
  const p = { metric: "launch", quote: "Semi production to begin by end of 2025.", deadline: { kind: "year", ends: "2025-12", date: "2025-12-31" } };
  const ev = (quote, extra) => {
    const filings = { F1: { accession: "a", form: "8-K", filed: "2026-01-28", reportDate: "2026-01-28", url: "u", results: [quote] } };
    return applyEvent(p, { evidence: [{ ref: "F1.1", quote }], ...extra }, filings, [{ ref: "F1.1", fid: "F1", text: quote }], { asOf: "2026-09-30" });
  };
  const full = ev("In December 2025, we began volume production of the Semi.", { happened: "yes", date_text: "In December 2025", scale: "full", scale_text: "began volume production" });
  assert.equal(full.status, "kept");
  assert.equal(full.facts.date, "2025-12-31");
  assert.match(statusNote(full), /Happened: “In December 2025” \(2025-12-31\), due 2025-12-31\. Scale: full/);
  assert.equal(ev("In December 2025, we began pilot production of the Semi.", { happened: "yes", date_text: "In December 2025", scale: "pilot", scale_text: "pilot production" }).status, "partly");
  assert.equal(ev("In February 2026, we began volume production of the Semi.", { happened: "yes", date_text: "In February 2026", scale: "full", scale_text: "volume production" }).status, "partly", "full scale, within a quarter late");
  assert.equal(ev("In June 2026, we began volume production of the Semi.", { happened: "yes", date_text: "In June 2026", scale: "full", scale_text: "volume production" }).status, "missed");
  assert.equal(ev("In February 2026, we began pilot production of the Semi.", { happened: "yes", date_text: "In February 2026", scale: "pilot", scale_text: "pilot production" }).status, "missed", "pilot and late");
  assert.equal(ev("Tesla Semi remains on track for production this year.", { happened: "no" }).status, "missed");
  assert.equal(ev("Our factories ran well.", { happened: "unclear" }).status, "cant-verify");
  // The AI's scale needs quoted words; pilot words in the evidence still count.
  assert.equal(ev("In December 2025, we began pilot production of the Semi.", { happened: "yes", date_text: "In December 2025", scale: "full", scale_text: null }).status, "partly");
  // Pilot by the deadline, full scale later: partly; full scale reached by the deadline: kept.
  const pilotThenFull = ev("In October 2025, we began pilot production. In December 2025, we began volume production of the Semi.", { happened: "yes", date_text: "In October 2025", scale: "pilot", scale_text: "pilot production", full_date_text: "In December 2025" });
  assert.equal(pilotThenFull.status, "kept");
  assert.match(statusNote(pilotThenFull), /Promised scale reached: “In December 2025” \(2025-12-31\)/);
  // No date quoted: the quarter the update letter reports on, not its filing date.
  const undated = ev("We began volume production of the Semi.", { happened: "yes", date_text: null, scale: "full", scale_text: "volume production" });
  assert.equal(undated.facts.date, "2025-12-31");
  const quoted = ev("At the start of 2026, we began volume production of the Semi.", { happened: "yes", date_text: null, scale: "full", scale_text: "volume production" });
  assert.equal(quoted.facts.dateText, "At the start of 2026");
  assert.equal(quoted.status, "partly", "full scale, within one quarter late");
  assert.equal(eventDate("in the fourth quarter of 2025"), "2025-12-31");
  assert.equal(eventDate("At the start of 2026"), "2026-03-31");
  assert.equal(eventDate("In June", "2025-09-30"), "2025-06-30");
});

// ── One-time credit needs a number ──

test("one-time credit needs the item's size for the metric; a sized sentence covers every metric it names", () => {
  const vague = "Second-quarter results were impacted by gross margin headwinds from the accelerated ramp of our AI PC product, higher than typical charges related to non-core businesses";
  const sized = "These charges reduced both GAAP and non-GAAP gross margin by approximately 800 basis points and GAAP and non-GAAP EPS by approximately $(0.23) and $(0.20) cents per share, respectively.";
  const gm = (lo, value) => ({ metric: "gross_margin", quote: "gross margin of 34.3%", status: "missed", target: { lo, hi: lo, kind: "point", unit: "percent" }, actual: { value }, deadline: { kind: "quarter", ends: "2025-06", date: "2025-06-28" } });
  assert.equal(oneTimeSize(gm(0.343, 0.275), vague), null);
  assert.equal(oneTimeSize(gm(0.343, 0.275), sized), "800 basis points");
  const filings = { F1: { accession: "r", form: "8-K", filed: "2025-07-24", url: "u", results: [vague, sized] } };
  const noCredit = applyExplanation(gm(0.343, 0.275), { ref: "F1.1", quote: vague }, filings, [{ ref: "F1.1", fid: "F1", text: vague }]);
  assert.equal(noCredit.oneTime, undefined);
  assert.match(noCredit.oneTimeNotCredited.reason, /doesn't give the item's size/);
  const eps = { metric: "eps", adjusted: true, quote: "EPS of $0.00", status: "missed", target: { lo: 0, hi: 0, kind: "point", unit: "usd_per_share" }, actual: { value: -0.1 }, deadline: gm(0, 0).deadline };
  const epsDone = applyExplanation(eps, { ref: "F1.2", quote: sized }, filings, [{ ref: "F1.2", fid: "F1", text: sized }]);
  assert.ok(epsDone.oneTime);
  const { promises, added } = spreadExplanations([epsDone, gm(0.343, 0.275)], filings);
  assert.equal(added, 1);
  assert.equal(promises[1].oneTime.size, "800 basis points");
});

test("one-time: a sized sentence is found in code when the AI picks an unsized one; the result itself is not a size", () => {
  const passage = "These restructuring charges and impairments were not incorporated into the guidance Intel provided for the second quarter of 2025. These charges reduced both GAAP and non-GAAP gross margin by approximately 800 basis points and GAAP and non-GAAP EPS by approximately $(0.23) and $(0.20) cents per share, respectively.";
  const gm = { metric: "gross_margin", quote: "gross margin of 34.3%", status: "missed", target: { lo: 0.343, hi: 0.343, kind: "point", unit: "percent" }, actual: { value: 0.275 }, deadline: { kind: "quarter", ends: "2025-06", date: "2025-06-28" } };
  const filings = { F1: { accession: "r", form: "8-K", filed: "2025-07-24", url: "u", results: [passage] } };
  const pick = sizedExplanation(gm, [{ ref: "F1.1", fid: "F1", text: passage }], filings);
  assert.match(pick.quote, /^These charges reduced/);
  const own = { ...gm, actual: { value: 0.15 } };
  assert.equal(oneTimeSize(own, "GAAP gross margin of 15.0% included impairment charges"), null);
  assert.equal(oneTimeSize({ ...gm, metric: "eps", target: { lo: -0.32, hi: -0.32, kind: "point", unit: "usd_per_share" }, actual: { value: -0.67 } }, "securities that would have been anti-dilutive were insignificant, including charges"), null);
  assert.equal(oneTimeSize({ metric: "launch", quote: "", status: "missed" }, "would have been 12% without the charge"), null, "no credit without a numeric target");
});

// ── Last round: one promise per event, facts agree, scale words, sized charges ──

const launch = (date, quote, ends = "2025-12") => ({ id: `${date}:${quote.length}`, metric: "launch", quote, dateMade: date, deadline: { kind: "year", ends, date: `${ends}-31` }, filing: { label: "8-K", url: "u" } });

test("launch statements about the same product and year are one promise, the earliest quote first", () => {
  const list = [
    launch("2025-01-29", "Preparation of Semi factory continues and is on track to begin production by end of 2025."),
    launch("2025-04-22", "Preparation of the Semi factory continues and remains on track with builds scheduled to start by the end of 2025."),
    launch("2025-07-23", "First truck builds are scheduled to start by end of 2025 with ramp beginning in early 2026. Semi"),
    launch("2025-01-29", "The first Panther Lake processor SKU remains on track to begin shipping later this year"),
    launch("2025-04-24", "Intel 18A is expected to ramp in the second half of 2025 to support the launch of Intel's first Panther Lake SKU"),
    launch("2025-07-24", "we expect to achieve volume production of products on our 2nm node, Intel 18A, in 2025"),
    launch("2025-01-29", "Cybercab, Tesla Semi and Megapack 3 are on schedule for volume production starting in 2026.", "2026-12"),
    launch("2025-04-22", "We plan to begin Megapack 3 and Megablock production at Megafactory Houston in 2026.", "2026-12"),
    { metric: "revenue", quote: "revenue of $10 billion", dateMade: "2025-01-01", deadline: { kind: "year", ends: "2025-12" } },
  ];
  assert.deepEqual([...subjectOf("Intel 18A is expected to ramp to support the launch of Intel's first Panther Lake SKU", ["Intel"])].sort(), ["18a", "lake", "panther"]);
  const out = groupEvents(list, { companyWords: ["Intel", "Tesla"] });
  const semi = out.find((p) => /Semi factory continues and is on track/.test(p.quote));
  assert.equal(semi.repeats.length, 2);
  assert.equal(semi.dateMade, "2025-01-29");
  const intel = out.find((p) => /Panther Lake processor/.test(p.quote));
  assert.equal(intel.repeats.length, 2);
  assert.equal(out.filter((p) => p.metric === "launch").length, 4, "Semi, 18A/Panther Lake, and two different 2026 products");
  assert.ok(out.some((p) => p.metric === "revenue"));
});

test("a quote showing it happened overrules 'not done yet'; late is scored as late", () => {
  const p = { ...launch("2025-01-29", "Preparation of Semi factory continues and is on track to begin production by end of 2025."), repeats: [{ date: "2025-04-22", quote: "Semi builds scheduled to start by the end of 2025." }], grouped: 1 };
  const notYet = "Tesla Semi remains on track for production this year at our new factory in Nevada.";
  const began = "We began volume production of Tesla Semi, our Class 8 heavy-duty truck.";
  const filings = { F1: { accession: "a", form: "8-K", filed: "2026-01-28", url: "u", results: [notYet] }, F2: { accession: "b", form: "8-K", filed: "2026-07-22", url: "u", results: [began] } };
  const r = applyEvent(p, { happened: "no", evidence: [{ ref: "F1.1", quote: notYet }] }, filings,
    [{ ref: "F1.1", fid: "F1", text: notYet, filed: "2026-01-28" }, { ref: "F2.1", fid: "F2", text: began, filed: "2026-07-22" }], { asOf: "2026-09-30" });
  assert.equal(r.facts.happened, "yes");
  assert.equal(r.facts.date, "2026-06-30");
  assert.equal(r.status, "missed", "more than a quarter late");
  assert.match(factsLine(r), /Said 2 times/);
});

test("scale follows the promise's own words: safety riders are not unsupervised", () => {
  const p = launch("2025-01-29", "This will eventually unlock an unsupervised FSD option for our customers and the Robotaxi business, which we expect to begin in Austin in June 2025.");
  const q = "In June 2025, we launched our Robotaxi service in Austin with a safety rider.";
  const filings = { F1: { accession: "a", form: "8-K", filed: "2025-07-23", url: "u", results: [q] } };
  const r = applyEvent(p, { happened: "yes", evidence: [{ ref: "F1.1", quote: q }], date_text: "In June 2025", scale: "full", scale_text: null }, filings, [{ ref: "F1.1", fid: "F1", text: q, filed: "2025-07-23" }], { asOf: "2026-09-30" });
  assert.equal(r.facts.scale, "pilot");
  assert.equal(r.status, "partly");
  assert.match(factsLine(r), /The promise says “unsupervised”/);
  const vol = launch("2025-01-29", "we expect to achieve volume production of products on Intel 18A in 2025");
  const pilot = "In late 2025, we began initial production on Intel 18A.";
  const r2 = applyEvent(vol, { happened: "yes", evidence: [{ ref: "F1.1", quote: pilot }], date_text: "In late 2025", scale: "full", scale_text: "began initial production" }, { F1: { ...filings.F1, results: [pilot] } }, [{ ref: "F1.1", fid: "F1", text: pilot, filed: "2026-01-29" }], { asOf: "2026-09-30" });
  assert.notEqual(r2.status, "kept");
});

test("one-time size: listed charges add up; adjusted promises take the non-GAAP figure", () => {
  const ko = "expense of $22 million related to the non-service cost components of net periodic benefit cost, which included charges of $27 million and $11 million for special termination benefits and a curtailment loss, respectively";
  const pen = { metric: "expenses", quote: "net periodic pension cost to be approximately $81 million", status: "missed", target: { lo: 81e6, hi: 81e6, kind: "point", unit: "usd", text: "approximately $81 million" }, actual: { value: 121e6 }, deadline: { kind: "year", ends: "2025-12", date: "2025-12-31" } };
  const f = { F1: { accession: "k", form: "10-K", filed: "2026-02-20", url: "u", results: [ko] } };
  const r = applyExplanation(pen, { ref: "F1.1", quote: ko }, f, [{ ref: "F1.1", fid: "F1", text: ko }]).oneTime;
  assert.equal(r.size, "$27 million and $11 million");
  assert.equal(r.amount, 38e6);
  assert.equal(r.adjusted, 83e6);
  const intc = "These charges reduced both GAAP and non-GAAP gross margin by approximately 800 basis points and GAAP and non-GAAP EPS by approximately $(0.23) and $(0.20) cents per share, respectively.";
  const eps = (adjusted) => ({ metric: "eps", adjusted, target: { lo: 0, hi: 0, kind: "point", unit: "usd_per_share" }, actual: { value: -0.1 } });
  assert.equal(oneTimeSize(eps(true), intc), "$(0.20)");
  assert.equal(oneTimeSize(eps(false), intc), "$(0.23)");
});

test("launch statements resting on the same evidence quote merge; the more conservative status stands", () => {
  const q = "We began volume production of Tesla Semi, our Class 8 heavy-duty truck.";
  const a = { ...launch("2024-07-23", "Preparation of Semi factory continues and is on track to begin production by end of 2025."), status: "missed", evidence: [{ quote: q }], facts: { happened: "yes" } };
  const b = { ...launch("2025-07-23", "First truck builds are scheduled to start by end of 2025 with ramp beginning in early 2026."), status: "partly", evidence: [{ quote: q }], facts: { happened: "yes" } };
  const out = mergeByEvidence([a, b, { metric: "revenue", status: "kept" }]);
  assert.equal(out.length, 2);
  const m = out.find((p) => p.metric === "launch");
  assert.equal(m.quote, a.quote);
  assert.equal(m.status, "missed");
  assert.equal(m.grouped, 1);
});

test("several sized charges for the same EPS basis add up", () => {
  const q = "▪$(0.45) impact to GAAP EPS attributable to Intel from $1.9 billion of restructuring charges; $(0.23) and $(0.20) impact to GAAP and non-GAAP EPS attributable to Intel, respectively, from $800 million of impairment charges and $200 million in one-time period costs.";
  const eps = (adjusted, lo, value) => ({ metric: "eps", adjusted, status: "missed", quote: "x", target: { lo, hi: lo, kind: "point", unit: "usd_per_share" }, actual: { value }, deadline: { kind: "quarter", ends: "2025-06", date: "2025-06-28" } });
  assert.equal(oneTimeSize(eps(false, -0.32, -0.67), q), "$(0.45) and $(0.23)");
  assert.equal(oneTimeSize(eps(true, 0, -0.1), q), "$(0.20)");
  const f = { F1: { accession: "r", form: "8-K", filed: "2025-07-24", url: "u", results: [q] } };
  const r = applyExplanation(eps(false, -0.32, -0.67), { ref: "F1.1", quote: q }, f, [{ ref: "F1.1", fid: "F1", text: q }]).oneTime;
  assert.ok(Math.abs(r.amount - 0.68) < 1e-9);
  assert.ok(Math.abs(r.adjusted - 0.01) < 1e-9);
});

test("a percent target reads the percentage in the figure, not a dollar amount", () => {
  const q = "comparable EPS (non-GAAP) grew 10% to $0.49";
  const p = { metric: "eps_growth", adjusted: true, quote: "comparable EPS (non-GAAP) growth of 7% to 8%", target: { lo: 0.07, hi: 0.08, kind: "range", unit: "percent", text: "7% to 8%" }, deadline: { kind: "year", ends: "2023-12", date: "2023-12-31" } };
  const r = applyMatch(p, { verdict: "kept", evidence: [{ ref: "F1.1", quote: q }], actual_text: q }, { F1: { accession: "a", form: "8-K", filed: "2024-02-13", url: "u", results: [q] } }, [{ ref: "F1.1", fid: "F1", text: q }]);
  assert.equal(r.actual.value, 0.1);
});

test("a promised pilot is met by a pilot", () => {
  const p = launch("2025-04-22", "We remain on track for pilot launch of Robotaxi in Austin by June");
  const q = "In June 2025, we launched our Robotaxi service in Austin with a safety rider.";
  const r = applyEvent(p, { happened: "yes", evidence: [{ ref: "F1.1", quote: q }], date_text: "In June 2025", scale: "pilot", scale_text: "with a safety rider" }, { F1: { accession: "a", form: "8-K", filed: "2025-07-23", url: "u", results: [q] } }, [{ ref: "F1.1", fid: "F1", text: q, filed: "2025-07-23" }], { asOf: "2026-09-30" });
  assert.equal(r.status, "kept");
  assert.equal(r.facts.scale, "full");
});

test("a schedule for recognizing contracted revenue isn't a growth goal (Microsoft, Alphabet, Cisco, ICE, Disney); costs and real goals stay", () => {
  for (const q of [
    "We expect to recognize approximately 45% of this revenue over the next 12 months and the remainder thereafter.",
    "We expect to recognize just over 55% of the revenue backlog as revenues over the next 24 months",
    "expect to recognize approximately half of this amount as revenues over the next 24 months",
    "We expect 54% of total RPO at July 30, 2022 will be recognized as revenue over the next 12 months.",
    "We expect this amount to be recognized as revenue as follows: 38% by December 31, 2025, 83% by December 31, 2027",
    "we expect to recognize approximately $4 billion in the remainder of fiscal 2024",
    "$3.5 billion related to the transfer of intangible properties in the fourth quarter of fiscal year 2019",
  ]) assert.equal(isAccountingSchedule(q), true, q);
  for (const q of [
    "We expect revenue to grow 45% over the next 12 months",
    "We expect to incur employee severance and related charges of $1.9 billion to $2.3 billion, the majority of which will be recognized in the first quarter of 2023.",
    "Cisco expects to recognize approximately $450 million of these charges in the fourth quarter of fiscal 2026",
    "we expect to recognize approximately $2.9 billion of share-based compensation expense over a weighted-average period of approximately 2.6 years",
    "We expect to begin recognizing revenues from these agreements later in 2026",
  ]) assert.equal(isAccountingSchedule(q), false, q);
  const p = (quote, status) => ({ quote, status, metric: "revenue_growth", target: { unit: "percent" }, deadline: {} });
  const promises = [p("We expect to recognize approximately 45% of this revenue over the next 12 months", "missed"), p("We expect revenue growth of 10%", "kept")];
  const out = correctedTracker({ promises, record: trackRecord(promises), filingsRead: 3, years: 5 });
  assert.equal(out.promises.length, 1);
  assert.equal(out.record.counts.missed, 0);
  assert.equal(correctedTracker(out), out, "unchanged when there are none");
});

test("achieved 101% of the target is kept (Microsoft); a rest-of-the-year goal isn't judged on a different period (Costco)", () => {
  const goal = (quote, status) => ({ quote, status, metric: "operating_income", target: { lo: 1.1, hi: 1.1, kind: "point", unit: "percent" }, actual: { value: 1.09, unit: "percent" }, gap: -0.01, deadline: {} });
  const stores = { quote: "plan to open 20 additional new warehouses, including two relocations, in the remainder of fiscal 2025", status: "missed", metric: "store_count", target: { lo: 20, hi: 20, unit: "count" }, actual: { value: 17 }, gap: -0.15, deadline: {}, evidence: [{ quote: "17 in the first thirty-six weeks" }] };
  const whole = { ...stores, quote: "we plan to open 25 new warehouses in fiscal 2025" };
  const out = correctedTracker({ promises: [
    goal("Our FY20 target for Incentive Plan Operating Income was over 110% of our FY19 actual results, and we achieved 109% of this target in FY20.", "partly"),
    goal("Our FY20 target for Incentive Plan Revenue was over 110% of our FY19 actual result, and we achieved 101% of", "missed"),
    goal("Our target was $5 billion, and we achieved 90% of this target.", "kept"),
    stores, whole,
  ], filingsRead: 1, years: 5 });
  assert.deepEqual(out.promises.map((p) => p.status), ["kept", "kept", "missed", "cant-verify", "missed"]);
  assert.equal(out.promises[3].actual, undefined);
  assert.match(statusNote(out.promises[3]), /different period/);
  assert.equal(correctedTracker(out), out, "the same when read again");
});

test("the effect of an accounting change isn't a promise (Microsoft, Amazon, Meta, Intel, Alphabet, NVIDIA); business goals stay", () => {
  const p = (metric, quote, evidence = []) => ({ metric, quote, evidence: evidence.map((q) => ({ quote: q })) });
  for (const x of [
    p("operating_income", "it is estimated this change will increase our fiscal year 2023 operating income by $3.7 billion."),
    p("expenses", "we expect this change in accounting estimate will reduce our full year 2025 depreciation expense by approximately $2.9 billion."),
    p("expenses", "Intel expects total depreciation expense in 2023 to be reduced by $4.2 billion."),
    p("eps", "or $0.10 benefit to EPS from this change"),
    p("expenses", "we expect to result in a reduction of depreciation of approximately $3.4 billion for the full fiscal year 2023"),
    p("operating_income", "The accelerated depreciation will continue into 2025 and decrease operating income by approximately $0.6 billion in 2025."),
    p("operating_income", "we estimate an increase in 2025 operating income of approximately $0.9 billion", ["an increase in depreciation and amortization expense of $1.4 billion"]),
  ]) assert.equal(isAccountingEstimate(x), true, x.quote);
  for (const x of [
    p("operating_income", "we estimate an increase in 2025 operating income of approximately $0.9 billion", ["operating income rose $1 billion"]),
    p("expenses", "First, we expect higher infrastructure-related costs next year.", ["mostly from higher depreciation expense"]),
    p("expenses", "we expect depreciation expenses in 2024 to increase by a larger amount than in 2023."),
    p("revenue", "We expect this change to our pricing will increase revenue by 5%"),
    p("eps", "Cisco estimates that GAAP EPS will be $0.51 to $0.56 for the third quarter of fiscal 2024.", ["on a generally accepted accounting principles (GAAP) basis"]),
  ]) assert.equal(isAccountingEstimate(x), false, x.quote);
});

test("a target first published after its deadline isn't a promise; no score says why, with the numbers", () => {
  const p = (dateMade, date) => ({ quote: "Our target was $5 billion", metric: "revenue", status: "kept", dateMade, deadline: { date }, target: { unit: "usd" } });
  assert.equal(madeAfterDeadline(p("2020-10-19", "2020-06-30")), true);
  assert.equal(madeAfterDeadline(p("2020-06-30", "2020-06-30")), false);
  assert.equal(madeAfterDeadline({ dateMade: "2020-10-19", deadline: null }), false);
  const out = correctedTracker({ promises: [p("2020-10-19", "2020-06-30"), p("2020-01-19", "2020-06-30")], filingsRead: 1, years: 5 });
  assert.equal(out.promises.length, 1);
  assert.equal(correctedTracker(out), out);
  assert.match(noScoreReason("Costco Wholesale", out.promises), /^There's no score, because only 1 of the 1 promises we found has a clear result\. A score needs at least 8/);
  assert.equal(noScoreReason("A", Array(8).fill(p("2020-01-19", "2020-06-30"))), null);
});
