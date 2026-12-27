// Buybacks, the DDM cash-return rule, the total payout model and the
// justified price-to-book.
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { HyperFormula } from "hyperformula";
import XLSXStyle from "xlsx-js-style";
import { companyTraits, cashReturns, averageRoe, rowsFromPeriods } from "./traits.js";
import { methodFit, BUYBACK_REASON, FIT_METHODS } from "./fit.js";
import { runTotalPayout, runJustifiedPb, residualIncome, ddmValue, methodAvailability, totalPayoutFacts, JPB_ERROR, RIM_FADE_YEARS, industryRoe } from "./compute.js";
import { computeGroupStats, STAT_METRICS } from "../market/sectors.js";
import { totalPayoutDefaults, jpbDefaults, parseTotalPayoutReply, parseJpbReply, defaultsFor } from "./assumptions.js";
import { buildJustifiedPbWorkbook, buildValuationWorkbook } from "./excel.js";
import { METRICS } from "../market/concepts.js";
import { fundamentalMetrics } from "../market/metrics.js";
import { METHOD_BY_ID } from "./content.js";
import { hasForbiddenWords } from "./wording.js";

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);

// Ten fiscal years of a steady, profitable company. `div` and `buy` are
// dividends and buybacks as shares of net income; `issued` is share sales.
function years({ n = 10, div = 0.3, buy = 0.6, issued = 0.02, equity = 5000, isFinancial = false, buybacks = true, lumpy = false } = {}) {
  const fy = Array.from({ length: n }, (_, i) => {
    const revenue = 10000 * Math.pow(1.04, i);
    const net_income = revenue * 0.2;
    const b = lumpy ? (i % 2 ? net_income * 1.6 : 0) : net_income * buy;
    return {
      fiscal_year: 2016 + i, revenue, net_income, operating_income: net_income * 1.25, capex: revenue * 0.04,
      dividends_per_share: 1 + i * 0.05, dividends_paid: net_income * div,
      share_repurchases: buybacks ? b : null, stock_issued: buybacks ? net_income * issued : null,
      total_equity: equity * Math.pow(1.05, i),
    };
  });
  const last = fy[fy.length - 1];
  return { fy, ttm: { ...last, d_and_a: last.revenue * 0.03 }, isFinancial };
}
const label = (p, id) => methodFit(companyTraits(p))[id];

// ── Data ──

test("buybacks: pulled from PaymentsForRepurchaseOfCommonStock, net of shares issued, with sources", () => {
  const m = METRICS.find((x) => x.key === "share_repurchases");
  assert.equal(m.kind, "flow");
  assert.equal(m.tags[1], "PaymentsForRepurchaseOfCommonStock");
  assert.ok(METRICS.find((x) => x.key === "stock_issued"));
  // Pipeline rows carry them into the traits.
  const periods = [
    { type: "FY", fiscalYear: 2025, end: "2025-12-31", values: { revenue: { value: 100 }, net_income: { value: 10 }, share_repurchases: { value: 7 }, stock_issued: { value: 1 }, total_equity: { value: 50 } } },
  ];
  const rows = rowsFromPeriods(periods);
  assert.equal(rows.fy[0].share_repurchases, 7);
  assert.equal(rows.fy[0].stock_issued, 1);
  assert.equal(rows.fy[0].total_equity, 50);
  const fm = fundamentalMetrics({ ttm: { end: "2026-09-30", values: { share_repurchases: { value: 9 }, stock_issued: { value: 2 } } } });
  assert.equal(fm.share_repurchases_ttm, 9);
  assert.equal(fm.stock_issued_ttm, 2);
});

test("cash returns: dividend share, 3-year average total payout, unknown without buyback data", () => {
  const p = years({ div: 0.3, buy: 0.6, issued: 0.1 });
  const r = cashReturns(p.fy);
  close(r.dividendShareOfReturns3y, 0.3 / 0.9);
  const last3 = p.fy.slice(-3);
  close(r.totalPayoutAvg3, last3.reduce((s, x) => s + x.net_income * (0.3 + 0.6 - 0.1), 0) / 3);
  close(r.totalPayoutRatio3, 0.8);
  assert.equal(r.totalPayoutYearsPositive5, 5);
  const none = cashReturns(years({ buybacks: false }).fy);
  assert.equal(none.buybacksReported, false);
  assert.equal(none.dividendShareOfReturns3y, null);
  assert.equal(none.totalPayoutAvg3, null);
});

test("return on equity: net income ÷ average equity, 5-year average", () => {
  const fy = [
    { fiscal_year: 2020, net_income: 10, total_equity: 90 },
    { fiscal_year: 2021, net_income: 11, total_equity: 110 },
    { fiscal_year: 2022, net_income: 12, total_equity: 130 },
  ];
  const r = averageRoe(fy);
  // 2020 has no opening equity: 10/90. 2021: 11/100. 2022: 12/120.
  close(r.avg, (10 / 90 + 0.11 + 0.1) / 3);
  assert.equal(r.years, 3);
});

// ── DDM fit: dividends vs buybacks ──

test("DDM: Best fit only when dividends are ≥ 60% of cash returned over 3 years", () => {
  // A bank paying ~30% of profit as dividends and twice that in buybacks (JPM's pattern).
  const bank = years({ div: 0.3, buy: 0.6, isFinancial: true });
  assert.equal(label(bank, "ddm").label, "caution");
  assert.equal(label(bank, "ddm").reason, BUYBACK_REASON);
  // Mostly dividends: still Best fit.
  const payer = years({ div: 0.7, buy: 0.2, isFinancial: true });
  assert.equal(label(payer, "ddm").label, "best");
  // Exactly 60%: Best fit.
  assert.equal(label(years({ div: 0.6, buy: 0.4, isFinancial: true }), "ddm").label, "best");
  // No buyback data reported: the rule can't apply, the old label stands.
  assert.equal(label(years({ div: 0.7, buybacks: false, isFinancial: true }), "ddm").label, "best");
  // Under a 25% payout it's still Doesn't fit.
  assert.equal(label(years({ div: 0.1, buy: 0.8 }), "ddm").label, "no");
});

// ── Total payout model ──

test("total payout fit: steady combined payouts are Best fit; lumpy, missing or excessive ones aren't", () => {
  assert.equal(label(years({ div: 0.3, buy: 0.5 }), "total-payout").label, "best");
  assert.equal(label(years({ lumpy: true }), "total-payout").label, "caution");
  assert.equal(label(years({ buybacks: false }), "total-payout").label, "no");
  const over = label(years({ div: 0.6, buy: 1.2 }), "total-payout");
  assert.equal(over.label, "caution");
  assert.match(over.reason, /more cash than it earned/);
  assert.ok(FIT_METHODS.includes("total-payout"));
});

function company(p, over = {}) {
  const traits = companyTraits(p);
  return {
    ticker: "TP", name: "Payout Co", sector: "Consumer Staples", industry: "Beverages", is_financial: p.isFinancial, cik: 1,
    price: 50, priceTime: "2026-12-09T21:00:00Z",
    m: { market_cap: 5e9, revenue_ttm: p.ttm.revenue, net_income_ttm: p.ttm.net_income, total_equity: 2e9 },
    fy: p.fy, ttm: p.ttm, stats: [], traits, fit: methodFit(traits), ...over,
  };
}

test("total payout model: 3-year average cash returned per share through the two-stage formula", () => {
  const c = company(years({ div: 0.3, buy: 0.5, issued: 0.05 }));
  const facts = totalPayoutFacts(c);
  const shares = 5e9 / 50;
  close(facts.payoutPerShare, c.traits.totalPayoutAvg3 / shares);
  const a = { growth: 0.05, longTermGrowth: 0.025, costOfEquity: 0.085 };
  const r = runTotalPayout(c, { assumptions: a });
  close(r.base, ddmValue({ dividend: facts.payoutPerShare, ...a }).value);
  assert.ok(r.low < r.base && r.base < r.high);
  assert.ok(r.inputs.some((i) => /buybacks/.test(i.label)));
  // Cost of equity at or below long-term growth: no value.
  assert.equal(runTotalPayout(c, { assumptions: { ...a, costOfEquity: 0.02 } }).unavailable, true);
  // Net issuer (more shares sold than bought, little dividend): not available.
  const issuer = company(years({ div: 0.02, buy: 0.01, issued: 0.3 }));
  assert.equal(methodAvailability(issuer, "total-payout").ok, false);
  // Excel: same structure as the DDM, own labels.
  const { wb } = buildValuationWorkbook(r);
  assert.ok(wb.Sheets["Total payout"]);
});

test("total payout assumptions: defaults from revenue growth; Claude's rates within bounds", () => {
  const c = company(years());
  const d = totalPayoutDefaults(c);
  close(d.assumptions.growth, Math.min(0.08, c.traits.revenueGrowth5y));
  const p = parseTotalPayoutReply(JSON.stringify({ growth: 0.06, longTermGrowth: 0.08, costOfEquity: 0.09, reasons: { growth: "Buybacks have grown with profit." } }), d);
  assert.equal(p.assumptions.growth, 0.06);
  assert.equal(p.assumptions.longTermGrowth, d.assumptions.longTermGrowth);
  assert.equal(p.assumptions.costOfEquity, 0.09);
});

// ── Justified price-to-book ──

// Banks' median 5-year ROE of 12% (n = 20), as the nightly pipeline stores it.
const ROE_STATS = [{ level: "industry", group_name: "Banks", metric: "roe_5y", p25: 0.09, median: 0.12, p75: 0.15, n: 20 }];
const bank = (over = {}) => company(years({ isFinancial: true }), { industry: "Banks", sector: "Financials", stats: ROE_STATS, m: { market_cap: 5e9, revenue_ttm: 1, net_income_ttm: 1, total_equity: 4e9 }, ...over });

test("residual income: ROE fades to the industry median over 10 years, then that excess return continues at g, checked by hand", () => {
  // ROE 18% → long-run 12%, r 10%, g 2.5%, book 100.
  let want = 100;
  let book = 100;
  for (let t = 1; t <= 10; t++) {
    want += ((0.18 + (0.12 - 0.18) * t / 10 - 0.1) * book) / Math.pow(1.1, t);
    book *= 1.025;
  }
  want += ((0.02 * book) / (0.1 - 0.025)) / Math.pow(1.1, 10);
  const m = residualIncome({ roe: 0.18, longRunRoe: 0.12, growth: 0.025, costOfEquity: 0.1, bvps: 100 });
  close(m.value, want);
  close(m.fairPb, want / 100);
  assert.equal(m.years.length, RIM_FADE_YEARS);
  close(m.years[9].roe, 0.12);           // at the industry median by year 10
  close(m.lastingExcess, 0.02);
  assert.ok(m.pvTerminal > 0);
  // A median below the cost of equity: fade to the cost of equity, nothing after year 10.
  const low = residualIncome({ roe: 0.18, longRunRoe: 0.08, growth: 0.025, costOfEquity: 0.1, bvps: 100 });
  close(low.target, 0.1);
  assert.equal(low.pvTerminal, 0);
  close(low.value, residualIncome({ roe: 0.18, longRunRoe: null, growth: 0.025, costOfEquity: 0.1, bvps: 100 }).value);
  // ROE at the cost of equity throughout: worth exactly book value.
  close(residualIncome({ roe: 0.1, longRunRoe: 0.1, growth: 0.025, costOfEquity: 0.1, bvps: 100 }).value, 100);
  // A lasting excess return needs r > g.
  assert.equal(residualIncome({ roe: 0.18, longRunRoe: 0.12, growth: 0.1, costOfEquity: 0.1, bvps: 100 }), null);
  assert.equal(residualIncome({ roe: 0.15, growth: 0.02, costOfEquity: 0, bvps: 100 }), null);
});

test("justified P/B result: uses the industry median ROE, shows the fade and the value after year 10, range from ROE ± 2 × r ± 1", () => {
  const c = bank();
  assert.equal(industryRoe(c).median, 0.12);
  const a = { growth: 0.025, costOfEquity: 0.1 };
  const r = runJustifiedPb(c, { assumptions: a });
  const bvps = 4e9 / (5e9 / 50);
  const roe = c.traits.roeAvg5;
  close(r.base, residualIncome({ roe, longRunRoe: 0.12, ...a, bvps }).value);
  // Low and high: 25th and 75th percentiles of long-run ROE 10%–14% × cost of
  // equity 9%–11% (nine values: the 3rd and 7th smallest); corners = full range.
  const values = [0.09, 0.1, 0.11].flatMap((k) => [0.1, 0.12, 0.14].map((L) => residualIncome({ roe, longRunRoe: L, growth: 0.025, costOfEquity: k, bvps }).value)).sort((a, b) => a - b);
  close(r.low, values[2]);
  close(r.high, values[6]);
  close(r.fullLow, values[0]);
  close(r.fullHigh, values[8]);
  assert.ok(r.low < r.base && r.base < r.high);
  const row = (re) => r.inputs.find((i) => re.test(i.label));
  assert.match(row(/^Long-run return on equity/).note, /^The Banks median 5-year return on equity \(12\.0%, 20 companies\)\. From year 11 .* 2\.0% points above the cost of equity/);
  assert.equal(row(/^Return on equity, years 1–10/).value.split(", ").length, 10);
  assert.match(row(/^Return on equity, years 1–10/).note, /fades in a straight line .* to the long-run 12\.0% by year 10/i);
  assert.match(row(/after year 10, per share/).note, /forever, converted into today's money/);
  assert.match(row(/^Low and high/).value, /long-run ROE 10\.0%–14\.0% × cost of equity 9\.0%–11\.0%/);
  // No median yet (before the pipeline stores it): fade to the cost of equity, and say so.
  const none = runJustifiedPb(bank({ stats: [] }), { assumptions: a });
  assert.match(none.inputs.find((i) => /^Long-run return on equity/.test(i.label)).note, /because no industry median return on equity was available/);
  // A median below the cost of equity: fade to the cost of equity.
  const under = runJustifiedPb(bank({ stats: [{ ...ROE_STATS[0], median: 0.06 }] }), { assumptions: a });
  assert.match(under.inputs.find((i) => /^Long-run return on equity/.test(i.label)).note, /because the Banks median .* is below it/);
  assert.equal(runJustifiedPb(c, { assumptions: { growth: 0.1, costOfEquity: 0.1 } }).summary, JPB_ERROR);
  // Only for banks and insurers.
  assert.equal(methodAvailability(company(years()), "justified-pb").ok, false);
  assert.equal(label(years(), "justified-pb"), undefined);
  assert.equal(label(years({ isFinancial: true }), "justified-pb").label, "best");
});

test("sector stats include the median 5-year ROE", () => {
  assert.ok("roe_5y" in STAT_METRICS);
  const stats = computeGroupStats([0.08, 0.1, 0.12, -0.02].map((roe_5y) => ({ roe_5y, industry: "Banks", sector: "Financials" })));
  const s = stats.find((x) => x.level === "industry" && x.metric === "roe_5y");
  close(s.median, 0.09);
  assert.equal(s.n, 4);
  const src = readFileSync(new URL("../../pipeline/run.mjs", import.meta.url), "utf8");
  assert.match(src, /roe_5y: fund\.traits\?\.roeAvg5/);
});

test("justified P/B: preferred stock comes off, because it is paid before common shares", () => {
  const a = { growth: 0.025, costOfEquity: 0.1 };
  const c = bank();
  const plain = runJustifiedPb(c, { assumptions: a });
  const less = runJustifiedPb({ ...c, traits: { ...c.traits, owners: { preferred: 5e8 } } }, { assumptions: a });
  const each = less.extra.jpb.preferred;
  assert.ok(each > 0);
  close(plain.base - less.base, each);
  close(plain.low - less.low, each);
  assert.ok(less.inputs.some((i) => i.label === "Less: preferred stock, per share"));
  assert.ok(!plain.inputs.some((i) => /preferred/i.test(i.label)));
});

for (const owners of [null, { preferred: 5e8 }]) test(`justified P/B Excel: live formulas reproduce the value and the range${owners ? ", with preferred stock" : ""}`, () => {
  const b = bank();
  const r = runJustifiedPb({ ...b, traits: { ...b.traits, owners } }, { assumptions: { growth: 0.025, costOfEquity: 0.1 } });
  assert.ok(r.extra.jpb.pvTerminal > 0);
  const { wb, refs } = buildJustifiedPbWorkbook(r);
  const ws = wb.Sheets["Justified P-B"];
  const range = XLSXStyle.utils.decode_range(ws["!ref"]);
  const rows = [];
  for (let i = 0; i <= range.e.r; i++) {
    const row = [];
    for (let j = 0; j <= range.e.c; j++) {
      const cell = ws[XLSXStyle.utils.encode_cell({ r: i, c: j })];
      row.push(cell ? (cell.f ? `=${cell.f}` : cell.v ?? null) : null);
    }
    rows.push(row);
  }
  const hf = HyperFormula.buildFromArray(rows, { licenseKey: "gpl-v3" });
  const cell = (row, col) => hf.getCellValue({ sheet: 0, row, col });
  close(cell(refs.rowValue, 1), r.base, 1e-7);
  close(cell(refs.rowPvTv, 1), r.extra.jpb.pvTerminal, 1e-7);
  for (let y = 1; y <= 10; y++) close(cell(refs.rowRoeT, y), r.extra.jpb.years[y - 1].roe, 1e-9);
  close(cell(refs.rowImplied, 1), r.low, 1e-7);
  close(cell(refs.rowImplied, 3), r.high, 1e-7);
});

test("justified P/B assumptions: 2.5% book value growth by default; Claude can't push g near r", () => {
  const c = company(years({ isFinancial: true, div: 0.3, buy: 0.4, issued: 0 }));
  const d = jpbDefaults(c);
  assert.equal(d.assumptions.growth, 0.025);
  assert.equal(d.assumptions.costOfEquity, 0.1);
  const p = parseJpbReply(JSON.stringify({ costOfEquity: 0.11, growth: 0.1, reasons: { costOfEquity: "Large banks carry moderate risk." } }), d);
  assert.equal(p.assumptions.costOfEquity, 0.11);
  assert.equal(p.assumptions.growth, d.assumptions.growth); // 10% is out of bounds
  // Defaults cite their sources: both rates are conventions explained on the method page.
  const withCites = defaultsFor("justified-pb", c);
  assert.equal(withCites.citations.growth.id, "D");
  assert.equal(withCites.citations.costOfEquity.id, "D");
});

test("new methods have beginner explanation pages and clean wording", () => {
  for (const id of ["total-payout", "justified-pb"]) {
    const m = METHOD_BY_ID[id];
    assert.ok(m.explanation.whatItIs.length >= 3, id);
    assert.equal(m.usesAI, true);
    for (const t of [m.summary, ...m.explanation.whatItIs, ...m.explanation.whyItHelps, ...m.explanation.cons]) assert.ok(!hasForbiddenWords(t), t);
  }
  assert.equal(METHOD_BY_ID["justified-pb"].financialOnly, true);
  for (const p of [years(), years({ lumpy: true }), years({ buybacks: false }), years({ isFinancial: true })]) {
    for (const v of Object.values(methodFit(companyTraits(p)))) assert.ok(!hasForbiddenWords(v.reason), v.reason);
  }
});
