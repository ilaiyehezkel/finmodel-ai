import test from "node:test";
import assert from "node:assert/strict";
import { HyperFormula } from "hyperformula";
import XLSXStyle from "xlsx-js-style";
import { ddmValue, ddmSensitivity, runDdm, runCyclePe, methodAvailability, currentDividend, cycleAverageEarnings, DDM_ERROR, toSavedSummaryRow } from "./compute.js";
import { companyTraits, splitAdjustedDividends, flags, rowsFromPeriods } from "./traits.js";
import { methodFit, sortByFit, FIT_METHODS } from "./fit.js";
import { ddmDefaults, parseDdmReply } from "./assumptions.js";
import { buildDdmWorkbook } from "./excel.js";
import { hasForbiddenWords } from "./wording.js";
import { METHOD_BY_ID } from "./content.js";

const close = (a, b, tol = 1e-6, msg) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${msg ?? ""} expected ${b}, got ${a}`);

// ── Hand-built company profiles ──
// years: [revenue, net income, operating income, capex, dividends per share, dividends paid]
function profile(years, { ttm, isFinancial = false } = {}) {
  const fy = years.map(([revenue, net_income, operating_income, capex, dividends_per_share, dividends_paid], i) => ({
    fiscal_year: 2016 + i, revenue, net_income, operating_income, capex, dividends_per_share, dividends_paid,
  }));
  const last = fy[fy.length - 1];
  return { fy, ttm: ttm || { ...last, d_and_a: last.revenue * 0.03 }, isFinancial };
}
const steady = (n, { div = true, payout = 0.6, growth = 0.03, margin = 0.2, capex = 0.04 } = {}) =>
  Array.from({ length: n }, (_, i) => {
    const rev = 1000 * Math.pow(1 + growth, i);
    const ni = rev * margin * 0.8;
    return [rev, ni, rev * margin, rev * capex, div ? 1 + 0.05 * i : null, div ? ni * payout : null];
  });

const labels = (p) => {
  const fit = methodFit(companyTraits(p));
  return Object.fromEntries(Object.entries(fit).map(([k, v]) => [k, v.label]));
};

// ── DDM ──

test("two-stage DDM matches a hand calculation", () => {
  // D0 $2.00, 5% for five years, then 3% forever, cost of equity 8%.
  // Dividends 2.1, 2.205, 2.31525, 2.43101, 2.55256 → PV 1.94444 + 1.89043 + 1.83792 + 1.78687 + 1.73723 = 9.19690
  // Terminal at year 5 = 2.55256 × 1.03 ÷ 0.05 = 52.5828 → PV 35.78697. Total 44.98387.
  const v = ddmValue({ dividend: 2, growth: 0.05, longTermGrowth: 0.03, costOfEquity: 0.08 });
  assert.equal(v.valid, true);
  close(v.years[0].presentValue, 1.944444, 1e-6);
  close(v.sumPv, 9.196895, 1e-6);
  close(v.terminal, 52.5828, 1e-6);
  close(v.pvTerminal, 35.78697, 1e-6);
  close(v.value, 44.983865, 1e-7);
});

test("DDM: cost of equity at or below long-term growth is an error; low/high from the sensitivity grid", () => {
  assert.equal(ddmValue({ dividend: 2, growth: 0.05, longTermGrowth: 0.08, costOfEquity: 0.08 }).valid, false);
  assert.equal(ddmValue({ dividend: 2, growth: 0.05, longTermGrowth: 0.09, costOfEquity: 0.08 }).valid, false);
  const sens = ddmSensitivity({ dividend: 2, growth: 0.05, longTermGrowth: 0.03, costOfEquity: 0.045 });
  assert.ok(sens.grid[0][4].error); // 2.5% cost of equity vs 4% growth

  const c = payer();
  const ok = runDdm(c, { assumptions: { growth: 0.05, longTermGrowth: 0.03, costOfEquity: 0.08 } });
  close(ok.base, 44.983865, 1e-7);
  // Low and high: 25th and 75th percentiles of the cells where the cost of
  // equity is at least 2 points above growth (here all 25: 6% vs 4% is
  // exactly 2 points); the lowest and highest of those are the full range.
  const sens8 = ddmSensitivity({ dividend: 2, growth: 0.05, longTermGrowth: 0.03, costOfEquity: 0.08 });
  assert.equal(sens8.grid[0][4].error, false, "6% vs 4%");
  assert.equal(ddmSensitivity({ dividend: 2, growth: 0.05, longTermGrowth: 0.035, costOfEquity: 0.065 }).grid[0][4].error, true, "5.5% vs 4.5%");
  const cells = sens8.grid.flat().filter((x) => !x.error).map((x) => x.price).sort((a, b) => a - b);
  assert.equal(cells.length, 25);
  const pctl = (p) => { const k = (cells.length - 1) * p; const i = Math.floor(k); return cells[i] + (cells[Math.ceil(k)] - cells[i]) * (k - i); };
  close(ok.low, pctl(0.25));
  close(ok.high, pctl(0.75));
  close(ok.fullLow, ddmValue({ dividend: 2, growth: 0.05, longTermGrowth: 0.02, costOfEquity: 0.10 }).value);
  close(ok.fullHigh, cells[cells.length - 1]);
  assert.ok(ok.fullLow < ok.low && ok.low < ok.base && ok.base < ok.high && ok.high < ok.fullHigh);
  assert.ok(ok.inputs.some((i) => /Dividend yield/.test(i.label) && i.value === "4.0%"));
  assert.ok(ok.inputs.some((i) => /Payout ratio/.test(i.label)));
  assert.ok(ok.inputs.some((i) => /last 5 years/.test(i.label)));
  assert.ok(ok.inputs.some((i) => /last 10 years/.test(i.label)));

  const bad = runDdm(c, { assumptions: { growth: 0.05, longTermGrowth: 0.04, costOfEquity: 0.04 } });
  assert.equal(bad.unavailable, true);
  assert.equal(bad.reason, DDM_ERROR);
});

function payer(over = {}) {
  return {
    ticker: "DIV", name: "Dividend Co", sector: "Consumer Staples", industry: "Beverages", is_financial: false,
    price: 50, priceTime: "2026-12-09T21:00:00Z",
    m: { market_cap: 5e9, revenue_ttm: 1e9, net_income_ttm: 3e8, dividends_per_share_ttm: 2, dividends_paid_ttm: 2e8, payout_ratio: 2 / 3, dividend_growth_5y: 0.06, dividend_growth_10y: 0.05 },
    ttm: {}, fy: [], stats: [], ...over,
  };
}

test("DDM uses the listed share's dividend: ADS ratio, and dividends paid for several share classes", () => {
  assert.equal(currentDividend(payer()), 2);
  assert.equal(currentDividend(payer({ ads_ratio: 3 })), 6);
  // Several classes: $200M paid ÷ (5B market cap ÷ $50) = $2.00 per listed share.
  assert.equal(currentDividend(payer({ share_classes: [{}, {}], m: { ...payer().m, dividends_per_share_ttm: 9 } })), 2);
});

test("a non-payer: DDM can't be calculated and Doesn't fit", () => {
  const c = payer({ m: { ...payer().m, dividends_per_share_ttm: null, dividends_paid_ttm: null } });
  const avail = methodAvailability(c, "ddm");
  assert.equal(avail.ok, false);
  assert.match(avail.reason, /hasn't paid a dividend/);
  assert.equal(labels(profile(steady(10, { div: false }))).ddm, "no");
});

test("DDM fits only with dividends in each of the last 3 years and a payout under 100%", () => {
  const twoOfThree = steady(10);
  twoOfThree[8] = [...twoOfThree[8].slice(0, 4), null, null];
  assert.equal(labels(profile(twoOfThree)).ddm, "no");
  const overpaying = steady(10, { payout: 1.2 });
  const p = profile(overpaying);
  assert.equal(labels(p).ddm, "no");
  assert.match(methodFit(companyTraits(p)).ddm.reason, /more in dividends than it earns/);
  // Dividends during a loss: no.
  const loss = profile(steady(10), { ttm: { revenue: 1000, net_income: -10, operating_income: -5, dividends_paid: 50 } });
  assert.equal(labels(loss).ddm, "no");
});

test("DDM assumptions: history defaults and bounds on Claude's proposal", () => {
  const d = ddmDefaults(payer());
  assert.equal(d.assumptions.growth, 0.06);
  assert.equal(d.assumptions.costOfEquity, 0.085);
  const p = parseDdmReply(JSON.stringify({ growth: 0.07, longTermGrowth: 0.08, costOfEquity: 0.09, reasons: { growth: "Dividends have grown steadily." } }), d);
  assert.equal(p.assumptions.growth, 0.07);
  assert.equal(p.assumptions.longTermGrowth, d.assumptions.longTermGrowth); // 8% is out of bounds
  assert.equal(p.reasons.growth, "Dividends have grown steadily.");
});

test("DDM Excel workbook: live formulas reproduce the value and the sensitivity grid", () => {
  const r = runDdm(payer(), { assumptions: { growth: 0.05, longTermGrowth: 0.03, costOfEquity: 0.08 } });
  const { wb, refs } = buildDdmWorkbook(r);
  const ws = wb.Sheets.DDM;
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
  close(cell(refs.rowValue, 1), 44.983865, 1e-7);
  close(cell(refs.firstSens + 2, 3), r.extra.sens.grid[2][2].price, 1e-7);
  close(cell(refs.rowImplied, 1), r.low, 1e-7);
  close(cell(refs.rowImplied, 3), r.high, 1e-7);
});

// ── Cycle-average P/E ──

test("cycle-average P/E: average 10-year net margin × trailing revenue", () => {
  const margins = [0.02, 0.15, 0.05, 0.2, 0.1, 0.08, 0.12, 0.03, 0.18, 0.07]; // average 10%
  const c = {
    ticker: "CYC", name: "Cycle Co", sector: "Information Technology", industry: "Semis", is_financial: false, price: 30,
    m: { market_cap: 3e9, revenue_ttm: 2e9, net_income_ttm: 4e8, pe: 7.5 },
    fy: margins.map((nm, i) => ({ fiscal_year: 2017 + i, revenue: 1e9, net_income: nm * 1e9 })),
    stats: [{ level: "industry", group_name: "Semis", metric: "pe", p25: 12, median: 18, p75: 25, n: 20 }],
  };
  const e = cycleAverageEarnings(c);
  close(e.avgMargin, 0.1);
  close(e.normalized, 2e8);  // 10% × $2B
  close(e.eps, 2);           // $200M ÷ 100M shares
  const r = runCyclePe(c);
  close(r.low, 24); close(r.base, 36); close(r.high, 50);
  assert.ok(r.inputs.some((i) => i.label === "Cycle-average P/E at the current price" && i.value === "15.0x"));
  const short = runCyclePe({ ...c, fy: c.fy.slice(-5) });
  assert.equal(short.unavailable, true);
});

// ── Method fit rules ──

test("banks and insurers: P/E, price-to-book and DDM fit; DCF and EV methods don't", () => {
  const bank = labels(profile(steady(10, { payout: 0.35 }), { isFinancial: true }));
  assert.equal(bank.pe, "best");
  assert.equal(bank.pb, "best");
  assert.equal(bank.ddm, "best");
  for (const id of ["dcf", "reverse-dcf", "forward-pe", "ev-ebitda", "ev-sales"]) assert.equal(bank[id], "no", id);
  // Price-to-book only appears for banks and insurers.
  assert.equal(labels(profile(steady(10))).pb, undefined);
});

test("unprofitable or early growth: EV/Sales and reverse DCF fit; P/E and DDM don't", () => {
  const years = Array.from({ length: 6 }, (_, i) => {
    const rev = 100 * Math.pow(1.5, i);
    return [rev, -rev * 0.4, -rev * 0.35, rev * 0.02, null, null];
  });
  const p = profile(years);
  const t = companyTraits(p);
  assert.equal(flags(t).earlyGrowth, true);
  assert.equal(flags(t).cyclical, false); // losses aren't a cycle
  const l = labels(p);
  assert.equal(l["ev-sales"], "best");
  assert.equal(l["reverse-dcf"], "best");
  assert.equal(l.pe, "no");
  assert.equal(l.ddm, "no");
  assert.equal(l["ev-ebitda"], "no"); // negative EBITDA
  // Fast growth with a high margin is not early growth.
  const profitableGrower = profile(Array.from({ length: 6 }, (_, i) => {
    const rev = 100 * Math.pow(1.4, i);
    return [rev, rev * 0.25, rev * 0.3, rev * 0.02, null, null];
  }));
  assert.equal(flags(companyTraits(profitableGrower)).earlyGrowth, false);
  assert.equal(labels(profitableGrower)["ev-sales"], "caution");
});

test("cyclical companies: EV/EBITDA and cycle-average P/E fit; trailing P/E is caution", () => {
  // Margins swing 5%–25% and revenue drops 30% in one year.
  const revs = [1000, 1200, 1300, 900, 1000, 1250, 1400, 980, 1100, 1350];
  const ms = [0.1, 0.2, 0.25, 0.05, 0.08, 0.2, 0.24, 0.06, 0.1, 0.22];
  const p = profile(revs.map((r, i) => [r, r * ms[i] * 0.8, r * ms[i], r * 0.05, 1, r * ms[i] * 0.8 * 0.3]));
  const t = companyTraits(p);
  assert.equal(flags(t).cyclical, true);
  const l = labels(p);
  assert.equal(l["ev-ebitda"], "best");
  assert.equal(l["cycle-pe"], "best");
  assert.equal(l.pe, "caution");
  assert.equal(l.dcf, "caution");
});

test("steady mature dividend payers: DDM, DCF and P/E fit", () => {
  const p = profile(steady(10, { payout: 0.6 }));
  assert.equal(flags(companyTraits(p)).matureDividend, true);
  const l = labels(p);
  assert.equal(l.ddm, "best");
  assert.equal(l.dcf, "best");
  assert.equal(l.pe, "best");
  // Payout 25–30%: caution. Under 25%: doesn't fit, because buybacks carry most of the value.
  assert.equal(labels(profile(steady(10, { payout: 0.27 }))).ddm, "caution");
  const low = methodFit(companyTraits(profile(steady(10, { payout: 0.1 }))));
  assert.equal(low.ddm.label, "no");
  assert.match(low.ddm.reason, /only 10% of its profit as dividends.*buybacks/);
});

test("capital heavy: EV/EBITDA is caution", () => {
  const p = profile(steady(10, { capex: 0.3 }));
  assert.equal(flags(companyTraits(p)).capitalHeavy, true);
  const fit = methodFit(companyTraits(p));
  assert.equal(fit["ev-ebitda"].label, "caution");
  assert.match(fit["ev-ebitda"].reason, /30% of its revenue on equipment/);
});

test("short history (e.g. a recent spinoff): caution on methods that need long trends", () => {
  const p = profile(steady(3, { div: false }));
  const t = companyTraits(p);
  assert.equal(flags(t).shortHistory, true);
  const fit = methodFit(t);
  for (const id of ["dcf", "reverse-dcf", "forward-pe"]) {
    assert.equal(fit[id].label, "caution", id);
  }
  assert.match(fit.dcf.reason, /only three years of results/);
  assert.equal(fit["cycle-pe"].label, "no");
  assert.equal(fit["ev-ebitda"].label, "best"); // doesn't need a long trend
});

test("stock splits aren't counted as dividend cuts", () => {
  // 4-for-1 split in year 5: per-share dividend drops from 3.00 to 0.80, total paid keeps rising.
  const rows = [2.4, 2.6, 2.8, 3.0, 0.8, 0.85, 0.9].map((d, i) => ({ fiscal_year: 2018 + i, dividends_per_share: d, dividends_paid: 100 + 5 * i }));
  const { dps, splits } = splitAdjustedDividends(rows);
  assert.deepEqual(splits, [{ fiscalYear: 2022, factor: 4 }]);
  close(dps[3], 0.75);
  const t = companyTraits({ fy: rows.map((r) => ({ ...r, revenue: 1000, net_income: 200, operating_income: 250 })), ttm: { revenue: 1000, net_income: 200, dividends_paid: 130 } });
  assert.equal(t.dividendCuts10, 0);
  assert.ok(t.dividendGrowth5y > 0);
});

test("labels sort Best fit first; every method has a reason with no banned words", () => {
  const fit = methodFit(companyTraits(profile(steady(10))));
  const order = sortByFit(Object.keys(fit), fit);
  const ranks = order.map((id) => ({ best: 0, caution: 1, no: 2 }[fit[id].label]));
  assert.deepEqual(ranks, [...ranks].sort());
  for (const p of [profile(steady(10)), profile(steady(10), { isFinancial: true }), profile(steady(3, { div: false })), profile(steady(10, { capex: 0.3, payout: 1.5 }))]) {
    for (const [id, v] of Object.entries(methodFit(companyTraits(p)))) {
      assert.ok(FIT_METHODS.includes(id));
      assert.ok(v.reason.length > 20, id);
      assert.ok(!hasForbiddenWords(v.reason), v.reason);
    }
  }
  // Every fit method has an explanation page.
  for (const id of FIT_METHODS) assert.ok(METHOD_BY_ID[id]?.explanation, id);
});

test("pipeline rows → traits; the summary keeps each run's fit label", () => {
  const periods = [
    { type: "FY", fiscalYear: 2025, end: "2025-12-31", values: { revenue: { value: 100 }, net_income: { value: 10 }, dividends_per_share: { value: 1 } } },
    { type: "TTM", end: "2026-09-30", values: { revenue: { value: 110 }, net_income: { value: 12 }, dividends_paid: { value: 5 } } },
  ];
  const rows = rowsFromPeriods(periods);
  assert.equal(rows.fy[0].dividends_per_share, 1);
  assert.equal(rows.ttm.dividends_paid, 5);
  assert.equal(companyTraits(rows).payoutRatio, 5 / 12);
  const row = toSavedSummaryRow("X", "X Co", [{ method: "pe", methodName: "Trailing P/E", low: 1, base: 2, high: 3, fit: { label: "best", labelText: "Best fit", reason: "r" } }], 2);
  assert.equal(row.results.runs[0].fit.label, "best");
});

test("banks and insurers without an operating income line aren't treated as early growth", () => {
  const years = Array.from({ length: 10 }, (_, i) => {
    const rev = 1000 * Math.pow(1.25, i);
    return [rev, rev * 0.1, null, null, 1 + i * 0.1, rev * 0.1 * 0.3];
  });
  const t = companyTraits(profile(years, { isFinancial: true }));
  assert.equal(flags(t).highGrowth, true);
  assert.equal(flags(t).earlyGrowth, false);
});

test("profitability uses operating income: a non-operating write-down isn't a loss year", () => {
  // AMZN-style: year 7 has an operating profit but a net loss from an investment write-down.
  const years = steady(10, { div: false });
  years[7] = [years[7][0], -years[7][0] * 0.01, years[7][0] * 0.05, years[7][3], null, null];
  const t = companyTraits(profile(years));
  assert.equal(t.profitableYears5, 5);
  assert.equal(flags(t).consistentProfit, true);
  assert.equal(methodFit(t).dcf.label, "best");
  // Operating profit but a net loss over the last 12 months: P/E can't be calculated.
  const netLoss = profile(steady(10), { ttm: { revenue: 1000, operating_income: 100, net_income: -20, d_and_a: 30 } });
  const fit = methodFit(companyTraits(netLoss));
  assert.equal(fit.pe.label, "no");
  assert.match(fit.pe.reason, /net loss/);
  // An operating loss is unprofitable.
  const opLoss = profile(steady(10), { ttm: { revenue: 1000, operating_income: -10, net_income: 50 } });
  assert.equal(flags(companyTraits(opLoss)).unprofitable, true);
});

// ── Missing years are unknown, never losses (HON after its spin-off recast) ──

const blankYear = (fiscal_year) => ({ fiscal_year, period_end: `${fiscal_year}-12-31`, revenue: null, net_income: null, operating_income: null, capex: null, dividends_per_share: null, dividends_paid: null });
function withEnds(p) {
  return { ...p, fy: p.fy.map((r) => ({ ...r, period_end: r.period_end ?? `${r.fiscal_year}-12-31` })) };
}

test("years without figures don't count as losses: three profitable years after a recast", () => {
  const p = withEnds(profile(steady(3)));
  p.fy = [...Array.from({ length: 9 }, (_, i) => blankYear(2007 + i)), ...p.fy];
  const t = companyTraits({ ...p, isFinancial: false });
  assert.equal(t.profitYearsKnown5, 3);
  assert.equal(t.profitableYears5, 3);
  assert.equal(t.lossYears5, 0);
  const fit = methodFit({ ...t, spinOff: { recast: true } });
  assert.equal(fit.pe.label, "caution");
  assert.doesNotMatch(fit.pe.reason, /only some/);
  assert.match(fit.pe.reason, /only three of the last five years/);
  assert.match(fit.pe.reason, /profitable in all three/);
  assert.match(fit.dcf.reason, /business as it is now/);
  assert.doesNotMatch(fit["forward-pe"].reason, /uneven/);
  // Dividends: the blank years aren't years without a dividend.
  assert.equal(t.dividendYearsPaid3, 3);
  assert.equal(t.dividendYearsKnown10, 3);
});

test("a year with revenue but no profit figure is unknown; real losses still count", () => {
  const years = steady(10);
  years[8] = [years[8][0], null, null, years[8][3], years[8][4], years[8][5]];
  const t = companyTraits(profile(years));
  assert.equal(t.profitYearsKnown5, 4);
  assert.equal(t.lossYears5, 0);
  const fit = methodFit(t);
  assert.equal(fit.pe.label, "best");
  assert.match(fit.pe.reason, /four of the last five years \(one without figures\)/);
  assert.doesNotMatch(fit.dcf.reason, /uneven/);
  const losses = steady(10);
  for (const i of [6, 8]) losses[i] = [losses[i][0], -10, -5, losses[i][3], losses[i][4], losses[i][5]];
  const lt = companyTraits(profile(losses));
  assert.equal(lt.lossYears5, 2);
  assert.match(methodFit(lt).pe.reason, /made a loss in two of the last five years/);
});

test("a short transition period isn't a fiscal year, and gaps aren't one year's change", () => {
  // BRT: fiscal year moved from September to December; the 3-month stub isn't a year or a 75% sales drop.
  const fy = steady(8).map(([revenue, net_income, operating_income, capex], i) => ({ fiscal_year: 2016 + i, period_end: `${2016 + i}-09-30`, revenue, net_income, operating_income, capex }));
  fy.splice(3, 0, { fiscal_year: 2018, period_end: "2018-12-31", revenue: fy[2].revenue / 4, net_income: 1, operating_income: 1, capex: 1 });
  const t = companyTraits({ fy, ttm: fy[fy.length - 1] });
  assert.equal(t.historyYears, 8);
  assert.equal(t.revenueDeclineYears10, 0);
  // A gap of three years isn't one year's growth.
  const gap = steady(8).map(([revenue, net_income, operating_income], i) => ({ fiscal_year: i < 4 ? 2014 + i : 2017 + i, period_end: `${i < 4 ? 2014 + i : 2017 + i}-12-31`, revenue: i < 4 ? revenue * 3 : revenue, net_income, operating_income }));
  const g = companyTraits({ fy: gap, ttm: gap[gap.length - 1] });
  assert.equal(g.revenueDeclineYears10, 0);
  assert.equal(g.missingYears10, 3);
  assert.match(methodFit(companyTraits({ fy: gap.slice(-4).concat([]), ttm: gap[gap.length - 1] })).dcf.reason, /only four years of results/);
});
