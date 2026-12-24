import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HyperFormula } from "hyperformula";
import XLSXStyle from "xlsx-js-style";
import {
  peerStats, benchmarkFor, runComparison, runDcf, runReverseDcf, runForwardPe, solveImpliedGrowth, dcfBase,
  methodAvailability, oneTimeCheck, agreement, toSavedRow, toSavedSummaryRow, modelForwardEps, equivalentShares, impliedPrice, gridRange,
} from "./compute.js";
import { historyDefaults, parseAssumptionReply, proposeAssumptions, buildAssumptionContext, ASSUMPTION_SYSTEM_PROMPT } from "./assumptions.js";
import { saveResult, saveSummary, addRun } from "./saved.js";
import { cleanQuery } from "./data.js";
import { buildComparisonWorkbook, buildForwardPeWorkbook, buildSummaryWorkbook, buildDcfValuationWorkbook } from "./excel.js";
import { METHODS, FINANCIAL_SKIP_REASON } from "./content.js";
import { DISCLAIMER, hasForbiddenWords, FORBIDDEN_WORDS, ALLOWED_PHRASES, summarySentence, position } from "./wording.js";
import { computeDCF, computeSensitivity, validateAssumptions } from "../dcf.js";
import { computeGroupStats } from "../market/sectors.js";

const close = (a, b, tol = 1e-6, msg) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${msg ?? ""} expected ${b}, got ${a}`);

const IND = "Software & IT Services";
const SEC = "Information Technology";
const stat = (level, metric, p25, median, p75, n) => ({ level, group_name: level === "industry" ? IND : SEC, metric, p25, median, p75, n, computed_at: "2026-12-06T09:30:00Z" });

const STATS = [
  stat("industry", "pe", 20, 25, 30, 12),
  stat("sector", "pe", 15, 22, 35, 300),
  stat("industry", "ev_ebitda", 10, 14, 18, 11),
  stat("sector", "ev_ebitda", 8, 12, 20, 280),
  stat("industry", "ev_sales", 2, 4, 6, 15),
  stat("sector", "ev_sales", 1, 3, 5, 310),
  stat("industry", "revenue_growth", 0, 0.09, 0.2, 15),
  stat("industry", "operating_margin", 0.05, 0.18, 0.3, 15),
];

// Revenue grows 8% a year for 11 fiscal years, ending at $1B.
const FY = Array.from({ length: 11 }, (_, i) => ({ fiscal_year: 2016 + i, period_end: `${2016 + i}-12-31`, revenue: 1e9 / Math.pow(1.08, 10 - i) }));

function company(over = {}) {
  const base = {
    cik: 1, ticker: "TEST", name: "Test Co", sector: SEC, industry: IND, is_financial: false,
    price: 50, priceTime: "2026-12-09T21:00:00Z",
    m: {
      period_end: "2026-09-30", balance_sheet_date: "2026-09-30",
      revenue_ttm: 1e9, operating_income_ttm: 2e8, net_income_ttm: 1.5e8, ebitda_ttm: 2.5e8,
      cash: 1e8, total_debt: 3e8, total_equity: 6e8, market_cap: 5e9, pe: 5e9 / 1.5e8,
      revenue_growth: 0.08, operating_margin: 0.2, net_margin: 0.15,
    },
    ttm: { income_tax: 4e7, interest_expense: 1e7, d_and_a: 5e7, capex: 6e7 },
    fy: FY,
    stats: STATS,
  };
  return { ...base, ...over, m: { ...base.m, ...(over.m || {}) }, ttm: { ...base.ttm, ...(over.ttm || {}) } };
}

// ── Percentiles and peer groups ──

test("percentile math on a hand-checked peer group (negatives excluded)", () => {
  // Valid values sorted: 5, 10, 15, 20, 30 → p25 at position 1, median at 2, p75 at 3.
  assert.deepEqual(peerStats([5, 30, 10, 20, -3, 15, null]), { p25: 10, median: 15, p75: 20, n: 5 });
  // Interpolated: 8, 10, 14, 18 → p25 = 8 + 0.75×2 = 9.5; median 12; p75 = 14 + 0.25×4 = 15.
  assert.deepEqual(peerStats([18, 8, 14, 10]), { p25: 9.5, median: 12, p75: 15, n: 4 });
  // The pipeline's group statistics use the same math.
  const rows = [5, 30, 10, 20, -3, 15].map((pe) => ({ pe, industry: "X", sector: "Y" }));
  const s = computeGroupStats(rows).find((r) => r.level === "industry" && r.metric === "pe");
  assert.deepEqual([s.p25, s.median, s.p75, s.n], [10, 15, 20, 5]);
});

test("comparison methods apply the peer 25th / median / 75th percentiles to the company", () => {
  const c = company();
  const shares = equivalentShares(c);
  assert.equal(shares, 1e8);

  const pe = runComparison(c, "pe");
  // Net income $150M ÷ 100M shares × 20 / 25 / 30.
  close(pe.low, 30); close(pe.base, 37.5); close(pe.high, 45);
  assert.equal(pe.benchmark.level, "industry");
  assert.equal(pe.benchmark.n, 12);
  assert.equal(pe.position, "above");
  close(pe.changeLow, -0.4);
  close(pe.changeHigh, -0.1);

  const ev = runComparison(c, "ev-ebitda");
  // (multiple × $250M − $300M debt + $100M cash) ÷ 100M shares.
  close(ev.low, 23); close(ev.base, 33); close(ev.high, 43);

  const sales = runComparison(c, "ev-sales");
  close(sales.low, 18); close(sales.base, 38); close(sales.high, 58);
  assert.equal(sales.position, "within");
  assert.match(sales.summary, /within the EV\/Sales estimate range of \$18\.00–\$58\.00/);
});

test("industry falls back to sector when it has fewer than 8 valid companies", () => {
  const thin = STATS.map((s) => (s.level === "industry" && s.metric === "pe" ? { ...s, n: 7 } : s));
  const r = runComparison(company({ stats: thin }), "pe");
  assert.equal(r.benchmark.level, "sector");
  assert.equal(r.benchmark.group_name, SEC);
  assert.equal(r.benchmark.n, 300);
  close(r.low, 22.5); close(r.base, 33); close(r.high, 52.5);
  // Exactly 8 is enough for the industry.
  const eight = STATS.map((s) => (s.level === "industry" && s.metric === "pe" ? { ...s, n: 8 } : s));
  assert.equal(benchmarkFor(company({ stats: eight }), "pe").level, "industry");
  // Price-to-book uses the peer list itself with the same rule.
  const bank = company({ is_financial: true });
  const seven = { industry: [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6].map((value) => ({ value })), sector: [0.8, 1, 1.2, 1.4, 1.6].map((value) => ({ value })) };
  assert.equal(benchmarkFor(bank, "pb", seven).level, "sector");
});

// ── DCF, reverse DCF, forward P/E ──

test("DCF uses real base-year figures and the inner sensitivity grid for low / high", () => {
  const c = company();
  const plan = historyDefaults(c);
  const r = runDcf(c, plan);
  const a = validateAssumptions({ ...plan.assumptions, ...dcfBase(c) });
  assert.equal(a.baseRevenue, 1e9);
  assert.equal(a.netDebt, 2e8);
  assert.equal(a.sharesOutstanding, 1e8);
  close(r.base, computeDCF(a).impliedSharePrice);
  assert.ok(r.low < r.base && r.base < r.high);
  // Low and high: the 25th and 75th percentiles of the 5×5 grid.
  const cells = computeSensitivity(a).grid.flat().filter((x) => !x.error).map((x) => x.price);
  close(r.low, gridRange(cells).low);
  close(r.high, gridRange(cells).high);
  assert.equal(r.usedAI, false);
});

test("reverse DCF round trip: the solved growth reproduces the price", () => {
  const c = company();
  const plan = historyDefaults(c);
  const a = validateAssumptions({ ...plan.assumptions, ...dcfBase(c) });
  for (const g of [-0.05, 0.03, 0.07, 0.22]) {
    const target = computeDCF({ ...a, revenueGrowth: Array(10).fill(g) }).impliedSharePrice;
    const solved = solveImpliedGrowth(a, target);
    assert.equal(solved.bound, null);
    close(solved.growth, g, 1e-5, `growth ${g}`);
    const r = runReverseDcf(company({ price: target, m: { market_cap: target * 1e8 } }), plan); // same share count
    close(r.extra.impliedGrowth, g, 1e-5);
  }
  const r = runReverseDcf(c, plan);
  close(r.extra.cagr5, 0.08, 1e-9);
  close(r.extra.cagr10, 0.08, 1e-9);
  assert.equal(r.extra.industryMedianGrowth, 0.09);
  assert.match(r.summary, /grows about .* a year for the next ten years/);
  assert.match(r.summary, /last five years/);
  assert.match(r.summary, /a typical similar company grew last year/);
  // Unreachable prices report the search limit instead of a wrong number.
  assert.equal(solveImpliedGrowth(a, 1e6).bound, "above");
});

test("Model Forward P/E: next year's EPS from the DCF projection, labeled as FinModel's projection", () => {
  const c = company();
  const plan = historyDefaults(c);
  const f = modelForwardEps(c, plan.assumptions);
  const a = f.assumptions;
  const ebit = 1e9 * (1 + a.revenueGrowth[0]) * (a.ebitdaMargin - a.daPct);
  close(f.eps, ((ebit - 1e7) * (1 - a.taxRate)) / 1e8);
  const r = runForwardPe(c, plan);
  close(r.low, 20 * f.eps); close(r.base, 25 * f.eps); close(r.high, 30 * f.eps);
  assert.ok(r.inputs.some((i) => /FinModel's own projection, not an analyst forecast/.test(i.label)));
});

// ── Banks, insurers and negative earnings ──

test("banks and insurers skip DCF, EV/EBITDA and EV/Sales with an explanation, and use P/E and price-to-book", () => {
  const bank = company({ is_financial: true, industry: "Banks", sector: "Financials", m: { ebitda_ttm: null } });
  for (const id of ["dcf", "reverse-dcf", "forward-pe", "ev-ebitda", "ev-sales"]) {
    const avail = methodAvailability(bank, id);
    assert.equal(avail.ok, false, id);
    assert.equal(avail.reason, FINANCIAL_SKIP_REASON);
  }
  assert.equal(runDcf(bank, historyDefaults(bank)).unavailable, true);
  assert.equal(methodAvailability(bank, "pe").ok, true);

  const peers = { industry: [0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6].map((value, i) => ({ ticker: `B${i}`, value })), sector: [] };
  const pb = runComparison(bank, "pb", { peers });
  assert.equal(pb.benchmark.level, "industry");
  assert.equal(pb.benchmark.n, 9);
  // Book value $600M ÷ 100M shares = $6 a share × 1.0 / 1.2 / 1.4.
  close(pb.low, 6); close(pb.base, 7.2); close(pb.high, 8.4);
  assert.equal(methodAvailability(company(), "pb").ok, false); // only for banks and insurers
  assert.equal(methodAvailability(company({ is_financial: true, m: { total_equity: null } }), "pb").ok, false);
});

test("P/E is skipped with an explanation when trailing earnings are zero or negative", () => {
  for (const ni of [0, -5e7]) {
    const r = runComparison(company({ m: { net_income_ttm: ni, pe: null } }), "pe");
    assert.equal(r.unavailable, true);
    assert.match(r.reason, /no profit \(or a loss\)/);
    assert.equal(r.low, null);
  }
  // A projected loss next year also stops the forward P/E.
  const loss = company({ m: { ebitda_ttm: 1e7, operating_income_ttm: 5e6, operating_margin: 0.005 }, ttm: { interest_expense: 2e8 } });
  assert.equal(runForwardPe(loss, historyDefaults(loss)).unavailable, true);
});

// ── One-time items ──

test("one-time item warnings: GOOGL-style gains, MRK-style charges, PANW-style P/E outlier", () => {
  // GOOGL-style: large investment gains lift net income well above operating income after tax.
  const googl = company({ m: { operating_income_ttm: 1e8, net_income_ttm: 1.8e8, pe: 5e9 / 1.8e8 }, ttm: { income_tax: 2e7 } });
  const g = runComparison(googl, "pe");
  assert.deepEqual(g.warnings.map((w) => w.kind), ["gains"]);
  assert.match(g.warnings[0].text, /large gains from outside its main business.*P\/E may look lower/);
  // Alternative: operating income $100M × (1 − 10% tax) = $90M.
  close(g.alternative.quantity, 9e7);
  close(g.alternative.low, 18); close(g.alternative.base, 22.5); close(g.alternative.high, 27);

  // MRK-style: a large one-time charge cuts net income; the P/E is also far above peers.
  const mrk = company({ m: { operating_income_ttm: 3e8, net_income_ttm: 4e7, pe: 5e9 / 4e7 }, ttm: { income_tax: 1e7 } });
  const m = runComparison(mrk, "pe");
  assert.deepEqual(m.warnings.map((w) => w.kind), ["costs", "outlier"]);
  assert.match(m.warnings[0].text, /one-time costs.*P\/E may look higher/);
  assert.match(m.warnings[1].text, /more than three times higher than the typical similar company/);
  close(m.alternative.quantity, 2.4e8);

  // PANW-style: earnings close to operating income, but the P/E is extreme.
  const panw = company({ m: { pe: 826.5 } });
  const p = oneTimeCheck(panw, { companyPe: 826.5, peerMedianPe: 25 });
  assert.deepEqual(p.warnings.map((w) => w.kind), ["outlier"]);
  assert.match(p.warnings[0].text, /826\.5x/);

  // The same warnings appear on the Model Forward P/E, with the alternative.
  const fwd = runForwardPe(mrk, historyDefaults(mrk));
  assert.ok(fwd.warnings.some((w) => w.kind === "costs"));
  assert.ok(fwd.alternative);

  // No warning for ordinary earnings.
  const clean = runComparison(company(), "pe");
  assert.equal(clean.warnings.length, 0);
  assert.equal(clean.alternative, null);
});

// ── Assumptions from Claude ──

test("Claude's proposal: only in-bounds rates are used, reasons with dollar figures or banned words are dropped", () => {
  const c = company();
  const defaults = historyDefaults(c);
  // One rate per projection year (this company's projection is 10 years).
  const years = defaults.assumptions.revenueGrowth.length;
  const growth = Array.from({ length: years }, (_, i) => 0.1 - i * 0.007);
  const reply = JSON.stringify({
    revenueGrowth: growth, ebitdaMargin: 0.27, wacc: 0.4, terminalGrowth: 0.025,
    reasons: { revenueGrowth: "Revenue reached $1.2 billion, so growth slows.", ebitdaMargin: "Margins have widened steadily.", terminalGrowth: `A ${["b", "uy"].join("")} signal.` },
  });
  const p = parseAssumptionReply(reply, defaults);
  assert.equal(p.source, "ai");
  assert.deepEqual(p.assumptions.revenueGrowth, growth);
  // A growth array of the wrong length is ignored; the default path is kept.
  const short = parseAssumptionReply(JSON.stringify({ revenueGrowth: [0.1, 0.09, 0.08, 0.06, 0.05], ebitdaMargin: 0.27 }), defaults);
  assert.deepEqual(short.assumptions.revenueGrowth, defaults.assumptions.revenueGrowth);
  assert.equal(p.assumptions.ebitdaMargin, 0.27);
  assert.equal(p.assumptions.wacc, defaults.assumptions.wacc); // 40% is out of bounds
  assert.equal(p.reasons.ebitdaMargin, "Margins have widened steadily.");
  assert.equal(p.reasons.revenueGrowth, "AI-suggested.");
  assert.equal(p.reasons.terminalGrowth, "AI-suggested.");
  assert.equal(parseAssumptionReply("not json", defaults), null);
  // Claude never receives dollar figures.
  assert.doesNotMatch(buildAssumptionContext(c), /\$/);
  assert.match(ASSUMPTION_SYSTEM_PROMPT, /Never state any dollar amount/);
});

test("valuation runs that call Claude use the daily limit; when it's used up, history defaults are used without calling Claude", async () => {
  const c = company();
  let asked = 0;
  const ask = async () => { asked++; return JSON.stringify({ revenueGrowth: [0.1, 0.1, 0.1, 0.1, 0.1], ebitdaMargin: 0.3, wacc: 0.1, terminalGrowth: 0.03, reasons: {} }); };
  const ok = await proposeAssumptions(c, { consume: async () => ({ allowed: true, used: 5, limit: 30 }), ask });
  assert.equal(ok.source, "ai");
  assert.equal(asked, 1);
  const limited = await proposeAssumptions(c, { consume: async () => ({ allowed: false, used: 30, limit: 30 }), ask });
  assert.equal(limited.limitReached, true);
  assert.equal(limited.source, "history");
  assert.equal(asked, 1);
});

// ── Saving and the summary ──

function mockSupabase() {
  const inserted = [];
  return {
    inserted,
    from(table) {
      return {
        insert(row) {
          inserted.push({ table, row });
          return { select: () => ({ single: async () => ({ data: { id: `id-${inserted.length}`, created_at: "2026-12-09T22:00:00Z" }, error: null }) }) };
        },
      };
    },
  };
}

test("Save writes one method's result to saved_valuations; unavailable results can't be saved", async () => {
  const sb = mockSupabase();
  const r = runComparison(company(), "ev-sales");
  const saved = await saveResult(sb, r);
  assert.equal(saved.id, "id-1");
  const { table, row } = sb.inserted[0];
  assert.equal(table, "saved_valuations");
  assert.equal(row.ticker, "TEST");
  assert.equal(row.method, "ev-sales");
  assert.equal(row.results.low, r.low);
  assert.equal(row.results.position, "within");
  assert.ok(row.results.sources.length >= 3);
  assert.ok(!("user_id" in row)); // set by the database from the session
  await assert.rejects(saveResult(sb, runComparison(company({ m: { net_income_ttm: -1 } }), "pe")));
});

test("summary: latest run per method, agreement note, and saving the summary", async () => {
  const c = company();
  let runs = [];
  runs = addRun(runs, runComparison(c, "pe"));
  runs = addRun(runs, runComparison(c, "ev-sales"));
  runs = addRun(runs, runComparison(c, "pe")); // re-run replaces the earlier P/E
  assert.deepEqual(runs.map((r) => r.method), ["ev-sales", "pe"]);

  const agree = agreement(runs, c.price);
  // P/E 30–45, EV/Sales 18–58: overlap 30–45; price $50 is within one range.
  assert.deepEqual(agree.overlap, [30, 45]);
  assert.match(agree.text, /All 2 methods overlap between \$30\.00 and \$45\.00/);
  assert.match(agree.text, /within 1 of the 2 ranges/);

  const far = agreement([{ low: 10, base: 12, high: 14 }, { low: 40, base: 50, high: 60 }], 30);
  assert.equal(far.overlap, null);
  assert.match(far.text, /disagree a lot/);

  const sb = mockSupabase();
  await saveSummary(sb, { ticker: "TEST", companyName: "Test Co", results: runs, price: c.price });
  const row = sb.inserted[0].row;
  assert.equal(row.method, "summary");
  assert.equal(row.results.runs.length, 2);
  assert.match(row.results.agreement, /overlap/);
  await assert.rejects(saveSummary(sb, { ticker: "TEST", companyName: "Test Co", results: [], price: 50 }));
  assert.deepEqual(toSavedSummaryRow("TEST", "Test Co", runs, 50).inputs.methods, ["ev-sales", "pe"]);
});

// ── Excel ──

function sheetToArray(ws) {
  const range = XLSXStyle.utils.decode_range(ws["!ref"]);
  const rows = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row = [];
    for (let col = range.s.c; col <= range.e.c; col++) {
      const cell = ws[XLSXStyle.utils.encode_cell({ r, c: col })];
      row.push(cell ? (cell.f ? `=${cell.f}` : cell.v ?? null) : null);
    }
    rows.push(row);
  }
  return rows;
}
function evaluateBook(wb) {
  const sheets = Object.fromEntries(wb.SheetNames.map((n) => [n, sheetToArray(wb.Sheets[n])]));
  const hf = HyperFormula.buildFromSheets(sheets, { licenseKey: "gpl-v3" });
  return (sheet, row, col) => hf.getCellValue({ sheet: hf.getSheetId(sheet), row, col });
}

test("Excel: comparison, forward P/E, DCF and summary workbooks recalculate to the on-screen numbers", () => {
  const c = company({ m: { operating_income_ttm: 3e8, net_income_ttm: 4e7, pe: 5e9 / 4e7 }, ttm: { income_tax: 1e7 } });
  const ev = runComparison(c, "ev-ebitda");
  let { wb, refs } = buildComparisonWorkbook(ev);
  let cell = evaluateBook(wb);
  close(cell("Valuation", refs.rowImplied, 1), ev.low); close(cell("Valuation", refs.rowImplied, 2), ev.base); close(cell("Valuation", refs.rowImplied, 3), ev.high);
  assert.equal(cell("Valuation", refs.rowPosition, 1), "above the range"); // $50 vs $23–$43

  const pe = runComparison(c, "pe");
  ({ wb, refs } = buildComparisonWorkbook(pe));
  cell = evaluateBook(wb);
  close(cell("Valuation", refs.rowAltPerShare, 2), pe.alternative.base);

  const fwd = runForwardPe(c, historyDefaults(c));
  ({ wb, refs } = buildForwardPeWorkbook(fwd));
  cell = evaluateBook(wb);
  close(cell("Forward P-E", refs.rowEps, 1), fwd.extra.forwardEps);
  close(cell("Forward P-E", refs.rowImplied, 2), fwd.base);
  close(cell("Forward P-E", refs.rowFpe, 1), fwd.extra.forwardPe);

  const dcf = runDcf(c, historyDefaults(c));
  ({ wb, refs } = buildDcfValuationWorkbook(dcf));
  cell = evaluateBook(wb);
  close(cell("Valuation", refs.rowImplied, 2), dcf.base, 1e-6);

  const rev = runReverseDcf(c, historyDefaults(c));
  ({ wb, refs } = buildDcfValuationWorkbook(rev));
  cell = evaluateBook(wb);
  close(cell("Valuation", refs.rowCheck, 1), c.price, 1e-4);

  const runs = [ev, pe];
  ({ wb, refs } = buildSummaryWorkbook({ ticker: "TEST", companyName: "Test Co", price: c.price, results: runs }));
  cell = evaluateBook(wb);
  close(cell("Summary", refs.rowOverlapLo, 1), Math.max(ev.low, pe.low));
});

// ── Wording ──

function collectStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}

test("no banned words in any rendered valuation text", () => {
  assert.ok(hasForbiddenWords("This stock looks undervalued"));
  assert.ok(hasForbiddenWords("Price target: $50"));
  assert.ok(!hasForbiddenWords("Buying a house with a mortgage"));

  const texts = [DISCLAIMER, FINANCIAL_SKIP_REASON, ...collectStrings(METHODS)];
  const fixtures = [
    company(),
    company({ m: { operating_income_ttm: 1e8, net_income_ttm: 1.8e8 }, ttm: { income_tax: 2e7 } }),
    company({ m: { operating_income_ttm: 3e8, net_income_ttm: 4e7, pe: 125 } }),
    company({ m: { net_income_ttm: -1e7, pe: null } }),
    company({ is_financial: true }),
    company({ price: null }),
  ];
  for (const c of fixtures) {
    const plan = historyDefaults(c);
    texts.push(...collectStrings(plan.reasons));
    const results = [
      runComparison(c, "pe"), runComparison(c, "ev-ebitda"), runComparison(c, "ev-sales"),
      runComparison(c, "pb", { peers: { industry: [], sector: [] } }),
      runDcf(c, plan), runReverseDcf(c, plan), runForwardPe(c, plan),
    ];
    for (const r of results) texts.push(...collectStrings(r));
    texts.push(agreement(results, c.price).text);
  }
  texts.push(summarySentence({ companyName: "X", methodName: "P/E", currentPrice: 1, low: 2, high: 3 }));
  const bad = texts.filter(hasForbiddenWords);
  assert.deepEqual(bad, []);

  // Every source file behind the valuation pages, including JSX text.
  const files = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.js$/.test(f.name) && !f.name.endsWith(".test.js")) files.push(p);
    }
  };
  walk(path.resolve("app/valuation"));
  walk(path.resolve("lib/valuation"));
  assert.ok(files.length > 10);
  for (const f of files) {
    const m = fs.readFileSync(f, "utf8").replace(ALLOWED_PHRASES, " ").match(FORBIDDEN_WORDS);
    assert.equal(m, null, `${f} contains "${m?.[0]}"`);
  }
});

test("factual trade terms are allowed; recommendations are still blocked", () => {
  const S = ["s", "ell"].join("");
  const B = ["b", "uy"].join("");
  for (const ok of ["Net insider sales of $284M", "share sales by officers", "insider purchases", "sales to cover taxes", `${S} to cover`, `a ${S}-to-cover sale`, "Bought back shares", "buybacks"]) {
    assert.equal(hasForbiddenWords(ok), false, ok);
  }
  for (const bad of [`You should ${S}`, `insider sales, so ${S} now`, `a ${B} rating`, `${S} the shares before the insiders do`, ["under", "valued"].join("")]) {
    assert.equal(hasForbiddenWords(bad), true, bad);
  }
  // Credit ratings are a business some companies run; a rating as a verdict on the stock is still blocked.
  const R = ["rat", "ing"].join("");
  for (const ok of [`credit ${R}s`, `a credit ${R} agency`, `S&P Global ${R[0].toUpperCase()}${R.slice(1)}s is registered`, `the ${R}s segment`, `nationally recognized statistical ${R} organization`]) assert.equal(hasForbiddenWords(ok), false, ok);
  for (const bad of [`an analyst ${R} on the stock`, `${R}s from analysts`, `credit ${R}s say this is a ${B}`]) assert.equal(hasForbiddenWords(bad), true, bad);
});

test("position and summary sentence say below, within or above", () => {
  assert.equal(position(9, 10, 20), "below");
  assert.equal(position(10, 10, 20), "within");
  assert.equal(position(21, 10, 20), "above");
  assert.match(summarySentence({ companyName: "Acme", methodName: "EV/Sales", currentPrice: 9, low: 10, high: 20 }), /below the EV\/Sales estimate range/);
});

test("search text is cleaned before it reaches a database filter; implied price floors at zero", () => {
  assert.equal(cleanQuery("brk.b"), "brk.b");
  assert.equal(cleanQuery("a,b(c)%*"), "abc");
  assert.equal(impliedPrice(5, 1e8, { basis: "ev", debt: 1e10, cash: 0, shares: 1e6 }), 0);
});

test("EV methods and the DCF bridge subtract cash plus investments", async () => {
  const { liquidAssets } = await import("./compute.js");
  const c = company({ m: { cash: 1e8, short_term_investments: 2e8, long_term_marketable_securities: 3e8, cash_and_investments: 6e8 } });
  assert.equal(liquidAssets(c.m), 6e8);
  assert.equal(dcfBase(c).netDebt, 3e8 - 6e8);
  const ev = runComparison(c, "ev-ebitda");
  close(ev.low, (10 * 2.5e8 - 3e8 + 6e8) / 1e8);
  assert.match(ev.inputs.find((i) => i.label === "Cash and investments").note, /short-term investments \$200\.0M \+ long-term marketable securities \$300\.0M/);
  assert.equal(liquidAssets({ cash: 7 }), 7);
});

// ── Valuation page: what this means, implied growth, sensitivity ──

test("the 10-year implied growth reproduces today's price, and the page text stays neutral", async () => {
  const { impliedGrowth10, impliedGrowthLine, impliedGrowthTip, meaningSentences, sensitivityGrid, IMPLIED_YEARS } = await import("./meaning.js");
  const c = company();
  const g = impliedGrowth10(c);
  assert.ok(g && g.bound === null, "solved inside the bounds");
  const a = { ...historyDefaults(c).assumptions, ...dcfBase(c), revenueGrowth: Array(IMPLIED_YEARS).fill(g.growth) };
  assert.ok(Math.abs(computeDCF(a).impliedSharePrice - c.price) < 0.01);
  assert.match(impliedGrowthLine(g), /^The closing price assumes about -?\d+\.\d% yearly growth for 10 years\.$/);
  assert.equal(impliedGrowth10(company({ is_financial: true })), null);

  const r = runDcf(c, historyDefaults(c));
  const m = meaningSentences(r);
  assert.ok(m.length >= 2 && m.length <= 3);
  assert.match(m[0], /(inside|below|above) the range/);
  for (const t of [...m, impliedGrowthLine(g), impliedGrowthTip(g)]) assert.equal(hasForbiddenWords(t), false, t);

  const grid = sensitivityGrid(r);
  assert.equal(grid.rows.length, 5);
  assert.ok(Math.abs(grid.cells[2][2] - r.base) < 0.01, "middle cell is the base case");
  assert.equal(sensitivityGrid(runComparison(c, "pe")), null);
});
