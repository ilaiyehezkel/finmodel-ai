import test from "node:test";
import assert from "node:assert/strict";
import {
  applyMatch, countSubject, closuresFor, reconciliationBlocks, reconciliationExplanation, applyExplanation, oneTimeHelps,
  explanationCandidates, coveredYears, splitMultiYear, buildChains, mainLists, revisionStats, trackScore, statusNote,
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
  const filings = { F1: { accession: "k", form: "10-K", filed: "2023-02-20", url: "u", results: ["The effective tax rate included a net tax charge of $375 million related to a tax litigation matter."] } };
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
  assert.match(stats.text, /4 revisions: 2 raised, 2 lowered/);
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
