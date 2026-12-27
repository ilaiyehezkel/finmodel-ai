// Excel exports for valuation results and the summary. Same look as the
// other exports (lib/excelExport.js): teal cells are inputs (SEC data, peer
// statistics, or assumptions), everything else is a live formula.

import XLSXStyle from "xlsx-js-style";
import { makeSheetHelpers, titleBlock, buildDCFWorkbook, FMT } from "../excelExport.js";
import { computeSensitivity, validateAssumptions, spreadTooThin } from "../dcf.js";
import { REVERSE_YEARS } from "./compute.js";
import { DISCLAIMER } from "./wording.js";

const { PCT, USD, USD2, NUM0, MULT } = FMT;
const NOTE = "Teal cells are inputs: figures from the company's reports, figures from similar companies, or guesses you can change. Every other cell is a formula that updates when you change them.";

function footer(h, R, result) {
  R++;
  h.setLabel(R++, 0, DISCLAIMER);
  for (const s of result?.sources || []) h.setLabel(R++, 0, `${s.label}: ${s.detail}`);
  return R;
}

function setText(h, r, c, text, bold) {
  h.setLabel(r, c, text, bold);
}

// Current price, low/base/high price formulas, and change to each end.
// cells: { low, base, high } are cell addresses (on this sheet or another).
function rangeBlock(h, R, priceValue, cells) {
  const { rel, setInput, setFormula, setLabel, setCell } = h;
  setLabel(R, 0, "Closing share price (previous trading day)"); setInput(R, 1, priceValue, USD2);
  const rowPrice = R++;
  R++;
  h.setHeader(R, 1, "Low"); h.setHeader(R, 2, "Base"); h.setHeader(R, 3, "High");
  R++;
  const rowImplied = R;
  setLabel(R, 0, "Estimated share price", true);
  setFormula(R, 1, cells.low, USD2, true); setFormula(R, 2, cells.base, USD2, true); setFormula(R, 3, cells.high, USD2, true);
  R++;
  setLabel(R, 0, "Change from current price");
  for (let c = 1; c <= 3; c++) setFormula(R, c, `${rel(c, rowImplied)}/${rel(1, rowPrice)}-1`, PCT);
  R++;
  setLabel(R, 0, "Current price is");
  setCell(R, 1, {
    f: `IF(${rel(1, rowPrice)}<${rel(1, rowImplied)},"below the range",IF(${rel(1, rowPrice)}>${rel(3, rowImplied)},"above the range","within the range"))`,
    t: "s", s: { font: { bold: true, sz: 10 }, alignment: { horizontal: "right" } },
  });
  const rowPosition = R++;
  // The full corner-to-corner span of the sensitivity grid, when there is one.
  if (cells.fullLow) {
    setLabel(R, 0, "Full range of scenarios (lowest and highest in the grid)");
    setFormula(R, 1, cells.fullLow, USD2); setFormula(R, 3, cells.fullHigh, USD2);
    R++;
  }
  return { R, rowPrice, rowImplied, rowPosition };
}

function book(sheets) {
  const wb = XLSXStyle.utils.book_new();
  for (const [ws, name] of sheets) XLSXStyle.utils.book_append_sheet(wb, ws, name);
  return wb;
}

// ── Comparison methods: P/E, EV/EBITDA, EV/Sales, P/B ──

export function buildComparisonWorkbook(result) {
  const h = makeSheetHelpers();
  const { rel, setInput, setFormula, setLabel } = h;
  const e = result.extra;
  const b = result.benchmark;
  let R = titleBlock(h, `${result.methodName}: ${result.companyName} (${result.ticker})`, NOTE);

  setLabel(R++, 0, "Inputs", true);
  const rowQty = R; setLabel(R, 0, e.quantityLabel); setInput(R, 1, e.quantity, USD); R++;
  let rowDebt = null;
  let rowCash = null;
  if (e.basis === "ev") {
    rowDebt = R; setLabel(R, 0, "Total debt"); setInput(R, 1, e.debt, USD); R++;
    rowCash = R; setLabel(R, 0, "Cash and investments"); setInput(R, 1, e.cash, USD); R++;
  }
  const rowShares = R; setLabel(R, 0, "Number of shares"); setInput(R, 1, e.shares, NUM0); R++;
  R++;
  h.setHeader(R, 1, "25th pct"); h.setHeader(R, 2, "Median"); h.setHeader(R, 3, "75th pct"); R++;
  const rowMult = R; setLabel(R, 0, `Peer multiple (${b.n} companies, ${b.group_name})`);
  setInput(R, 1, b.p25, MULT); setInput(R, 2, b.median, MULT); setInput(R, 3, b.p75, MULT); R++;
  const rowValue = R; setLabel(R, 0, e.basis === "ev" ? "Implied enterprise value" : "Implied equity value");
  for (let c = 1; c <= 3; c++) setFormula(R, c, `${rel(c, rowMult)}*${h.abs(1, rowQty)}`, USD);
  R++;
  let rowEquity = rowValue;
  if (e.basis === "ev") {
    rowEquity = R; setLabel(R, 0, "Implied equity value (− debt + cash and investments)");
    for (let c = 1; c <= 3; c++) setFormula(R, c, `${rel(c, rowValue)}-${h.abs(1, rowDebt)}+${h.abs(1, rowCash)}`, USD);
    R++;
  }
  const rowPerShare = R; setLabel(R, 0, "Per share (floored at zero)");
  for (let c = 1; c <= 3; c++) setFormula(R, c, `MAX(${rel(c, rowEquity)},0)/${h.abs(1, rowShares)}`, USD2);
  R++;
  R++;
  const range = rangeBlock(h, R, result.price, { low: rel(1, rowPerShare), base: rel(2, rowPerShare), high: rel(3, rowPerShare) });
  R = range.R;

  let rowAltPerShare = null;
  if (result.alternative) {
    R++;
    setLabel(R++, 0, result.alternative.label, true);
    const rowAltQty = R; setLabel(R, 0, "Operating income after tax"); setInput(R, 1, result.alternative.quantity, USD); R++;
    rowAltPerShare = R; setLabel(R, 0, "Per share");
    for (let c = 1; c <= 3; c++) setFormula(R, c, `MAX(${rel(c, rowMult)}*${h.abs(1, rowAltQty)},0)/${h.abs(1, rowShares)}`, USD2);
    R++;
  }
  for (const w of result.warnings || []) setText(h, R++, 0, `Note: ${w.text}`);
  footer(h, R, result);
  return { wb: book([[h.finalize(), "Valuation"]]), refs: { rowPerShare, rowPrice: range.rowPrice, rowImplied: range.rowImplied, rowPosition: range.rowPosition, rowAltPerShare } };
}

// ── DCF and reverse DCF: the full DCF model plus a range sheet ──

export function buildDcfValuationWorkbook(result) {
  const a = validateAssumptions(result.extra.assumptions);
  const reverse = result.method === "reverse-dcf";
  const model = reverse ? { ...a, revenueGrowth: Array(REVERSE_YEARS).fill(result.extra.impliedGrowth) } : a;
  const sens = computeSensitivity(model);
  const { wb, refs } = buildDCFWorkbook(model, sens);
  const dcfPrice = `'DCF Model'!B${refs.rows.impliedSharePrice + 1}`;

  const h = makeSheetHelpers();
  const { setLabel, setInput, setFormula, rel } = h;
  let R = titleBlock(h, `${result.methodName}: ${result.companyName} (${result.ticker})`, NOTE);
  let out;
  if (reverse) {
    setLabel(R, 0, "Closing share price (previous trading day)"); setInput(R, 1, result.price, USD2); const rowPrice = R++;
    setLabel(R, 0, `Revenue growth the price assumes (each year, ${REVERSE_YEARS} years)`); setInput(R, 1, result.extra.impliedGrowth, PCT); R++;
    setLabel(R, 0, "DCF share price at that growth (from DCF Model sheet)"); setFormula(R, 1, dcfPrice, USD2, true); const rowCheck = R++;
    setLabel(R, 0, "Difference from current price"); setFormula(R, 1, `${rel(1, rowCheck)}-${rel(1, rowPrice)}`, USD2); R++;
    R++;
    const rate = (label, v) => {
      setLabel(R, 0, label);
      if (Number.isFinite(v)) setInput(R, 1, v, PCT); else setLabel(R, 1, "not available");
      R++;
    };
    rate("Actual revenue growth, last 5 years (per year)", result.extra.cagr5);
    rate("Actual revenue growth, last 10 years (per year)", result.extra.cagr10);
    rate("Peer group median revenue growth (last year)", result.extra.industryMedianGrowth);
    R++;
    setLabel(R++, 0, "To test another growth rate, change the growth cells on the DCF Model sheet.");
    out = { rowCheck };
  } else {
    setLabel(R++, 0, "Low and high leave out the top and bottom quarter of the 25 values in the grid (discount rate ±2 points, long-term growth ±1 point). The lowest and highest values are the full range of scenarios.");
    R++;
    setLabel(R, 0, "Low (sensitivity grid)"); setInput(R, 1, result.low, USD2); const rowLow = R++;
    setLabel(R, 0, "High (sensitivity grid)"); setInput(R, 1, result.high, USD2); const rowHigh = R++;
    R++;
    let full = {};
    if (Number.isFinite(result.fullLow)) {
      setLabel(R, 0, "Lowest in the grid"); setInput(R, 1, result.fullLow, USD2); const rowFl = R++;
      setLabel(R, 0, "Highest in the grid"); setInput(R, 1, result.fullHigh, USD2); const rowFh = R++;
      full = { fullLow: rel(1, rowFl), fullHigh: rel(1, rowFh) };
      R++;
    }
    const range = rangeBlock(h, R, result.price, { low: rel(1, rowLow), base: `MAX(${dcfPrice},0)`, high: rel(1, rowHigh), ...full });
    R = range.R;
    out = { rowImplied: range.rowImplied };
  }
  footer(h, R, result);
  XLSXStyle.utils.book_append_sheet(wb, h.finalize(), "Valuation");
  return { wb, refs: { ...refs, ...out } };
}

// ── Model forward P/E ──

export function buildForwardPeWorkbook(result) {
  const h = makeSheetHelpers();
  const { rel, abs, setInput, setFormula, setLabel } = h;
  const a = result.extra.assumptions;
  const b = result.benchmark;
  let R = titleBlock(h, `Model Forward P/E: ${result.companyName} (${result.ticker})`, NOTE);
  setLabel(R++, 0, "Next year's profit per share is FinModel's own projection, not an analyst forecast.");
  R++;
  const rowRev = R; setLabel(R, 0, "Starting revenue (last 12 months)"); setInput(R, 1, a.baseRevenue, USD); R++;
  const rowG = R; setLabel(R, 0, "Revenue growth, year 1"); setInput(R, 1, a.revenueGrowth[0], PCT); R++;
  const rowM = R; setLabel(R, 0, "EBITDA margin"); setInput(R, 1, a.ebitdaMargin, PCT); R++;
  const rowDa = R; setLabel(R, 0, "D&A (% of revenue)"); setInput(R, 1, a.daPct, PCT); R++;
  const rowInt = R; setLabel(R, 0, "Interest expense (last 12 months)"); setInput(R, 1, result.extra.interest ?? 0, USD); R++;
  const rowTax = R; setLabel(R, 0, "Tax rate"); setInput(R, 1, a.taxRate, PCT); R++;
  const rowSh = R; setLabel(R, 0, "Number of shares"); setInput(R, 1, result.extra.shares, NUM0); R++;
  R++;
  const rowRev1 = R; setLabel(R, 0, "Year-1 revenue"); setFormula(R, 1, `${rel(1, rowRev)}*(1+${rel(1, rowG)})`, USD); R++;
  const rowEbit = R; setLabel(R, 0, "Year-1 EBIT"); setFormula(R, 1, `${rel(1, rowRev1)}*(${rel(1, rowM)}-${rel(1, rowDa)})`, USD); R++;
  const rowPre = R; setLabel(R, 0, "Profit before tax"); setFormula(R, 1, `${rel(1, rowEbit)}-${rel(1, rowInt)}`, USD); R++;
  const rowNi = R; setLabel(R, 0, "Net income (projected)", true); setFormula(R, 1, `IF(${rel(1, rowPre)}>0,${rel(1, rowPre)}*(1-${rel(1, rowTax)}),${rel(1, rowPre)})`, USD, true); R++;
  const rowEps = R; setLabel(R, 0, "Next year's EPS (projected)", true); setFormula(R, 1, `${rel(1, rowNi)}/${rel(1, rowSh)}`, USD2, true); R++;
  R++;
  h.setHeader(R, 1, "25th pct"); h.setHeader(R, 2, "Median"); h.setHeader(R, 3, "75th pct"); R++;
  const rowMult = R; setLabel(R, 0, `Peer P/E (${b.n} companies, ${b.group_name})`);
  setInput(R, 1, b.p25, MULT); setInput(R, 2, b.median, MULT); setInput(R, 3, b.p75, MULT); R++;
  const rowPer = R; setLabel(R, 0, "Per share");
  for (let c = 1; c <= 3; c++) setFormula(R, c, `MAX(${rel(c, rowMult)}*${abs(1, rowEps)},0)`, USD2);
  R++;
  R++;
  const range = rangeBlock(h, R, result.price, { low: rel(1, rowPer), base: rel(2, rowPer), high: rel(3, rowPer) });
  R = range.R;
  setLabel(R, 0, "Model forward P/E at current price"); setFormula(R, 1, `${rel(1, range.rowPrice)}/${rel(1, rowEps)}`, MULT); const rowFpe = R++;
  for (const w of result.warnings || []) setLabel(R++, 0, `Note: ${w.text}`);
  footer(h, R, result);
  return { wb: book([[h.finalize(), "Forward P-E"]]), refs: { rowEps, rowPer, rowFpe, rowImplied: range.rowImplied } };
}

// ── Dividend discount model ──
// Every year's dividend, discount factor and present value is a formula, and
// so is each sensitivity cell (cost of equity × long-term growth).

export function buildDdmWorkbook(result) {
  const h = makeSheetHelpers();
  const { rel, abs, setInput, setFormula, setLabel, setErrorCell } = h;
  const a = result.extra.ddm;
  const f = result.extra.facts;
  // The total payout model has the same structure, on dividends + net buybacks.
  const tp = result.method === "total-payout";
  const L = tp
    ? { title: "Total payout model", d0: f.weighted ? "Cash returned per share (last 3 years weighted 1/6, 2/6, 3/6 toward the latest: dividends + buybacks − shares issued)" : "Cash returned per share (3-year average: dividends + buybacks − shares issued)", g: "Payout growth, years 1–5", row: "Cash returned per share", tv: "Value of payouts after year 5 (at year 5)", sheet: "Total payout" }
    : { title: "Dividend discount model", d0: "Dividends per share, last 12 months", g: "Dividend growth, years 1–5", row: "Dividend per share", tv: "Value of dividends after year 5 (at year 5)", sheet: "DDM" };
  let R = titleBlock(h, `${L.title}: ${result.companyName} (${result.ticker})`, NOTE);
  setLabel(R++, 0, "Inputs", true);
  const rowD0 = R; setLabel(R, 0, L.d0); setInput(R, 1, a.dividend, USD2); R++;
  if (tp && f.weightingNote) setLabel(R++, 0, f.weightingNote);
  const rowG = R; setLabel(R, 0, L.g); setInput(R, 1, a.growth, PCT); R++;
  const rowG2 = R; setLabel(R, 0, "Long-term growth (after year 5)"); setInput(R, 1, a.longTermGrowth, PCT); R++;
  const rowR = R; setLabel(R, 0, "Cost of equity"); setInput(R, 1, a.costOfEquity, PCT); R++;
  R++;
  for (let y = 1; y <= 5; y++) h.setHeader(R, y, `Year ${y}`);
  R++;
  const rowDiv = R; setLabel(R, 0, L.row, true);
  for (let y = 1; y <= 5; y++) setFormula(R, y, y === 1 ? `${abs(1, rowD0)}*(1+${abs(1, rowG)})` : `${rel(y - 1, R)}*(1+${abs(1, rowG)})`, USD2, true);
  R++;
  const rowDf = R; setLabel(R, 0, "Discount factor");
  for (let y = 1; y <= 5; y++) setFormula(R, y, `1/(1+${abs(1, rowR)})^${y}`, FMT.DF);
  R++;
  const rowPv = R; setLabel(R, 0, "Present value");
  for (let y = 1; y <= 5; y++) setFormula(R, y, `${rel(y, rowDiv)}*${rel(y, rowDf)}`, USD2);
  R++;
  R++;
  const rowSum = R; setLabel(R, 0, "Present value, years 1–5"); setFormula(R, 1, `SUM(${rel(1, rowPv)}:${rel(5, rowPv)})`, USD2); R++;
  const rowTv = R; setLabel(R, 0, L.tv);
  setFormula(R, 1, `IF(${abs(1, rowR)}>${abs(1, rowG2)},${rel(5, rowDiv)}*(1+${abs(1, rowG2)})/(${abs(1, rowR)}-${abs(1, rowG2)}),NA())`, USD2); R++;
  const rowPvTv = R; setLabel(R, 0, "Present value of that"); setFormula(R, 1, `${rel(1, rowTv)}*${rel(5, rowDf)}`, USD2); R++;
  const rowValue = R; setLabel(R, 0, "Estimated value per share", true); setFormula(R, 1, `${rel(1, rowSum)}+${rel(1, rowPvTv)}`, USD2, true, true); R++;
  R++;

  // Sensitivity: each cell recomputes the two-stage value with live formulas.
  setLabel(R++, 0, "Sensitivity: value per share (cost of equity ↓ / long-term growth →)", true);
  const sens = result.extra.sens || null;
  const rs = sens?.costOfEquitySteps ?? [-2, -1, 0, 1, 2].map((k) => a.costOfEquity + k * 0.01);
  const gs = sens?.growthSteps ?? [-2, -1, 0, 1, 2].map((k) => a.longTermGrowth + k * 0.005);
  const rowGs = R;
  gs.forEach((g, j) => setInput(R, j + 1, g, PCT));
  R++;
  const firstSens = R;
  rs.forEach((r, i) => {
    setInput(R, 0, r, PCT);
    gs.forEach((_, j) => {
      const rc = `$A${R + 1}`;
      const gc = `${h.col(j + 1)}$${rowGs + 1}`;
      // Years 1–5 at this cost of equity, plus the terminal value.
      const yearsPv = [1, 2, 3, 4, 5].map((y) => `${abs(1, rowD0)}*(1+${abs(1, rowG)})^${y}/(1+${rc})^${y}`).join("+");
      if (spreadTooThin(r, gs[j])) setErrorCell(R, j + 1, "n/a");
      else setFormula(R, j + 1, `${yearsPv}+${abs(1, rowD0)}*(1+${abs(1, rowG)})^5*(1+${gc})/(${rc}-${gc})/(1+${rc})^5`, USD2);
    });
    R++;
  });
  R++;
  // Low and high: the 25th and 75th percentiles of all 25 cells.
  const grid = `${rel(1, firstSens)}:${rel(5, firstSens + 4)}`;
  setLabel(R++, 0, "Low and high leave out the top and bottom quarter of the grid. The lowest and highest cells are the full range of scenarios.");
  const range = rangeBlock(h, R, result.price, {
    low: `MAX(PERCENTILE.INC(${grid},0.25),0)`,
    base: rel(1, rowValue),
    high: `MAX(PERCENTILE.INC(${grid},0.75),0)`,
    fullLow: `MAX(MIN(${grid}),0)`,
    fullHigh: `MAX(MAX(${grid}),0)`,
  });
  R = range.R;
  R++;
  const fact = (label, v) => { setLabel(R, 0, label); if (Number.isFinite(v)) setInput(R, 1, v, PCT); else setLabel(R, 1, "not available"); R++; };
  if (tp) {
    fact("Cash returned ÷ price (yield)", f.payoutYield);
    fact("Dividends as a share of cash returned, last 3 years", f.dividendShare);
    fact("Cash returned ÷ profit, last 3 years", f.payoutRatio);
  } else {
    fact("Dividend yield", f.dividendYield);
    fact("Payout ratio", f.payoutRatio);
    fact("Dividend growth per year, last 5 years", f.growth5y);
    fact("Dividend growth per year, last 10 years", f.growth10y);
  }
  footer(h, R, result);
  return { wb: book([[h.finalize(), L.sheet]]), refs: { rowValue, rowImplied: range.rowImplied, firstSens } };
}

// ── Justified price-to-book (residual income) ──
//   long-run ROE L = MAX(industry median ROE, cost of equity)
//   ROE_t = ROE₀ + (L − r) fade: ROE₀ + (L − ROE₀) × t ÷ 10; residual income_t = (ROE_t − r) × book at the start of year t
//   after year 10: (L − r) × book at the end of year 10 ÷ (r − g), discounted 10 years
//   value = book value + Σ PV + PV after year 10. Every year is a live formula.

export function buildJustifiedPbWorkbook(result) {
  const h = makeSheetHelpers();
  const { rel, abs, setInput, setFormula, setLabel, setErrorCell } = h;
  const j = result.extra.jpb;
  const N = j.fadeYears;
  let R = titleBlock(h, `Justified price-to-book (residual income): ${result.companyName} (${result.ticker})`, NOTE);
  setLabel(R++, 0, "Inputs", true);
  const rowRoe = R; setLabel(R, 0, `Return on equity, ${result.extra.roeYears}-year average`); setInput(R, 1, j.roe, PCT); R++;
  const rowR = R; setLabel(R, 0, "Cost of equity"); setInput(R, 1, j.costOfEquity, PCT); R++;
  const rowG = R; setLabel(R, 0, "Growth per year (g)"); setInput(R, 1, j.growth, PCT); R++;
  const rowB = R; setLabel(R, 0, "Book value per share"); setInput(R, 1, j.bvps, USD2); R++;
  const rowMed = R;
  setLabel(R, 0, j.industry ? `Industry median 5-year ROE (${j.industry.group}, ${j.industry.n} companies)` : "Industry median 5-year ROE (not available: cost of equity used)");
  setInput(R, 1, j.industry ? j.industry.median : j.costOfEquity, PCT); R++;
  const rowL = R; setLabel(R, 0, "Long-run ROE: the median, but at least the cost of equity", true); setFormula(R, 1, `MAX(${abs(1, rowMed)},${abs(1, rowR)})`, PCT, true); R++;
  setLabel(R++, 0, `ROE fades in a straight line to the long-run ROE by year ${N}; that excess return then continues, growing at g.`);
  R++;
  for (let y = 1; y <= N; y++) h.setHeader(R, y, `Year ${y}`);
  R++;
  const rowRoeT = R; setLabel(R, 0, "Return on equity");
  for (let y = 1; y <= N; y++) setFormula(R, y, `${abs(1, rowRoe)}+(${abs(1, rowL)}-${abs(1, rowRoe)})*${y}/${N}`, PCT);
  R++;
  const rowBook = R; setLabel(R, 0, "Book value per share, start of year");
  for (let y = 1; y <= N; y++) setFormula(R, y, y === 1 ? abs(1, rowB) : `${rel(y - 1, rowBook)}*(1+${abs(1, rowG)})`, USD2);
  R++;
  const rowRi = R; setLabel(R, 0, "Return above the cost of equity");
  for (let y = 1; y <= N; y++) setFormula(R, y, `(${rel(y, rowRoeT)}-${abs(1, rowR)})*${rel(y, rowBook)}`, USD2);
  R++;
  const rowPv = R; setLabel(R, 0, "Present value", true);
  for (let y = 1; y <= N; y++) setFormula(R, y, `${rel(y, rowRi)}/(1+${abs(1, rowR)})^${y}`, USD2, true);
  R++;
  R++;
  const rowSum = R; setLabel(R, 0, `Present value, years 1–${N}`); setFormula(R, 1, `SUM(${rel(1, rowPv)}:${rel(N, rowPv)})`, USD2); R++;
  const rowTv = R; setLabel(R, 0, `Value after year ${N} (at year ${N})`);
  setFormula(R, 1, `IF(${abs(1, rowL)}>${abs(1, rowR)},(${abs(1, rowL)}-${abs(1, rowR)})*${rel(N, rowBook)}*(1+${abs(1, rowG)})/(${abs(1, rowR)}-${abs(1, rowG)}),0)`, USD2); R++;
  const rowPvTv = R; setLabel(R, 0, `Present value of the value after year ${N}`); setFormula(R, 1, `${rel(1, rowTv)}/(1+${abs(1, rowR)})^${N}`, USD2); R++;
  // Preferred holders are paid before common shareholders.
  const rowPref = j.preferred > 0 ? R : null;
  if (rowPref !== null) { setLabel(R, 0, "Preferred stock per share"); setInput(R, 1, j.preferred, USD2); R++; }
  const less = rowPref !== null ? `-${rel(1, rowPref)}` : "";
  const rowValue = R; setLabel(R, 0, `Estimated value per share (book value + present values${less ? " − preferred stock" : ""})`, true); setFormula(R, 1, `MAX(${abs(1, rowB)}+${rel(1, rowSum)}+${rel(1, rowPvTv)}${less},0)`, USD2, true, true); R++;
  const rowFair = R; setLabel(R, 0, "Fair price-to-book (value ÷ book value)", true); setFormula(R, 1, `${rel(1, rowValue)}/${abs(1, rowB)}`, MULT, true); R++;
  R++;
  setLabel(R++, 0, "Sensitivity: value per share (cost of equity ↓ / long-run ROE →), snapshot", true);
  const { rs, roes, grid } = j.sens;
  roes.forEach((L, c) => setInput(R, c + 1, L, PCT));
  R++;
  const firstSens = R;
  rs.forEach((r, i) => {
    setInput(R, 0, r, PCT);
    roes.forEach((L, c) => {
      const v = grid[i][c];
      if (v === null || !Number.isFinite(v)) setErrorCell(R, c + 1, "n/a");
      else h.setPlainNum(R, c + 1, Math.max(0, v), USD2);
    });
    R++;
  });
  R++;
  const cellsRef = `${rel(1, firstSens)}:${rel(3, firstSens + 2)}`;
  setLabel(R++, 0, "Low and high leave out the top and bottom quarter of the nine values. The lowest and highest are the full range of scenarios.");
  const range = rangeBlock(h, R, result.price, {
    low: `PERCENTILE.INC(${cellsRef},0.25)`,
    base: rel(1, rowValue),
    high: `PERCENTILE.INC(${cellsRef},0.75)`,
    fullLow: `MIN(${cellsRef})`,
    fullHigh: `MAX(${cellsRef})`,
  });
  R = range.R;
  footer(h, R + 1, result);
  return { wb: book([[h.finalize(), "Justified P-B"]]), refs: { rowValue, rowFair, rowRoeT, rowPv, rowPvTv, firstSens, rowImplied: range.rowImplied } };
}

export function buildValuationWorkbook(result) {
  if (result.method === "ddm" || result.method === "total-payout") return buildDdmWorkbook(result);
  if (result.method === "justified-pb") return buildJustifiedPbWorkbook(result);
  if (result.method === "dcf" || result.method === "reverse-dcf") return buildDcfValuationWorkbook(result);
  if (result.method === "forward-pe") return buildForwardPeWorkbook(result);
  return buildComparisonWorkbook(result);
}

// ── Summary of every method run on a company ──

export function buildSummaryWorkbook({ ticker, companyName, price, results }) {
  const h = makeSheetHelpers();
  const { rel, setInput, setFormula, setLabel, setCell } = h;
  let R = titleBlock(h, `Valuation summary: ${companyName} (${ticker})`, NOTE);
  setLabel(R, 0, "Closing share price (previous trading day)"); setInput(R, 1, price, USD2); const rowPrice = R++;
  R++;
  const ranged = results.filter((r) => Number.isFinite(r.low) && Number.isFinite(r.high));
  ["Low", "Base", "High", "Change to low", "Change to high", "Current price is"].forEach((t, i) => h.setHeader(R, i + 1, t));
  R++;
  const first = R;
  for (const r of ranged) {
    setLabel(R, 0, r.methodName);
    setInput(R, 1, r.low, USD2); setInput(R, 2, r.base, USD2); setInput(R, 3, r.high, USD2);
    setFormula(R, 4, `${rel(1, R)}/${h.abs(1, rowPrice)}-1`, PCT);
    setFormula(R, 5, `${rel(3, R)}/${h.abs(1, rowPrice)}-1`, PCT);
    setCell(R, 6, { f: `IF(${h.abs(1, rowPrice)}<${rel(1, R)},"below",IF(${h.abs(1, rowPrice)}>${rel(3, R)},"above","within"))`, t: "s", s: { font: { sz: 10 }, alignment: { horizontal: "right" } } });
    R++;
  }
  const last = R - 1;
  R++;
  let rowOverlapLo = null;
  if (ranged.length) {
    rowOverlapLo = R; setLabel(R, 0, "Highest low across methods"); setFormula(R, 1, `MAX(${rel(1, first)}:${rel(1, last)})`, USD2); R++;
    const rowHi = R; setLabel(R, 0, "Lowest high across methods"); setFormula(R, 1, `MIN(${rel(3, first)}:${rel(3, last)})`, USD2); R++;
    setLabel(R, 0, "Do all ranges overlap?");
    setCell(R, 1, { f: `IF(${rel(1, rowOverlapLo)}<=${rel(1, rowHi)},"yes","no")`, t: "s", s: { font: { bold: true, sz: 10 }, alignment: { horizontal: "right" } } });
    R++;
    setLabel(R, 0, "Ranges containing the current price"); setFormula(R, 1, `COUNTIF(${rel(6, first)}:${rel(6, last)},"within")`, NUM0); R++;
  }
  for (const r of results.filter((x) => !ranged.includes(x))) setLabel(R++, 0, `${r.methodName}: ${r.summary}`);
  footer(h, R, results[0]);
  return { wb: book([[h.finalize(), "Summary"]]), refs: { rowPrice, first, last, rowOverlapLo } };
}
