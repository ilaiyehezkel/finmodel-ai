import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wholeRatio, detectSplits, adjustForSplits } from "./splits.js";
import { loadRecasts, applyRecast, recastYtd } from "./recasts.js";
import { detectSpinOff, SPINOFF_MESSAGE } from "./spinoffs.js";
import { extractFinancials } from "./xbrl.js";
import { spinOffChecks, dataChecks, recastShares } from "../valuation/checks.js";
import { adjustFit } from "../valuation/fitAdjust.js";
import { historyRatios, capexRate } from "../valuation/assumptions.js";
import { hasForbiddenWords } from "../valuation/wording.js";

// Facts shaped like SEC company facts.
const fact = (start, end, val, accn, filed, form = "10-Q") => ({ start, end, val, accn, filed, form });
const inst = (end, val, accn, filed, form = "10-Q") => ({ end, val, accn, filed, form });
const cfOf = (gaap, dei = {}) => ({ facts: { "us-gaap": gaap, dei } });
const usd = (list) => ({ units: { USD: list } });
const shares = (list) => ({ units: { shares: list } });
const perShare = (list) => ({ units: { "USD/shares": list } });

// ── Splits ──

test("wholeRatio: only near-whole ratios count as splits", () => {
  assert.equal(wholeRatio(2.01), 2);
  assert.equal(wholeRatio(0.502), 0.5);
  assert.equal(wholeRatio(0.1), 0.1);
  assert.equal(wholeRatio(1.04), 1);
  assert.equal(wholeRatio(1.5), 1);
});

// A Honeywell-like 1-for-2 reverse split between the Q1 and Q2 2026 10-Qs:
// the Q2 10-Q restates Q2 2025 at half the count; the 2025 10-K and the Q1
// 10-Q are never restated.
function honeywellLike() {
  const A = { q2_25: ["a1", "2025-07-24"], k25: ["a2", "2026-02-17"], q1_26: ["a3", "2026-04-23"], q2_26: ["a4", "2026-07-23"] };
  return cfOf({
    WeightedAverageNumberOfDilutedSharesOutstanding: shares([
      fact("2025-04-01", "2025-06-30", 641e6, ...A.q2_25),
      fact("2025-01-01", "2025-12-31", 643e6, ...A.k25, "10-K"),
      fact("2026-01-01", "2026-03-31", 638e6, ...A.q1_26),
      fact("2025-04-01", "2025-06-30", 321e6, ...A.q2_26),
      fact("2026-04-01", "2026-06-30", 319e6, ...A.q2_26),
    ]),
    EarningsPerShareDiluted: perShare([
      fact("2025-01-01", "2025-12-31", 7.36, ...A.k25, "10-K"),
      fact("2026-01-01", "2026-03-31", 1.29, ...A.q1_26),
      fact("2026-04-01", "2026-06-30", 17.83, ...A.q2_26),
    ]),
  }, {
    EntityCommonStockSharesOutstanding: shares([inst("2026-01-23", 635.7e6, ...A.k25, "10-K"), inst("2026-07-20", 317e6, ...A.q2_26)]),
  });
}

test("a reverse split is found and every share count and per-share figure goes on the newest basis", () => {
  const { splits } = detectSplits(honeywellLike());
  assert.deepEqual(splits.map((s) => s.ratio), [0.5]);
  assert.equal(splits[0].before, "2026-04-23");
  assert.equal(splits[0].after, "2026-07-23");
  const { cf } = adjustForSplits(honeywellLike());
  const eps = cf.facts["us-gaap"].EarningsPerShareDiluted.units["USD/shares"];
  assert.equal(eps.find((f) => f.end === "2025-12-31").val, 14.72);
  assert.equal(eps.find((f) => f.end === "2026-03-31").val, 2.58);
  assert.equal(eps.find((f) => f.end === "2026-06-30").val, 17.83);
  const fyShares = cf.facts["us-gaap"].WeightedAverageNumberOfDilutedSharesOutstanding.units.shares.find((f) => f.end === "2025-12-31");
  assert.equal(fyShares.val, 321.5e6);
  const cover = cf.facts.dei.EntityCommonStockSharesOutstanding.units.shares.find((f) => f.end === "2026-01-23");
  assert.equal(cover.val, 317.85e6);
});

test("a share count that doubled without a restated period (a merger) isn't a split", () => {
  const cf = cfOf({
    WeightedAverageNumberOfDilutedSharesOutstanding: shares([
      fact("2025-01-01", "2025-03-31", 100e6, "b1", "2025-04-30"),
      fact("2025-04-01", "2025-06-30", 200e6, "b2", "2025-07-30"),
    ]),
  });
  assert.equal(detectSplits(cf).splits.length, 0);
  assert.equal(adjustForSplits(cf).cf, cf);
});

test("a 4-for-1 split multiplies older counts and divides older EPS", () => {
  const cf = cfOf({
    WeightedAverageNumberOfDilutedSharesOutstanding: shares([
      fact("2024-01-01", "2024-12-31", 100e6, "c1", "2025-02-10", "10-K"),
      fact("2024-01-01", "2024-12-31", 400e6, "c2", "2026-02-10", "10-K"),
      fact("2025-01-01", "2025-12-31", 401e6, "c2", "2026-02-10", "10-K"),
    ]),
    EarningsPerShareDiluted: perShare([fact("2023-01-01", "2023-12-31", 8, "c0", "2024-02-10", "10-K")]),
  });
  const { cf: out, splits } = adjustForSplits(cf);
  assert.deepEqual(splits.map((s) => s.ratio), [4]);
  // Filed before every filing with a share count: the oldest one's factor.
  assert.equal(out.facts["us-gaap"].EarningsPerShareDiluted.units["USD/shares"][0].val, 2);
});

test("extractFinancials puts FY diluted shares and EPS on the post-split basis", () => {
  const cf = honeywellLike();
  cf.facts["us-gaap"].Revenues = usd([fact("2025-01-01", "2025-12-31", 37e9, "a2", "2026-02-17", "10-K")]);
  const ex = extractFinancials(cf, { fiscalYearEnd: "1231" });
  const fy = ex.periods.find((p) => p.type === "FY" && p.end === "2025-12-31");
  assert.equal(fy.values.shares_diluted.value, 321.5e6);
  assert.equal(fy.values.eps_diluted.value, 14.72);
  assert.equal(ex.splits.length, 1);
});

// ── Recasts (pipeline/recasts.json) ──

const ENTRY = {
  cik: 1, ticker: "X", accn: "8k-1", form: "8-K", filed: "2026-06-29", newBasisFrom: "2026-10-22",
  values: {
    Revenues: [["2025-01-01", "2025-12-31", 20000], ["2025-10-01", "2025-12-31", 5300]],
    NetIncomeLoss: [["2025-01-01", "2025-12-31", 1000]],
  },
  replaceTags: { NetIncomeLoss: "IncomeLossFromContinuingOperations" },
  dropOldBasis: ["PaymentsToAcquirePropertyPlantAndEquipment"],
};

// The old company to 2025, then a 10-Q on the new basis that restates 9M 2025.
function spunOff() {
  return cfOf({
    Revenues: usd([
      fact("2024-01-01", "2024-12-31", 34e9, "k24", "2025-02-14", "10-K"),
      fact("2025-01-01", "2025-09-30", 30e9, "q325", "2025-10-23"),
      fact("2025-01-01", "2025-12-31", 37e9, "k25", "2026-02-17", "10-K"),
      fact("2025-01-01", "2025-09-30", 14.7e9, "q326", "2026-10-22"),
      fact("2026-01-01", "2026-09-30", 15e9, "q326", "2026-10-22"),
    ]),
    NetIncomeLoss: usd([
      fact("2025-01-01", "2025-12-31", 4.7e9, "k25", "2026-02-17", "10-K"),
      fact("2025-01-01", "2025-09-30", 4.8e9, "q326", "2026-10-22"),
      fact("2026-01-01", "2026-09-30", 7.2e9, "q326", "2026-10-22"),
    ]),
    IncomeLossFromContinuingOperations: usd([
      fact("2025-01-01", "2025-09-30", 1.6e9, "q326", "2026-10-22"),
      fact("2026-01-01", "2026-09-30", 6.1e9, "q326", "2026-10-22"),
    ]),
    PaymentsToAcquirePropertyPlantAndEquipment: usd([
      fact("2025-01-01", "2025-12-31", 1e9, "k25", "2026-02-17", "10-K"),
      fact("2026-01-01", "2026-09-30", 0.37e9, "q326", "2026-10-22"),
    ]),
    IncomeLossFromDiscontinuedOperationsNetOfTaxAttributableToReportingEntity: usd([
      fact("2026-01-01", "2026-09-30", 1.04e9, "q326", "2026-10-22"),
    ]),
  });
}

test("recast: old-basis facts go, recast values come in with the 8-K as source", () => {
  const cf = applyRecast(spunOff(), ENTRY);
  const rev = cf.facts["us-gaap"].Revenues.units.USD;
  assert.ok(!rev.some((f) => f.accn === "k25" || f.accn === "q325" || f.accn === "k24"));
  const fy = rev.find((f) => f.end === "2025-12-31" && f.start === "2025-01-01");
  assert.equal(fy.val, 20000e6);
  assert.equal(fy.accn, "8k-1");
  assert.equal(fy.recast, true);
  // Net income on the new basis is income from continuing operations.
  const ni = cf.facts["us-gaap"].NetIncomeLoss.units.USD.find((f) => f.end === "2026-09-30");
  assert.equal(ni.val, 6.1e9);
});

test("recast: the twelve months are the recast year + 9M − the restated 9M, and missing cash flow stays missing", () => {
  const ex = extractFinancials(applyRecast(spunOff(), ENTRY), { fiscalYearEnd: "1231" });
  const ttm = ex.periods.find((p) => p.type === "TTM");
  assert.equal(ttm.end, "2026-09-30");
  assert.equal(Math.round(ttm.values.revenue.value / 1e6), 20300);
  assert.equal(Math.round(ttm.values.net_income.value / 1e6), 5500);
  // No recast full-year capex: no twelve-month figure rather than a mix.
  assert.equal(ttm.values.capex, null);
  const fy24 = ex.periods.find((p) => p.type === "FY" && p.end === "2024-12-31");
  assert.equal(fy24?.values.revenue ?? null, null);
});

test("recastYtd: the latest year-to-date on the new basis", () => {
  const y = recastYtd(applyRecast(spunOff(), ENTRY), ENTRY);
  assert.deepEqual({ ...y }, { start: "2026-01-01", end: "2026-09-30", months: 9, revenue: 15e9, capex: 0.37e9, d_and_a: null, operating_cash_flow: null });
});

test("pipeline/recasts.json loads, and Honeywell's FY2025 recast sales add up to its quarters", () => {
  const map = loadRecasts(JSON.parse(readFileSync(new URL("../../pipeline/recasts.json", import.meta.url), "utf8")));
  const hon = map.get(773840)?.[0];
  assert.ok(hon);
  const rev = hon.values.RevenueFromContractWithCustomerExcludingAssessedTax;
  const fy = rev.find(([s, e]) => s === "2025-01-01" && e === "2025-12-31")[2];
  const quarters = rev.filter(([s, e]) => s >= "2025-01-01" && e <= "2025-12-31" && s !== "2025-01-01" || (s === "2025-01-01" && e === "2025-03-31")).reduce((t, r) => t + r[2], 0);
  assert.equal(quarters, fy);
  assert.throws(() => loadRecasts({ recasts: [{ ticker: "Y", cik: 2 }] }), /needs cik, accn, filed and newBasisFrom/);
});

// ── Spin-off detection ──

test("detectSpinOff: sales restated 51% lower with discontinued operations", () => {
  const s = detectSpinOff(spunOff(), { today: "2026-12-20", latest10kFiled: "2026-02-17" });
  assert.equal(s.filed, "2026-10-22");
  assert.equal(s.start, "2025-01-01");
  assert.equal(s.end, "2025-09-30");
  assert.ok(Math.abs(s.drop - 0.51) < 0.001);
  assert.equal(s.recast, false);
  assert.equal(detectSpinOff(spunOff(), { today: "2026-12-20", latest10kFiled: "2026-02-17", hasRecast: true }).recast, true);
  // A 10-K filed after the restatement is on the new basis.
  assert.equal(detectSpinOff(spunOff(), { today: "2027-03-01", latest10kFiled: "2027-02-16" }).recast, true);
});

test("detectSpinOff: no discontinued operations, a small drop, or an old one isn't caught", () => {
  const noDisc = spunOff();
  delete noDisc.facts["us-gaap"].IncomeLossFromDiscontinuedOperationsNetOfTaxAttributableToReportingEntity;
  assert.equal(detectSpinOff(noDisc, { today: "2026-12-20" }), null);
  const small = spunOff();
  small.facts["us-gaap"].Revenues.units.USD = [fact("2025-01-01", "2025-09-30", 30e9, "q325", "2025-10-23"), fact("2025-01-01", "2025-09-30", 27.5e9, "q326", "2026-10-22")];
  assert.equal(detectSpinOff(small, { today: "2026-12-20" }), null);
  assert.equal(detectSpinOff(spunOff(), { today: "2030-01-01" }), null);
});

// ── On the page ──

const company = (traits) => ({ ticker: "X", m: {}, ttm: {}, fy: [], traits, price: 50 });

test("spin-off without recast figures: 'Check this result' on every result, DCF at 'Use with caution'", () => {
  const spinOff = { filed: "2026-10-22", form: "10-Q", start: "2025-01-01", end: "2025-09-30", before: 30e9, after: 14.7e9, drop: 0.51, recast: false };
  const flags = spinOffChecks(company({ spinOff }));
  assert.equal(flags.length, 1);
  assert.equal(flags[0].severity, "note");
  assert.equal(flags[0].methods, null);
  assert.ok(flags[0].message.startsWith(SPINOFF_MESSAGE));
  assert.match(flags[0].message, /from \$30\.00B to \$14\.70B/);
  assert.equal(hasForbiddenWords(flags[0].message), false);
  assert.ok(dataChecks(company({ spinOff })).some((f) => f.code === "spin_off_not_recast"));
  const fit = adjustFit({ ...company({ spinOff }), price: null }, { dcf: { label: "best", labelText: "Best fit", reason: "x" }, pe: { label: "best", labelText: "Best fit", reason: "y" } });
  assert.equal(fit.dcf.label, "caution");
  assert.ok(fit.dcf.reason.startsWith(SPINOFF_MESSAGE));
  assert.equal(fit.pe.label, "best");
  // With recast figures: nothing to flag.
  assert.equal(spinOffChecks(company({ spinOff: { ...spinOff, recast: true } })).length, 0);
  assert.equal(adjustFit({ ...company({ spinOff: { ...spinOff, recast: true } }), price: null }, { dcf: { label: "best" } }).dcf.label, "best");
});

test("after a recast, D&A and capex come from the year-to-date on the new basis", () => {
  const traits = { recast: { ytd: { start: "2026-01-01", end: "2026-09-30", months: 9, revenue: 15e9, capex: 0.369e9, d_and_a: 0.698e9, operating_cash_flow: 0.932e9 } } };
  const c = { ...company(traits), m: { revenue_ttm: 20e9, operating_income_ttm: 4e9 }, ttm: { revenue: 20e9, period_end: "2026-09-30" } };
  const r = historyRatios(c);
  assert.ok(Math.abs(r.daPct - 0.698 / 15) < 1e-9);
  assert.ok(Math.abs(r.ebitdaMargin - (0.2 + 0.698 / 15)) < 1e-9);
  const cap = capexRate(c);
  assert.equal(cap.recast, true);
  assert.ok(Math.abs(cap.rate - 0.369 / 15) < 1e-9);
  assert.match(cap.parts[0].label, /9 months to 2026-09-30/);
  assert.equal(recastShares(c).capex, 0.369e9);
  // No capex_missing flag: the year-to-date capex stands in.
  assert.ok(!dataChecks(c).some((f) => f.code === "capex_missing"));
});

test("detectSpinOff: a sub-line of revenue shrinking isn't a spin-off when total revenues barely moved (Hartford)", () => {
  const cf = cfOf({
    Revenues: usd([fact("2025-07-01", "2025-09-30", 7232e6, "q325", "2025-10-27"), fact("2025-07-01", "2025-09-30", 6946e6, "q326", "2026-10-26")]),
    RevenueFromContractWithCustomerExcludingAssessedTax: usd([fact("2025-07-01", "2025-09-30", 386e6, "q325", "2025-10-27"), fact("2025-07-01", "2025-09-30", 109e6, "q326", "2026-10-26")]),
    IncomeLossFromDiscontinuedOperationsNetOfTaxAttributableToReportingEntity: usd([fact("2025-07-01", "2025-09-30", 59e6, "q326", "2026-10-26")]),
  });
  assert.equal(detectSpinOff(cf, { today: "2026-12-20" }), null);
  // Hecla: its only revenue line, 24% lower after the Casa Berardi sale.
  const hl = cfOf({
    RevenueFromContractWithCustomerIncludingAssessedTax: usd([fact("2025-01-01", "2025-09-30", 975e6, "q325", "2025-11-05"), fact("2025-01-01", "2025-09-30", 740e6, "q326", "2026-11-04")]),
    DisposalGroupIncludingDiscontinuedOperationRevenue: usd([fact("2025-01-01", "2025-09-30", 234.6e6, "q326", "2026-11-04")]),
  });
  assert.ok(Math.abs(detectSpinOff(hl, { today: "2026-12-20" }).drop - 0.241) < 0.001);
});
