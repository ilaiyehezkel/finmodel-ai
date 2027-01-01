"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { formatMessage } from "../../lib/format";
import useDialogFocus from "../components/useDialogFocus";
import { MAX_MESSAGE_CHARS } from "../../lib/chatLimits";
import * as XLSXStyle from "xlsx-js-style";
import { computeDCF, computeSensitivity as computeDCFSensitivity, validateAssumptions as validateDCFAssumptions } from "../../lib/dcf";
import { computeLBO, computeSensitivity as computeLBOSensitivity, validateAssumptions as validateLBOAssumptions } from "../../lib/lbo";
import { computeUnitEconomics, computeSensitivity as computeUESensitivity, validateAssumptions as validateUEAssumptions } from "../../lib/unitEconomics";
import { computeCapTable, computePayoutTable, validateAssumptions as validateCapTableAssumptions } from "../../lib/capTable";
import { buildDCFWorkbook, buildLBOWorkbook, buildUnitEconomicsWorkbook, buildCapTableWorkbook } from "../../lib/excelExport";
import { getSupabaseBrowserClient } from "../../lib/supabase/client";
import { signInWithGoogle } from "../../lib/supabase/auth";
import SiteFooter from "../SiteFooter";
import SiteHeader from "../components/SiteHeader";
import { useAgreement } from "../components/Agreement";
import { revealState, rowVisibility, changeNote, renderStep as renderLessonStep, isTemplateLesson } from "../../lib/lessons";
import { annotateGlossary } from "../../lib/glossary";
import { clearCache, DRAFT_KEY } from "../../lib/clientCache";
import { resolveFields, sameFields } from "../../lib/fields";

// ── Templates ───────────────────────────────────────────────────

const TEMPLATES = [
  {
    label: "DCF",
    prompt: `Build a DCF model (what a company's future cash is worth today) with these numbers:
- Company type: software sold by subscription (SaaS)
- Year 1 sales: $5M, growing 60% / 45% / 30% / 20% / 15% over 5 years
- Gross margin: 75% | Profit margin before interest, tax and wear (EBITDA margin), once it settles: 20%
- Spending on equipment (capex): 3% of sales | Extra cash tied up day to day: 2% of the increase in sales
- Discount rate (WACC, what the company's money costs each year): 12% | Growth after year 5: 3%
- Net debt: $0

Show the 5 years of cash, the value after year 5 (terminal value), the value of the whole business and of its shares, and a table showing how the value changes with the discount rate (10–14%) and the growth after year 5 (2–4%).`,
  },
  {
    label: "Cap Table",
    prompt: `Model a startup's cap table (who owns how much) through its first big funding round (Series A):
- 2 founders, 2,000,000 shares each at the start
- Shares set aside for employees (option pool): 10% of all shares, before the Series A
- Seed round: $2M raised, with the company valued at $8M before the money comes in (pre-money)
- Series A: $10M raised at a $40M pre-money value, plus enough new employee shares to make the pool 10% after the round

Show the number of shares, the % each person owns, and how much each owner's slice shrinks (dilution) at each round.`,
  },
  {
    label: "LBO",
    prompt: `Build a leveraged buyout (LBO) model, where a firm buys a company mostly with borrowed money:
- The company's EBITDA (profit before interest, tax and wear): $20M | Price paid: 8 times EBITDA
- Debt: 60% of the price, a bank loan at the benchmark rate (SOFR) plus 4%, with 1% of it repaid each year
- Sales growth: 5% a year | EBITDA margin: up 1 point a year
- Fees paid to the buying firm: $1M a year | Tax rate: 25%
- Sale after 5 years at 7, 8 and 9 times EBITDA

Show where the money comes from and what it pays for (sources and uses), the debt each year, profit and cash flow, and how many times over the buyer gets its money back (MOIC) and its yearly return (IRR) at each sale price.`,
  },
  {
    label: "Unit Economics",
    prompt: `Work out the unit economics (whether each customer is worth what it costs to win) for a company selling software to businesses by subscription:
- Each customer pays $500 a month | Gross margin: 80%
- 2% of customers cancel each month (churn) | It takes 45 days to close a sale
- Total cost to win one customer, all costs included (CAC): $3,000
- Marketing: $20K a month, bringing in 50 interested leads

Work out what a customer is worth over its lifetime (LTV), LTV divided by CAC, how many months it takes to earn back the CAC, the profit per customer after direct costs, and the Rule of 40. Show how the results change with churn of 1%, 2%, 3% and 4%.`,
  },
  {
    label: "3-Statement",
    prompt: `Build a 3-statement model (profit, what it owns and owes, and cash) for a shop chain:
- Year 1 sales: $10M, growing 15% a year for 3 years
- Cost of the goods sold: 60% of sales | Running costs: $2.5M fixed plus 5% of sales | Wear on equipment (D&A): $300K a year
- Spending on equipment (capex): $500K a year | Customers pay in 30 days | Stock lasts 45 days | It pays suppliers in 30 days
- Starting cash: $1M | Existing debt: $2M at 6% | Tax rate: 25%

Make a linked income statement, balance sheet and cash flow statement for 3 years, and check that they agree with each other.`,
  },
  {
    label: "Startup Valuation",
    prompt: `Value a startup that sells HR software to businesses and has no sales yet:
- Stage: first funding round (seed) | Team: 3 founders from big tech and consulting firms, plus 2 engineers
- Product: a first working version is live, and 5 early customers have signed letters saying they plan to use it | Total market size: $8B
- Similar startups are valued at 10 to 15 times their yearly subscription sales | Raising: $2M

Use (1) the Scorecard method, (2) the Berkus method, (3) the First Chicago method with 3 scenarios and (4) the venture capital method, aiming for 10 times the money back after 5 years. Then suggest a range of values.`,
  },
];

// Model kinds computed deterministically server-side (lib/*.js) rather than
// rendered from markdown tables.
const STRUCTURED_KINDS = ["dcf", "lbo", "unitEconomics", "capTable"];

// ── Suggestions ─────────────────────────────────────────────────

const BUILD_SUGGESTIONS = [
  "Build a DCF model for a subscription software company with $2M of yearly sales, growing 80% a year",
  "Model a cap table for a startup raising $3M when it's valued at $12M",
  "Is a customer worth it? $50 a month in sales, 85% stay each month, $200 to win them",
];

const LEARN_SUGGESTIONS = [
  "Teach me a DCF for a subscription software company with $2M of yearly sales, growing 80% a year",
  "Teach me a cap table for a startup raising $3M when it's valued at $12M",
  "Teach me unit economics: $50 a month in sales, 85% of customers stay each month, $200 to win one",
];

// The two modes. Conversations store them as "pro" (Build) and "simple"
// (Learn), so conversations saved before the rename keep working.
const MODES = {
  build: {
    label: "Build",
    tagline: "Get the full model instantly.",
    intro: "Describe a company or scenario and get the complete model right away, with every table filled in. Change any assumption in the Model panel and everything recalculates.",
  },
  learn: {
    label: "Learn",
    tagline: "Build it step by step and understand every number.",
    intro: "The model is built one step at a time, and each step explains which numbers are assumptions, which are calculated, and why they matter. Go at your own pace, ask questions whenever you like, or try calculating a number yourself.",
  },
};

// ── Table utilities ─────────────────────────────────────────────

function parseMarkdownTables(text) {
  const tables = [];
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim().startsWith("|")) { i++; continue; }
    const block = [];
    while (i < lines.length && lines[i].trim().startsWith("|")) {
      block.push(lines[i].trim());
      i++;
    }
    if (block.length < 3) continue;
    if (!/^\|[\s\-:|]+\|$/.test(block[1])) continue;
    const parseRow = (l) =>
      l.split("|").filter((_, idx, a) => idx > 0 && idx < a.length - 1).map((c) => c.trim());
    const headers = parseRow(block[0]);
    const rows = block.slice(2).map(parseRow);
    if (headers.length && rows.length) tables.push({ headers, rows });
  }
  return tables;
}

function stripTables(text) {
  return text.replace(/(\|.+\|\n?)+/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

// ── Row / cell classification for the spreadsheet view ──────────

const SECTION_KEYWORDS = [
  "revenue", "ebitda", "ebit", "gross profit", "operating income",
  "free cash flow", "net income",
];

const TOTAL_KEYWORDS = [
  "total", "subtotal", "sum", "enterprise value", "equity value",
  "terminal value", "purchase price", "irr", "moic", "sources", "uses",
  "valuation", "implied value",
];

function rowClass(row) {
  const text = row.join(" ").toLowerCase().replace(/\*/g, "");
  if (TOTAL_KEYWORDS.some((kw) => text.includes(kw))) return "row-total";
  if (SECTION_KEYWORDS.some((kw) => text.includes(kw))) return "row-section";
  return "";
}

function displayCell(raw) {
  const s = String(raw ?? "").trim().replace(/\*\*/g, "");
  if (!s || s === "-" || s === "—" || s.toLowerCase() === "n/a") return { text: s, numeric: false };

  // Already parenthesized, e.g. "(1,234)"
  if (/^\(.+\)$/.test(s) && /\d/.test(s)) return { text: s, numeric: true };

  const isNumericLike = /^-?\$?-?[\d,.]+%?[xX]?$/.test(s.replace(/\s/g, ""));
  if (!isNumericLike) return { text: s, numeric: false };

  const isNegative = /^-/.test(s) || /\$-/.test(s);
  if (isNegative) {
    const positive = s.replace("-", "");
    return { text: `(${positive})`, numeric: true };
  }
  return { text: s, numeric: true };
}

// ── Excel export colours & constants ───────────────────────────

const CLR = {
  teal:      "14B8A6",
  tealSoft:  "CFF5EF",
  tealDark:  "0B5E54",
  black:     "000000",
  white:     "FFFFFF",
  rowAlt:    "F2F2F5",
  dark:      "1A1A2A",
  mid:       "60606E",
  subBg:     "111113",
};

const SUMMARY_KEYWORDS = [
  "total", "subtotal", "sum", "net", "gross",
  "ebitda", "ebit", "ebita",
  "enterprise value", "equity value",
  "irr", "moic", "roi",
  "valuation", "implied value", "purchase price",
  "sources", "uses", "terminal value",
];

function detectModelType(text) {
  const t = text.toLowerCase();
  if (/\bdcf\b/.test(t) || t.includes("discounted cash flow")) return "DCF Model";
  if (/\blbo\b/.test(t) || t.includes("leveraged buyout"))     return "LBO Model";
  if (t.includes("cap table") || t.includes("capitalization table")) return "Cap Table";
  if (t.includes("unit economics") || (t.includes("ltv") && t.includes("cac"))) return "Unit Economics";
  if (t.includes("3-statement") || t.includes("three-statement") ||
    (t.includes("income statement") && t.includes("balance sheet")))  return "3-Statement Model";
  if (t.includes("startup valuation") || t.includes("berkus") ||
    t.includes("scorecard method") || t.includes("pre-revenue"))      return "Startup Valuation";
  return "Financial Model";
}

function isSummaryRow(row) {
  const text = row.join(" ").toLowerCase().replace(/\*/g, "");
  return SUMMARY_KEYWORDS.some((kw) => text.includes(kw));
}

function parseCell(raw) {
  const s = String(raw ?? "").trim().replace(/\*\*/g, "");
  if (!s || s === "-" || s === "—" || s.toLowerCase() === "n/a") return { v: s, t: "s" };

  // Percentage: "12.5%", "-5.0%"
  if (/^-?[\d,.]+\s*%$/.test(s)) {
    const n = parseFloat(s.replace(/[,%\s]/g, ""));
    if (!isNaN(n)) return { v: n / 100, t: "n", numFmt: "0.0%" };
  }

  // Currency with $
  if (s.includes("$")) {
    const neg = s.includes("(") || s.startsWith("-");
    const raw2 = parseFloat(s.replace(/[$,()\s]/g, "").replace(/,/g, ""));
    if (!isNaN(raw2)) return { v: neg && raw2 > 0 ? -raw2 : raw2, t: "n", numFmt: '"$"#,##0;("$"#,##0)' };
  }

  // Multiple: "2.5x"
  if (/^-?[\d,.]+[xX]$/.test(s)) {
    const n = parseFloat(s.slice(0, -1).replace(/,/g, ""));
    if (!isNaN(n)) return { v: n, t: "n", numFmt: '0.0"x"' };
  }

  // Negative in parens without $: "(1,234)"
  if (/^\([\d,.]+\)$/.test(s)) {
    const n = parseFloat(s.replace(/[(),]/g, "").replace(/,/g, ""));
    if (!isNaN(n)) return { v: -n, t: "n", numFmt: "#,##0" };
  }

  // Plain number: "1,234,567" or "123.45" or "-500"
  const numStr = s.replace(/,/g, "");
  if (/^-?\d+\.?\d*$/.test(numStr)) {
    const n = parseFloat(numStr);
    return { v: n, t: "n", numFmt: numStr.includes(".") ? "#,##0.00" : "#,##0" };
  }

  return { v: s, t: "s" };
}

function exportToExcel(text) {
  const tables = parseMarkdownTables(text);
  if (!tables.length) { alert("No tables found in this response."); return; }

  const modelType = detectModelType(text);
  const wb = XLSXStyle.utils.book_new();
  const ws = {};
  ws["!merges"] = [];

  const maxCols = Math.max(...tables.map((t) => t.headers.length));
  const colMax = new Array(maxCols).fill(8);
  let R = 0;

  function setCell(r, c, cell) {
    ws[XLSXStyle.utils.encode_cell({ r, c })] = cell;
    const len = String(cell.v ?? "").length;
    if (c < colMax.length) colMax[c] = Math.max(colMax[c], len);
  }

  // ── Title row ─────────────────────────────────────────────────
  for (let c = 0; c < maxCols; c++) {
    setCell(R, c, {
      v: c === 0 ? modelType : "",
      t: "s",
      s: {
        fill: { fgColor: { rgb: CLR.teal } },
        font: { bold: true, sz: 16, color: { rgb: CLR.black } },
        alignment: { horizontal: "left", vertical: "center" },
      },
    });
  }
  ws["!merges"].push({ s: { r: 0, c: 0 }, e: { r: 0, c: maxCols - 1 } });
  R++;

  // ── Subtitle row ──────────────────────────────────────────────
  const dateStr = new Date().toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric",
  });
  for (let c = 0; c < maxCols; c++) {
    setCell(R, c, {
      v: c === 0 ? `Generated by FinModel AI  ·  ${dateStr}` : "",
      t: "s",
      s: {
        fill: { fgColor: { rgb: CLR.subBg } },
        font: { italic: true, sz: 9, color: { rgb: CLR.mid } },
        alignment: { horizontal: "left", vertical: "center" },
      },
    });
  }
  ws["!merges"].push({ s: { r: 1, c: 0 }, e: { r: 1, c: maxCols - 1 } });
  R++;

  // ── Empty gap row ─────────────────────────────────────────────
  R++;

  // ── Tables ────────────────────────────────────────────────────
  tables.forEach((table, tIdx) => {
    const cols = table.headers.length;

    // Column header row
    for (let c = 0; c < cols; c++) {
      setCell(R, c, {
        v: table.headers[c],
        t: "s",
        s: {
          fill: { fgColor: { rgb: CLR.teal } },
          font: { bold: true, sz: 10, color: { rgb: CLR.black } },
          alignment: { horizontal: c === 0 ? "left" : "center", vertical: "center" },
          border: { bottom: { style: "medium", color: { rgb: "0E8C7F" } } },
        },
      });
    }
    R++;

    // Data rows
    table.rows.forEach((row, rIdx) => {
      const isSummary = isSummaryRow(row);
      const bg = isSummary ? CLR.tealSoft : rIdx % 2 === 0 ? CLR.white : CLR.rowAlt;

      for (let c = 0; c < cols; c++) {
        const cellVal = row[c] ?? "";
        const isFirst = c === 0;
        const parsed = parseCell(cellVal);

        const style = {
          fill: { fgColor: { rgb: bg } },
          font: {
            bold: isSummary || isFirst,
            sz: 10,
            color: { rgb: isSummary ? CLR.tealDark : CLR.dark },
          },
          alignment: {
            horizontal: isFirst ? "left" : parsed.t === "n" ? "right" : "center",
            vertical: "center",
          },
        };

        if (isSummary) {
          style.border = {
            top: { style: "thin", color: { rgb: "10A696" } },
            bottom: { style: "thin", color: { rgb: "10A696" } },
          };
        }

        const wsCell = { v: parsed.v, t: parsed.t, s: style };
        if (parsed.numFmt) wsCell.z = parsed.numFmt;
        setCell(R, c, wsCell);
      }
      R++;
    });

    // 2-row gap between tables
    if (tIdx < tables.length - 1) R += 2;
  });

  // ── Sheet metadata ─────────────────────────────────────────────
  ws["!ref"] = XLSXStyle.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: R - 1, c: maxCols - 1 },
  });

  ws["!cols"] = colMax.map((w) => ({ wch: Math.min(Math.max(w + 3, 12), 45) }));

  ws["!rows"] = [
    { hpt: 30 },  // title
    { hpt: 15 },  // subtitle
  ];

  // Freeze rows 0-2 (title, subtitle, gap) so column headers scroll with data
  ws["!freeze"] = { r: 3, c: 0 };

  const sheetName = modelType.slice(0, 31);
  XLSXStyle.utils.book_append_sheet(wb, ws, sheetName);
  XLSXStyle.writeFile(wb, `FinModel_${modelType.replace(/\s+/g, "_")}.xlsx`);
}

function exportToPDF(htmlContent) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
body{font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.7;color:#111;padding:40px 56px;max-width:860px;margin:0 auto}
h1{font-size:22px;margin:16px 0 6px}h2{font-size:18px;margin:14px 0 6px}h3{font-size:15px;color:#1F3A5F;margin:12px 0 6px}
p{margin:0 0 10px}
table{width:100%;border-collapse:collapse;margin:14px 0;font-size:12px;page-break-inside:avoid;font-family:"Courier New",monospace}
th{background:#f2f2f2;padding:8px 12px;border:1px solid #ccc;text-align:left;font-weight:600;font-size:11px;letter-spacing:.04em}
td{padding:7px 12px;border:1px solid #ddd}tr:nth-child(even) td{background:#fafafa}
code{background:#f4f4f4;padding:2px 5px;border-radius:3px;font-size:12px}
pre{background:#f4f4f4;padding:14px;border-radius:6px;margin:10px 0}pre code{background:none;padding:0}
strong{color:#000}ul{padding-left:18px;margin:8px 0}li{margin:3px 0}
.ph{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #1F3A5F;padding-bottom:12px;margin-bottom:24px}
.ph-title{color:#1F3A5F;font-size:18px;font-weight:600;margin:0}.ph-sub{color:#666;font-size:11px}
</style></head><body>
<div class="ph"><span class="ph-title">FinModel AI</span><span class="ph-sub">Financial Modeling Assistant</span></div>
${htmlContent}
</body></html>`;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url);
  if (win) win.addEventListener("load", () => setTimeout(() => win.print(), 400));
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

// ── DCF interactive panel helpers ───────────────────────────────

function formatMoney(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const str = "$" + abs.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return n < 0 ? `(${str})` : str;
}

function formatPrice(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const str = "$" + abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `(${str})` : str;
}

function formatPct(n, decimals = 1) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return (n * 100).toFixed(decimals) + "%";
}

function formatMultiple(n, decimals = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toFixed(decimals) + "x";
}

// Converts canonical numeric assumptions (decimals/dollars) into the raw
// strings the editable inputs display and edit.
function fieldsFromAssumptions(a) {
  return {
    companyName: a.companyName,
    baseRevenue: String(a.baseRevenue),
    growth: a.revenueGrowth.map((g) => (g * 100).toString()),
    ebitdaMargin: (a.ebitdaMargin * 100).toString(),
    taxRate: (a.taxRate * 100).toString(),
    daPct: (a.daPct * 100).toString(),
    capexPct: (a.capexPct * 100).toString(),
    nwcPct: (a.nwcPct * 100).toString(),
    wacc: (a.wacc * 100).toString(),
    terminalGrowth: (a.terminalGrowth * 100).toString(),
    netDebt: String(a.netDebt),
    sharesOutstanding: String(a.sharesOutstanding),
  };
}

// Converts the editable field strings back into canonical numeric assumptions
// for lib/dcf.js. Unparseable input falls back to 0 rather than crashing.
function assumptionsFromFields(f) {
  const n = (s) => {
    const v = parseFloat(s);
    return Number.isFinite(v) ? v : 0;
  };
  return {
    companyName: f.companyName || "Company",
    baseRevenue: n(f.baseRevenue),
    revenueGrowth: f.growth.map((g) => n(g) / 100),
    ebitdaMargin: n(f.ebitdaMargin) / 100,
    taxRate: n(f.taxRate) / 100,
    daPct: n(f.daPct) / 100,
    capexPct: n(f.capexPct) / 100,
    nwcPct: n(f.nwcPct) / 100,
    wacc: n(f.wacc) / 100,
    terminalGrowth: n(f.terminalGrowth) / 100,
    netDebt: n(f.netDebt),
    sharesOutstanding: n(f.sharesOutstanding) || 1,
  };
}

function dcfSummaryText(a, computed) {
  const lines = [
    `${a.companyName}: DCF model`,
    `Enterprise value: ${formatMoney(computed.enterpriseValue)}`,
    `Equity value: ${formatMoney(computed.equityValue)}`,
    `Implied share price: ${formatPrice(computed.impliedSharePrice)}`,
  ];
  if (!computed.terminalValid) {
    lines.push("(WACC must exceed the terminal growth rate to calculate a valuation.)");
  }
  return lines.join("\n");
}

function exportDCFToExcel(assumptions, sensitivity) {
  const { wb } = buildDCFWorkbook(assumptions, sensitivity);
  XLSXStyle.writeFile(wb, `FinModel_DCF_${assumptions.companyName.replace(/\s+/g, "_")}.xlsx`);
}

// ── LBO interactive panel helpers ───────────────────────────────

// Converts canonical numeric LBO assumptions (decimals/dollars, nested debt
// tranches) into the raw strings the editable inputs display and edit.
function fieldsFromLBOAssumptions(a) {
  return {
    companyName: a.companyName,
    entryRevenue: String(a.entryRevenue),
    growth: a.revenueGrowth.map((g) => (g * 100).toString()),
    ebitdaMargin: (a.ebitdaMargin * 100).toString(),
    daPct: (a.daPct * 100).toString(),
    capexPct: (a.capexPct * 100).toString(),
    nwcPct: (a.nwcPct * 100).toString(),
    taxRate: (a.taxRate * 100).toString(),
    entryMultiple: String(a.entryMultiple),
    exitMultiple: String(a.exitMultiple),
    holdingPeriod: String(a.holdingPeriod),
    feePct: (a.feePct * 100).toString(),
    minCash: String(a.minCash),
    seniorMultiple: String(a.seniorDebt.multiple),
    seniorRate: (a.seniorDebt.rate * 100).toString(),
    seniorAmortPct: (a.seniorDebt.amortPct * 100).toString(),
    subMultiple: String(a.subDebt.multiple),
    subRate: (a.subDebt.rate * 100).toString(),
    sweepPct: (a.sweepPct * 100).toString(),
  };
}

// Converts the editable field strings back into canonical numeric LBO
// assumptions for lib/lbo.js. Unparseable input falls back to 0 rather than crashing.
function assumptionsFromLBOFields(f) {
  const n = (s) => {
    const v = parseFloat(s);
    return Number.isFinite(v) ? v : 0;
  };
  const hp = Math.round(n(f.holdingPeriod)) || 5;
  return {
    companyName: f.companyName || "Company",
    entryRevenue: n(f.entryRevenue),
    revenueGrowth: f.growth.map((g) => n(g) / 100),
    ebitdaMargin: n(f.ebitdaMargin) / 100,
    daPct: n(f.daPct) / 100,
    capexPct: n(f.capexPct) / 100,
    nwcPct: n(f.nwcPct) / 100,
    taxRate: n(f.taxRate) / 100,
    entryMultiple: n(f.entryMultiple),
    exitMultiple: n(f.exitMultiple),
    holdingPeriod: Math.min(5, Math.max(1, hp)),
    feePct: n(f.feePct) / 100,
    minCash: n(f.minCash),
    seniorDebt: {
      multiple: n(f.seniorMultiple),
      rate: n(f.seniorRate) / 100,
      amortPct: n(f.seniorAmortPct) / 100,
    },
    subDebt: {
      multiple: n(f.subMultiple),
      rate: n(f.subRate) / 100,
    },
    sweepPct: n(f.sweepPct) / 100,
  };
}

function lboSummaryText(a, computed) {
  const lines = [
    `${a.companyName}: LBO model`,
    `Entry EV: ${formatMoney(computed.sourcesUses.entryEV)}  |  Sponsor equity: ${formatMoney(computed.sourcesUses.sponsorEquity)}`,
    `Exit equity value (Year ${a.holdingPeriod}): ${formatMoney(computed.exit.exitEquityValue)}`,
  ];
  if (computed.valid) {
    lines.push(`MOIC: ${computed.returns.moic.toFixed(2)}x  |  IRR: ${formatPct(computed.returns.irr)}`);
  } else {
    lines.push("(The buyer's own money comes out at zero or less, so this mix of debt and equity doesn't work as set up.)");
  }
  return lines.join("\n");
}

function exportLBOToExcel(assumptions, sensitivity) {
  const { wb } = buildLBOWorkbook(assumptions, sensitivity);
  XLSXStyle.writeFile(wb, `FinModel_LBO_${assumptions.companyName.replace(/\s+/g, "_")}.xlsx`);
}

// ── Unit Economics interactive panel helpers ────────────────────

function fieldsFromUEAssumptions(a) {
  return {
    companyName: a.companyName,
    arpu: String(a.arpu),
    grossMargin: (a.grossMargin * 100).toString(),
    monthlyChurn: (a.monthlyChurn * 100).toString(),
    cac: String(a.cac),
    monthlyDiscountRate: (a.monthlyDiscountRate * 100).toString(),
    projectionMonths: String(a.projectionMonths),
    notes: a.notes || "",
  };
}

function assumptionsFromUEFields(f) {
  const n = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };
  return {
    companyName: f.companyName || "Company",
    arpu: n(f.arpu),
    grossMargin: n(f.grossMargin) / 100,
    monthlyChurn: Math.max(0, n(f.monthlyChurn) / 100),
    cac: n(f.cac),
    monthlyDiscountRate: n(f.monthlyDiscountRate) / 100,
    projectionMonths: Math.max(1, Math.min(120, Math.round(n(f.projectionMonths)) || 36)),
    notes: f.notes || "",
  };
}

function ueSummaryText(a, computed) {
  const lines = [
    `${a.companyName}: unit economics`,
    `Gross profit/customer/mo: ${formatMoney(computed.grossProfitPerMonth)}`,
    `LTV: ${formatMoney(computed.simpleLTV)}  |  LTV/CAC: ${formatMultiple(computed.ltvToCac)}`,
    computed.cacPaybackMonths !== null
      ? `CAC payback: ${computed.cacPaybackMonths.toFixed(1)} months`
      : `CAC payback: not reached within ${a.projectionMonths} months`,
  ];
  return lines.join("\n");
}

function exportUEToExcel(assumptions, sensitivity) {
  const { wb } = buildUnitEconomicsWorkbook(assumptions, sensitivity);
  XLSXStyle.writeFile(wb, `FinModel_UnitEconomics_${assumptions.companyName.replace(/\s+/g, "_")}.xlsx`);
}

// ── Cap Table interactive panel helpers ─────────────────────────

function fieldsFromCapTableAssumptions(a) {
  return {
    companyName: a.companyName,
    founders: a.founders.map((f) => ({ name: f.name, shares: String(f.shares) })),
    optionPoolShares: String(a.optionPoolShares),
    rounds: a.rounds.map((r) => ({
      name: r.name,
      preMoney: String(r.preMoney),
      investment: String(r.investment),
      targetOptionPoolPct: (r.targetOptionPoolPct * 100).toString(),
      liquidationPreference: String(r.liquidationPreference),
    })),
    safes: a.safes.map((s) => ({
      name: s.name,
      amount: String(s.amount),
      cap: String(s.cap),
      discount: (s.discount * 100).toString(),
    })),
  };
}

function assumptionsFromCapTableFields(f) {
  const n = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };
  return {
    companyName: f.companyName || "Company",
    founders: f.founders.map((fd) => ({ name: fd.name || "Founder", shares: n(fd.shares) })),
    optionPoolShares: n(f.optionPoolShares),
    rounds: f.rounds.map((r) => ({
      name: r.name || "Round",
      preMoney: n(r.preMoney),
      investment: n(r.investment),
      targetOptionPoolPct: n(r.targetOptionPoolPct) / 100,
      liquidationPreference: n(r.liquidationPreference),
    })),
    safes: f.safes.map((s) => ({
      name: s.name || "SAFE",
      amount: n(s.amount),
      cap: n(s.cap) || 1e12,
      discount: n(s.discount) / 100,
    })),
  };
}

function capTableSummaryText(a, computed) {
  const lines = [`${a.companyName}: cap table`];
  computed.finalOwnership.forEach((h) => {
    lines.push(`${h.name}: ${formatPct(h.pct)}`);
  });
  return lines.join("\n");
}

// ── Saved conversations ─────────────────────────────────────────

// A stored message row → the in-memory shape the UI and model panel use.
const VALIDATORS = {
  dcf: validateDCFAssumptions,
  lbo: validateLBOAssumptions,
  unitEconomics: validateUEAssumptions,
  capTable: validateCapTableAssumptions,
};

function messageFromRow(row) {
  const msg = { id: row.id, role: row.role, content: row.content };
  const md = row.model_data;
  if (md && STRUCTURED_KINDS.includes(md.kind)) {
    try {
      msg.assumptions = VALIDATORS[md.kind](md.assumptions);
      msg.kind = md.kind;
    } catch {
      // Unreadable model data: show the message text without a panel.
    }
  }
  return msg;
}

function relativeDate(iso) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  if (now - d < 7 * 86400000) return d.toLocaleDateString("en-US", { weekday: "short" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function exportCapTableToExcel(assumptions, computed, payoutTable) {
  const { wb } = buildCapTableWorkbook(assumptions, computed, payoutTable);
  XLSXStyle.writeFile(wb, `FinModel_CapTable_${assumptions.companyName.replace(/\s+/g, "_")}.xlsx`);
}

// ── Main Component ──────────────────────────────────────────────


// "03 / 08" style step counter for Learn mode.
const two = (n) => String(n).padStart(2, "0");
const stepCounter = (n, total) => `${two(n)} / ${two(total)}`;

export default function Workspace() {
  const { requireAgreement, markNeeded } = useAgreement();
  const [messages, setMessages] = useState([]);
  const [input, setInputState] = useState("");
  // A message being typed is kept for this tab, so leaving the page (the logo
  // goes home) doesn't lose it. Sending it or signing out clears it.
  const setInput = (text) => {
    setInputState(text);
    try { text ? sessionStorage.setItem(DRAFT_KEY, text) : sessionStorage.removeItem(DRAFT_KEY); } catch {}
  };
  useEffect(() => {
    try { const draft = sessionStorage.getItem(DRAFT_KEY); if (draft) setInputState((now) => now || draft); } catch {}
  }, []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [simpleMode, setSimpleMode] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [modal, setModal] = useState(null);
  const closeModal = useCallback(() => setModal(null), []);
  const [mobileTab, setMobileTab] = useState("chat");
  const [templateSel, setTemplateSel] = useState("");
  const [dcfFields, setDcfFields] = useState(null);
  const [dcfMsgIdx, setDcfMsgIdx] = useState(null);
  const [lboFields, setLboFields] = useState(null);
  const [lboMsgIdx, setLboMsgIdx] = useState(null);
  const [ueFields, setUeFields] = useState(null);
  const [ueMsgIdx, setUeMsgIdx] = useState(null);
  const [capFields, setCapFields] = useState(null);
  const [capMsgIdx, setCapMsgIdx] = useState(null);
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  const [openingId, setOpeningId] = useState(null);
  const [renamingId, setRenamingId] = useState(null);
  const [renameText, setRenameText] = useState("");
  // Bumped whenever the visible conversation changes, so the model panel
  // re-initializes even if the new conversation's model sits at the same index.
  const [workspaceNonce, setWorkspaceNonce] = useState(0);
  // Friendly, non-error notices (e.g. daily limit reached).
  const [notice, setNotice] = useState(null);
  const [usage, setUsage] = useState(null);
  // Learn mode lesson progress for the open conversation (saved with it).
  const [lessonState, setLessonState] = useState(null);
  const [lessonBusy, setLessonBusy] = useState(false);
  const [practiceAnswer, setPracticeAnswer] = useState("");
  // First-visit popup explaining Build and Learn.
  const [showModesIntro, setShowModesIntro] = useState(false);

  const bottomRef = useRef(null);
  const msgRefs = useRef({});
  const textareaRef = useRef(null);
  const dcfPanelRef = useRef(null);
  const lboPanelRef = useRef(null);
  const uePanelRef = useRef(null);
  const capPanelRef = useRef(null);
  // Tracks which conversation is on screen, so a reply that arrives after the
  // user switched conversations doesn't land in the wrong one.
  const chatSessionRef = useRef(0);
  // Model panel saving: last-saved assumptions JSON per message id, and the
  // debounced save waiting to run (if any).
  const panelBaselineRef = useRef({});
  const pendingPanelSaveRef = useRef(null);

  // Last valid value of every panel field, per panel ("dcf", "lbo", "ue", "cap").
  const lastValidFieldsRef = useRef({});
  const resolvePanelFields = (panel, fields) => {
    if (!fields) return null;
    const resolved = resolveFields(fields, lastValidFieldsRef.current[panel]);
    lastValidFieldsRef.current[panel] = resolved;
    return resolved;
  };
  // When the user leaves a field that is empty or not a number, show its
  // last valid value again.
  const restoreLastValid = (panel, setFields) => {
    setFields((f) => {
      if (!f) return f;
      const resolved = resolveFields(f, lastValidFieldsRef.current[panel]);
      return sameFields(resolved, f) ? f : resolved;
    });
  };

  const flushPanelSave = () => {
    const pending = pendingPanelSaveRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.save();
  };

  // ── Auth ──
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "learn") setSimpleMode(true);
    if (params.get("history") === "1") setSidebarOpen(true);
    if (params.has("auth_error")) {
      setError("Sign-in didn't complete. Please try again.");
      params.delete("auth_error");
      window.history.replaceState(null, "", params.toString() ? `${window.location.pathname}?${params}` : window.location.pathname);
    }
    const supabase = getSupabaseBrowserClient();
    supabase.auth.getUser().then(({ data }) => {
      setUser(data.user ?? null);
      setAuthReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // ── Conversation history ──
  const loadConversations = async () => {
    setConversationsLoading(true);
    const { data, error: loadErr } = await getSupabaseBrowserClient()
      .from("conversations")
      .select("id, title, mode, updated_at")
      .order("updated_at", { ascending: false })
      .limit(200);
    setConversationsLoading(false);
    if (!loadErr) setConversations(data);
  };

  useEffect(() => {
    if (user) {
      loadConversations();
    } else {
      setConversations([]);
      setConversationId(null);
    }
  }, [user?.id]);

  // Show the modes popup once per account: the dismissal is saved on the
  // user's profile.
  useEffect(() => {
    if (!user) {
      setShowModesIntro(false);
      return;
    }
    let cancelled = false;
    getSupabaseBrowserClient()
      .from("profiles")
      .select("modes_intro_seen_at")
      .eq("id", user.id)
      .maybeSingle()
      .then(({ data, error: profileErr }) => {
        if (!cancelled && !profileErr && data && !data.modes_intro_seen_at) setShowModesIntro(true);
      });
    return () => { cancelled = true; };
  }, [user?.id]);

  const dismissModesIntro = async () => {
    setShowModesIntro(false);
    if (!user) return;
    await getSupabaseBrowserClient()
      .from("profiles")
      .update({ modes_intro_seen_at: new Date().toISOString() })
      .eq("id", user.id);
  };

  const resetWorkspace = () => {
    flushPanelSave();
    panelBaselineRef.current = {};
    lastValidFieldsRef.current = {};
    chatSessionRef.current += 1;
    setNotice(null);
    setWorkspaceNonce((n) => n + 1);
    setDcfMsgIdx(null);
    setLboMsgIdx(null);
    setUeMsgIdx(null);
    setCapMsgIdx(null);
    setError(null);
    setLoading(false);
    setLessonBusy(false);
    setPracticeAnswer("");
  };

  const newChat = () => {
    resetWorkspace();
    setMessages([]);
    setConversationId(null);
    setLessonState(null);
    setSidebarOpen(false);
    setMobileTab("chat");
  };

  const openConversation = async (conv) => {
    if (openingId) return;
    setOpeningId(conv.id);
    const supabase = getSupabaseBrowserClient();
    const [{ data, error: loadErr }, { data: convRow }] = await Promise.all([
      supabase
        .from("messages")
        .select("id, role, content, model_data")
        .eq("conversation_id", conv.id)
        .order("id", { ascending: true }),
      supabase.from("conversations").select("lesson_state").eq("id", conv.id).maybeSingle(),
    ]);
    setOpeningId(null);
    if (loadErr) {
      setError("Could not open that conversation. Please try again.");
      return;
    }
    resetWorkspace();
    setMessages(data.map(messageFromRow));
    setConversationId(conv.id);
    // Continue the lesson from the step it was on.
    setLessonState(convRow?.lesson_state ?? null);
    setSimpleMode(conv.mode === "simple");
    setSidebarOpen(false);
    setMobileTab("chat");
  };

  const startRename = (conv) => {
    setRenamingId(conv.id);
    setRenameText(conv.title);
  };

  const commitRename = async () => {
    const id = renamingId;
    if (!id) return;
    const title = renameText.trim().slice(0, 200);
    setRenamingId(null);
    const current = conversations.find((c) => c.id === id);
    if (!current || !title || title === current.title) return;
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, title } : c)));
    const { error: renameErr } = await getSupabaseBrowserClient()
      .from("conversations")
      .update({ title })
      .eq("id", id);
    if (renameErr) {
      setConversations((list) => list.map((c) => (c.id === id ? { ...c, title: current.title } : c)));
      setError("Could not rename that conversation.");
    }
  };

  const deleteConversation = async (conv) => {
    if (!window.confirm(`Delete "${conv.title}"? This can't be undone.`)) return;
    // Deleted on the server so the conversation's stored files go with it.
    const res = await fetch(`/api/conversations/${encodeURIComponent(conv.id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      setError("Could not delete that conversation.");
      return;
    }
    setConversations((list) => list.filter((c) => c.id !== conv.id));
    if (conv.id === conversationId) newChat();
  };

  // Switch mode and keep it in the address, so a reload stays in it.
  const chooseMode = (learn) => {
    setSimpleMode(learn);
    const params = new URLSearchParams(window.location.search);
    params.set("mode", learn ? "learn" : "build");
    params.delete("history");
    window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
  };

  const signOut = async () => {
    clearCache(window.localStorage);
    setInput("");
    await getSupabaseBrowserClient().auth.signOut();
    newChat();
    setUser(null);
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  // Latest assistant message that contains a model — a deterministic DCF
  // (kind: "dcf"), a deterministic LBO (kind: "lbo"), or a legacy
  // markdown-table model (any other model type).
  let latestModel = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    if (m.kind === "dcf") {
      latestModel = { type: "dcf", idx: i, assumptions: m.assumptions, modelType: "DCF Model" };
      break;
    }
    if (m.kind === "lbo") {
      latestModel = { type: "lbo", idx: i, assumptions: m.assumptions, modelType: "LBO Model" };
      break;
    }
    if (m.kind === "unitEconomics") {
      latestModel = { type: "unitEconomics", idx: i, assumptions: m.assumptions, modelType: "Unit Economics" };
      break;
    }
    if (m.kind === "capTable") {
      latestModel = { type: "capTable", idx: i, assumptions: m.assumptions, modelType: "Cap Table" };
      break;
    }
    const tables = parseMarkdownTables(m.content);
    if (tables.length) {
      latestModel = { type: "table", idx: i, content: m.content, tables, modelType: detectModelType(m.content) };
      break;
    }
  }

  useEffect(() => {
    if (latestModel?.type === "dcf" && latestModel.idx !== dcfMsgIdx) {
      setDcfFields(fieldsFromAssumptions(latestModel.assumptions));
      setDcfMsgIdx(latestModel.idx);
    }
    if (latestModel?.type === "lbo" && latestModel.idx !== lboMsgIdx) {
      setLboFields(fieldsFromLBOAssumptions(latestModel.assumptions));
      setLboMsgIdx(latestModel.idx);
    }
    if (latestModel?.type === "unitEconomics" && latestModel.idx !== ueMsgIdx) {
      setUeFields(fieldsFromUEAssumptions(latestModel.assumptions));
      setUeMsgIdx(latestModel.idx);
    }
    if (latestModel?.type === "capTable" && latestModel.idx !== capMsgIdx) {
      setCapFields(fieldsFromCapTableAssumptions(latestModel.assumptions));
      setCapMsgIdx(latestModel.idx);
    }
  }, [latestModel?.idx, latestModel?.type, workspaceNonce]);

  // Empty or half-typed fields fall back to their last valid value (never 0).
  const resolvedDcfFields = resolvePanelFields("dcf", dcfFields);
  const liveDcfAssumptions = resolvedDcfFields ? assumptionsFromFields(resolvedDcfFields) : null;
  const liveDcfComputed = liveDcfAssumptions ? computeDCF(liveDcfAssumptions) : null;
  const liveDcfSensitivity = liveDcfAssumptions ? computeDCFSensitivity(liveDcfAssumptions) : null;

  const updateDcfField = (key, value) => {
    setDcfFields((f) => ({ ...f, [key]: value }));
  };
  const updateDcfGrowth = (yearIdx, value) => {
    setDcfFields((f) => {
      const growth = [...f.growth];
      growth[yearIdx] = value;
      return { ...f, growth };
    });
  };

  const resolvedLboFields = resolvePanelFields("lbo", lboFields);
  const liveLboAssumptions = resolvedLboFields ? assumptionsFromLBOFields(resolvedLboFields) : null;
  const liveLboComputed = liveLboAssumptions ? computeLBO(liveLboAssumptions) : null;
  const liveLboSensitivity = liveLboAssumptions ? computeLBOSensitivity(liveLboAssumptions) : null;

  const updateLboField = (key, value) => {
    setLboFields((f) => ({ ...f, [key]: value }));
  };
  const updateLboGrowth = (yearIdx, value) => {
    setLboFields((f) => {
      const growth = [...f.growth];
      growth[yearIdx] = value;
      return { ...f, growth };
    });
  };

  const resolvedUeFields = resolvePanelFields("ue", ueFields);
  const liveUeAssumptions = resolvedUeFields ? assumptionsFromUEFields(resolvedUeFields) : null;
  const liveUeComputed = liveUeAssumptions ? computeUnitEconomics(liveUeAssumptions) : null;
  const liveUeSensitivity = liveUeAssumptions ? computeUESensitivity(liveUeAssumptions) : null;

  const updateUeField = (key, value) => {
    setUeFields((f) => ({ ...f, [key]: value }));
  };

  const resolvedCapFields = resolvePanelFields("cap", capFields);
  const liveCapAssumptions = resolvedCapFields ? assumptionsFromCapTableFields(resolvedCapFields) : null;
  const liveCapComputed = liveCapAssumptions ? computeCapTable(liveCapAssumptions) : null;
  const liveCapPayoutTable = liveCapComputed ? computePayoutTable(liveCapComputed) : null;

  // ── Save model panel edits ──
  // When the user changes assumptions in the panel, save them to that
  // message's model_data (debounced), so reopening the chat shows the
  // latest version.
  const panelState = (() => {
    if (!latestModel || !STRUCTURED_KINDS.includes(latestModel.type)) return null;
    const byKind = {
      dcf: [dcfMsgIdx, liveDcfAssumptions],
      lbo: [lboMsgIdx, liveLboAssumptions],
      unitEconomics: [ueMsgIdx, liveUeAssumptions],
      capTable: [capMsgIdx, liveCapAssumptions],
    };
    const [msgIdx, assumptions] = byKind[latestModel.type];
    // Fields not yet initialized for this message (e.g. right after switching).
    if (msgIdx !== latestModel.idx || !assumptions) return null;
    const messageId = messages[latestModel.idx]?.id;
    if (!messageId) return null;
    return { messageId, kind: latestModel.type, assumptions, json: JSON.stringify(assumptions) };
  })();

  useEffect(() => {
    if (!panelState || !user) return;
    const { messageId, kind, assumptions, json } = panelState;
    // The first value seen for a message is what was loaded — nothing to save.
    if (!(messageId in panelBaselineRef.current)) {
      panelBaselineRef.current[messageId] = json;
      return;
    }
    if (panelBaselineRef.current[messageId] === json) return;

    const save = async () => {
      pendingPanelSaveRef.current = null;
      const { error: saveErr } = await getSupabaseBrowserClient()
        .from("messages")
        .update({ model_data: { kind, assumptions } })
        .eq("id", messageId);
      if (saveErr) {
        setError("Couldn't save your model changes. They'll be retried on your next edit.");
      } else {
        panelBaselineRef.current[messageId] = json;
      }
    };
    clearTimeout(pendingPanelSaveRef.current?.timer);
    pendingPanelSaveRef.current = { timer: setTimeout(save, 700), save };
  }, [panelState?.messageId, panelState?.json, user?.id]);

  // Flush a pending save when leaving the page.
  useEffect(() => {
    const flush = () => flushPanelSave();
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  // ── Learn mode lesson ──
  const lessonActive = !!lessonState && !lessonState.done;
  const templateLesson = lessonActive && isTemplateLesson(lessonState.kind);
  // The lesson's model, with the panel's live (possibly edited) assumptions.
  const lessonLive = templateLesson && panelState && panelState.kind === lessonState.kind &&
    panelState.messageId === lessonState.rootMessageId
    ? panelState.assumptions
    : null;
  // Which panel rows the lesson has reached (null = show everything).
  const reveal = lessonLive ? revealState(lessonState.kind, lessonLive, lessonState) : null;
  const lr = (key, base = "") => {
    const v = rowVisibility(reveal, key);
    const extra = v === "hidden" ? "lesson-hidden" : v === "current" ? "lesson-current" : "";
    return [base, extra].filter(Boolean).join(" ") || undefined;
  };
  const lb = (keys) => {
    const vis = keys.map((k) => rowVisibility(reveal, k));
    if (vis.every((v) => v === "hidden")) return "dcf-block lesson-hidden";
    return vis.includes("current") ? "dcf-block lesson-current-block" : "dcf-block";
  };
  // The current step (for its practice button and position).
  const lessonStep = templateLesson && (lessonLive || lessonState.stepAssumptions)
    ? renderLessonStep(lessonState.kind, lessonLive || lessonState.stepAssumptions, reveal ? reveal.index : lessonState.stepIndex || 0)
    : null;
  // If the user edits an assumption mid-lesson, explain what it changed.
  const lessonNote = lessonLive && lessonState.stepAssumptions
    ? changeNote(lessonState.kind, lessonState.stepAssumptions, lessonLive, lessonStep?.id)
    : null;

  const lessonAction = async (action, extra = {}) => {
    if (!conversationId || lessonBusy || loading) return;
    if (!(await requireAgreement())) return;
    setLessonBusy(true);
    setError(null);
    setNotice(null);
    flushPanelSave();
    const session = chatSessionRef.current;
    try {
      const res = await fetch("/api/lesson", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, action, assumptions: lessonLive || undefined, ...extra }),
      });
      const data = await res.json();
      if (res.status === 401) setUser(null);
      if (res.status === 403) markNeeded();
      if (data.usage) setUsage(data.usage);
      if (session !== chatSessionRef.current) return;
      if (data.limitReached || data.aiUnavailable) {
        setNotice(data.error);
        return;
      }
      if (!res.ok) throw new Error(data.error || "Request failed");
      setMessages((prev) => [...prev, ...data.messages.map((m) => ({ id: m.id, role: m.role, content: m.content }))]);
      setLessonState(data.lessonState);
      if (action === "check") setPracticeAnswer("");
      setConversations((list) => {
        const conv = list.find((c) => c.id === conversationId);
        return conv ? [{ ...conv, updated_at: new Date().toISOString() }, ...list.filter((c) => c.id !== conversationId)] : list;
      });
    } catch (err) {
      if (session === chatSessionRef.current) setError(err.message);
    } finally {
      if (session === chatSessionRef.current) setLessonBusy(false);
    }
  };

  const updateCapField = (key, value) => {
    setCapFields((f) => ({ ...f, [key]: value }));
  };
  const updateFounder = (index, key, value) => {
    setCapFields((f) => {
      const founders = f.founders.map((fd, i) => (i === index ? { ...fd, [key]: value } : fd));
      return { ...f, founders };
    });
  };
  const addFounder = () => {
    setCapFields((f) => ({ ...f, founders: [...f.founders, { name: `Founder ${f.founders.length + 1}`, shares: "0" }] }));
  };
  const removeFounder = (index) => {
    setCapFields((f) => ({ ...f, founders: f.founders.filter((_, i) => i !== index) }));
  };
  const updateRound = (index, key, value) => {
    setCapFields((f) => {
      const rounds = f.rounds.map((r, i) => (i === index ? { ...r, [key]: value } : r));
      return { ...f, rounds };
    });
  };
  const addRound = () => {
    setCapFields((f) => ({
      ...f,
      rounds: [...f.rounds, {
        name: `Round ${f.rounds.length + 1}`, preMoney: "10000000", investment: "2000000",
        targetOptionPoolPct: "0", liquidationPreference: "1",
      }],
    }));
  };
  const removeRound = (index) => {
    setCapFields((f) => ({ ...f, rounds: f.rounds.filter((_, i) => i !== index) }));
  };
  const updateSafe = (index, key, value) => {
    setCapFields((f) => {
      const safes = f.safes.map((s, i) => (i === index ? { ...s, [key]: value } : s));
      return { ...f, safes };
    });
  };
  const addSafe = () => {
    setCapFields((f) => ({ ...f, safes: [...f.safes, { name: `SAFE ${f.safes.length + 1}`, amount: "500000", cap: "5000000", discount: "20" }] }));
  };
  const removeSafe = (index) => {
    setCapFields((f) => ({ ...f, safes: f.safes.filter((_, i) => i !== index) }));
  };

  const sendMessage = async (text) => {
    const userMsg = text !== undefined ? text : input.trim();
    if (!userMsg || loading || lessonBusy) return;
    if (!user) {
      signInWithGoogle(window.location.pathname + window.location.search);
      return;
    }
    // The first message is when the Terms and Privacy agreement is asked for.
    if (!(await requireAgreement())) return;
    setInput("");
    setError(null);
    setNotice(null);
    if (textareaRef.current) textareaRef.current.style.height = "auto";

    const next = [...messages, { role: "user", content: userMsg }];
    setMessages(next);
    setLoading(true);
    setMobileTab("chat");
    const session = chatSessionRef.current;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // During a lesson, typed messages are questions about it; the server
        // answers using the panel's current assumptions.
        body: JSON.stringify({ messages: next, simpleMode, conversationId, lessonAssumptions: lessonLive || undefined }),
      });
      const data = await res.json();
      if (res.status === 401) setUser(null);
      if (res.status === 403) markNeeded();
      if (data.usage) setUsage(data.usage);
      if (data.limitReached || data.aiUnavailable) {
        // Friendly notice, not an error (daily limit, or AI temporarily unavailable). Put their message back so it isn't lost.
        if (session === chatSessionRef.current) {
          setMessages(messages);
          setInput(userMsg);
          setNotice(data.error);
        }
        return;
      }
      if (!res.ok) throw new Error(data.error || "Request failed");

      // Keep the history sidebar in sync (newest first), even if the user
      // has since moved to a different conversation.
      if (data.conversation) {
        setConversations((list) => [data.conversation, ...list.filter((c) => c.id !== data.conversation.id)]);
      }
      if (session !== chatSessionRef.current) return;

      if (data.conversation) setConversationId(data.conversation.id);
      if ("lessonState" in data) setLessonState(data.lessonState);
      if (STRUCTURED_KINDS.includes(data.kind)) {
        setMessages([...next, {
          id: data.assistantMessageId,
          role: "assistant",
          kind: data.kind,
          assumptions: data.assumptions,
          content: data.interpretation,
        }]);
      } else {
        setMessages([...next, { id: data.assistantMessageId, role: "assistant", content: data.reply }]);
      }
      if (!data.saved) setError("This reply couldn't be saved to your history.");
    } catch (err) {
      if (session === chatSessionRef.current) setError(err.message);
    } finally {
      if (session === chatSessionRef.current) setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  };

  const copyMsg = async (content, i) => {
    await navigator.clipboard.writeText(content);
    setCopiedIdx(i);
    setTimeout(() => setCopiedIdx(null), 2000);
  };

  const openModal = (content) => {
    const tables = parseMarkdownTables(content);
    if (!tables.length) return;
    setModal({ table: JSON.parse(JSON.stringify(tables[0])) });
  };

  const regenerateWithEdits = () => {
    if (!modal) return;
    const { headers, rows } = modal.table;
    const md = [
      "| " + headers.join(" | ") + " |",
      "| " + headers.map(() => "---").join(" | ") + " |",
      ...rows.map((r) => "| " + r.join(" | ") + " |"),
    ].join("\n");
    setModal(null);
    sendMessage(
      `Please regenerate the financial model using these updated assumptions:\n\n${md}\n\nRecalculate all outputs based on the new inputs and keep the same structure and format.`
    );
  };

  const isEmpty = messages.length === 0;
  const suggestions = simpleMode ? LEARN_SUGGESTIONS : BUILD_SUGGESTIONS;
  const mode = simpleMode ? MODES.learn : MODES.build;

  return (
    <>
      {/* Sidebar */}
      <aside className={`sidebar surface--product ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-head">
          <span className="sidebar-title">Conversations</span>
          <div className="sidebar-head-actions">
            {user && <button className="sidebar-new" onClick={newChat}>+ New chat</button>}
            <button className="sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close history">×</button>
          </div>
        </div>
        <div className="sidebar-list">
          {!user ? (
            <div className="sidebar-empty">
              <p>Sign in to save your conversations and reopen them later.</p>
              <button className="signin-btn signin-btn--block" onClick={() => signInWithGoogle(window.location.pathname + window.location.search)}>Sign in with Google</button>
            </div>
          ) : conversationsLoading && conversations.length === 0 ? (
            <div className="skel" aria-label="Loading conversations" role="status"><div className="skel-line" /><div className="skel-line" style={{ width: "70%" }} /><div className="skel-line" style={{ width: "85%" }} /></div>
          ) : conversations.length === 0 ? (
            <p className="sidebar-empty">No saved conversations yet. Ask a question to get started.</p>
          ) : (
            conversations.map((conv) => (
              <div
                key={conv.id}
                className={`sidebar-item ${conv.id === conversationId ? "active" : ""}`}
              >
                {renamingId === conv.id ? (
                  <input
                    aria-label="Conversation name"
                    className="sidebar-rename"
                    value={renameText}
                    autoFocus
                    maxLength={200}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                  />
                ) : (
                  <>
                    <button className="sidebar-open" onClick={() => openConversation(conv)} title={conv.title}>
                      <span className="sidebar-label">{openingId === conv.id ? "Opening…" : conv.title}</span>
                      <span className="sidebar-date">{relativeDate(conv.updated_at)}</span>
                    </button>
                    <div className="sidebar-item-actions">
                      <button className="sidebar-action" onClick={() => startRename(conv)} title="Rename" aria-label="Rename conversation">
                        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" /></svg>
                      </button>
                      <button className="sidebar-action sidebar-action--danger" onClick={() => deleteConversation(conv)} title="Delete" aria-label="Delete conversation">
                        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 19a2 2 0 002 2h8a2 2 0 002-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" /></svg>
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      </aside>
      {sidebarOpen && <div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} />}

      {/* Main app */}
      <div className="app-shell surface surface--product">
        <SiteHeader user={user} authReady={authReady} onSignOut={signOut} onHistory={() => setSidebarOpen((o) => !o)} onLeave={flushPanelSave} />

        {/* Mode bar: Build or Learn */}
        <nav className="mode-bar" aria-label="Mode">
          <a className="mode-bar-back" href="/">Modeling</a>
          <div className="mode-wrap">
            <div className="mode-row">
              <div className="mode-toggle" role="group" aria-label="Mode">
                <button
                  className={`mode-btn ${!simpleMode ? "active" : ""}`}
                  onClick={() => chooseMode(false)}
                  aria-pressed={!simpleMode}
                >
                  {MODES.build.label}
                </button>
                <button
                  className={`mode-btn ${simpleMode ? "active" : ""}`}
                  onClick={() => chooseMode(true)}
                  aria-pressed={simpleMode}
                >
                  {MODES.learn.label}
                </button>
              </div>
              <button className="mode-help" onClick={() => setShowModesIntro(true)} aria-label="What do Build and Learn mean?" title="What do Build and Learn mean?">?</button>
            </div>
            <div className="mode-desc">{mode.tagline}</div>
          </div>
        </nav>

        {/* Mobile tab bar */}
        <div className="mobile-tabbar">
          <button className={`mobile-tab ${mobileTab === "chat" ? "active" : ""}`} onClick={() => setMobileTab("chat")}>
            Chat
          </button>
          <button className={`mobile-tab ${mobileTab === "model" ? "active" : ""}`} onClick={() => setMobileTab("model")}>
            Model
          </button>
        </div>

        {/* Workspace */}
        <main className="workspace">
          <h1 className="sr-only">Modeling</h1>
          {/* Left pane — chat */}
          <section className={`pane pane-chat ${mobileTab === "chat" ? "mobile-active" : ""}`}>
            <div className="chat-scroll">
              {isEmpty ? (
                <div className="chat-empty">
                  <div className="chat-empty-title">What do you want to model?</div>
                  {authReady && !user && (
                    <div className="chat-empty-signin">
                      <p>Sign in to start modeling. Your conversations and models are saved to your account.</p>
                      <button className="signin-btn" onClick={() => signInWithGoogle(window.location.pathname + window.location.search)}>Sign in with Google</button>
                    </div>
                  )}
                  <div className="chat-empty-examples">
                    {suggestions.map((s, i) => (
                      <button key={i} className="example-link" onClick={() => sendMessage(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {messages.length > 2 && (
                    <button className="clear-btn" onClick={newChat}>New chat</button>
                  )}
                  {messages.map((m, i) => {
                    const displayText = m.role === "assistant"
                      ? (stripTables(m.content) || "Model updated. See the Model panel.")
                      : m.content;
                    const html = formatMessage(displayText);
                    const isLessonRoot = !!lessonState && m.id != null && m.id === lessonState.rootMessageId;
                    return (
                      <div
                        key={i}
                        className={`message ${m.role}`}
                        ref={(el) => { if (el) msgRefs.current[i] = el; }}
                      >
                        <div className="message-label">{m.role === "user" ? "You" : "Analyst"}</div>
                        <div
                          className="message-content"
                          // Learn mode: finance terms get a dotted underline with a definition.
                          dangerouslySetInnerHTML={{ __html: simpleMode && m.role === "assistant" ? annotateGlossary(html) : html }}
                        />
                        {STRUCTURED_KINDS.includes(m.kind) && (
                          <p className="chat-model-note">
                            {isLessonRoot && lessonActive
                              ? "Watch the Model panel build up as you go →"
                              : "The full interactive model is in the Model panel →"}
                          </p>
                        )}
                        {m.role === "assistant" && (
                          <div className="msg-foot">
                            <button className="copy-link" onClick={() => copyMsg(m.content, i)}>
                              {copiedIdx === i ? "Copied" : "Copy"}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {(loading || lessonBusy) && (
                    <div className="message assistant">
                      <div className="message-label">Analyst</div>
                      <div className="typing-indicator">
                        <span /><span /><span />
                      </div>
                    </div>
                  )}
                  {lessonActive && !loading && !lessonBusy && (
                    <div className="lesson-controls">
                      {lessonNote && <div className="lesson-note">{lessonNote}</div>}
                      {templateLesson && lessonState.practice && (
                        <form
                          className="lesson-practice"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (practiceAnswer.trim()) lessonAction("check", { answer: practiceAnswer });
                          }}
                        >
                          <input
                            className="lesson-practice-input"
                            value={practiceAnswer}
                            onChange={(e) => setPracticeAnswer(e.target.value)}
                            placeholder="Your answer, e.g. 1.25M or 12.5%"
                            inputMode="decimal"
                            maxLength={40}
                            aria-label="Your answer"
                          />
                          <button className="lesson-btn lesson-btn--primary" type="submit" disabled={!practiceAnswer.trim()}>
                            Check
                          </button>
                        </form>
                      )}
                      <div className="lesson-buttons">
                        <button className="lesson-btn lesson-btn--primary" onClick={() => lessonAction("next")}>Next step</button>
                        <button className="lesson-btn" onClick={() => lessonAction("explain")}>Explain that differently</button>
                        {(lessonState.kind === "ai" || lessonStep?.hasPractice) && (
                          <button
                            className="lesson-btn"
                            onClick={() => lessonAction("practice")}
                            disabled={templateLesson && !!lessonState.practice}
                          >
                            Try it yourself
                          </button>
                        )}
                      </div>
                      <div className="lesson-hint">
                        {lessonStep
                          ? <span className="counter">{stepCounter(lessonStep.index + 1, lessonStep.total)}</span>
                          : <span className="counter">{stepCounter((lessonState.stepIndex || 0) + 1, lessonState.total)}</span>}
                        {" · "}Ask a question any time in the box below.
                        {templateLesson && " Next step is free; only AI answers use your daily messages."}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div ref={bottomRef} />
            </div>

            {/* Composer */}
            <div className="composer">
              <div className="composer-toolbar">
                <select
                  aria-label="Start from a template"
                  className="template-select"
                  value={templateSel}
                  onChange={(e) => {
                    const t = TEMPLATES.find((tpl) => tpl.label === e.target.value);
                    if (t) { setInput(t.prompt); textareaRef.current?.focus(); }
                    setTemplateSel("");
                  }}
                >
                  <option value="" disabled>Model type…</option>
                  {TEMPLATES.map((t) => (
                    <option key={t.label} value={t.label}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div className="composer-input">
                <textarea
                  ref={textareaRef}
                  value={input}
                  maxLength={MAX_MESSAGE_CHARS}
                  aria-label="Message"
                  onChange={(e) => {
                    setInput(e.target.value);
                    e.target.style.height = "auto";
                    e.target.style.height = e.target.scrollHeight + "px";
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    authReady && !user
                      ? "Sign in to start modeling…"
                      : lessonActive
                        ? "Ask a question about this step…"
                        : simpleMode
                          ? "What would you like to learn to model?"
                          : "Describe a company or scenario to model..."
                  }
                  disabled={authReady && !user}
                  rows={1}
                />
                <button
                  className="send-btn"
                  aria-label="Send message"
                  onClick={() => sendMessage()}
                  disabled={!user || !input.trim() || loading || lessonBusy}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 21l21-9L2 3v7l15 2-15 2v7z" /></svg>
                </button>
              </div>
              {notice && <div className="notice-msg">{notice}</div>}
              {error && <div className="error-msg">{error}</div>}
              <div className="composer-hint">
                Shift+Enter for new line · Enter to send
                {usage && ` · ${Math.max(0, usage.limit - usage.used)} of ${usage.limit} AI messages left today`}
              </div>
            </div>
          </section>

          {/* Right pane — model */}
          <section className={`pane pane-model ${mobileTab === "model" ? "mobile-active" : ""}`}>
            <div className="model-panel-head">
              <span className="model-panel-title">{latestModel ? latestModel.modelType : "Model"}</span>
              {latestModel?.type === "table" && (
                <div className="model-panel-actions">
                  <button className="panel-btn" onClick={() => copyMsg(latestModel.content, latestModel.idx)}>
                    {copiedIdx === latestModel.idx ? "Copied" : "Copy"}
                  </button>
                  <button className="panel-btn" onClick={() => exportToExcel(latestModel.content)}>Excel</button>
                  <button className="panel-btn" onClick={() => exportToPDF(formatMessage(latestModel.content))}>PDF</button>
                  <button className="panel-btn panel-btn--primary" onClick={() => openModal(latestModel.content)}>
                    Edit assumptions
                  </button>
                </div>
              )}
              {latestModel?.type === "dcf" && liveDcfComputed && (
                <div className="model-panel-actions">
                  <button
                    className="panel-btn"
                    onClick={() => copyMsg(dcfSummaryText(liveDcfAssumptions, liveDcfComputed), latestModel.idx)}
                  >
                    {copiedIdx === latestModel.idx ? "Copied" : "Copy"}
                  </button>
                  <button className="panel-btn" onClick={() => exportDCFToExcel(liveDcfAssumptions, liveDcfSensitivity)}>Excel</button>
                  <button className="panel-btn" onClick={() => exportToPDF(dcfPanelRef.current?.innerHTML || "")}>PDF</button>
                </div>
              )}
              {latestModel?.type === "lbo" && liveLboComputed && (
                <div className="model-panel-actions">
                  <button
                    className="panel-btn"
                    onClick={() => copyMsg(lboSummaryText(liveLboAssumptions, liveLboComputed), latestModel.idx)}
                  >
                    {copiedIdx === latestModel.idx ? "Copied" : "Copy"}
                  </button>
                  <button className="panel-btn" onClick={() => exportLBOToExcel(liveLboAssumptions, liveLboSensitivity)}>Excel</button>
                  <button className="panel-btn" onClick={() => exportToPDF(lboPanelRef.current?.innerHTML || "")}>PDF</button>
                </div>
              )}
              {latestModel?.type === "unitEconomics" && liveUeComputed && (
                <div className="model-panel-actions">
                  <button
                    className="panel-btn"
                    onClick={() => copyMsg(ueSummaryText(liveUeAssumptions, liveUeComputed), latestModel.idx)}
                  >
                    {copiedIdx === latestModel.idx ? "Copied" : "Copy"}
                  </button>
                  <button className="panel-btn" onClick={() => exportUEToExcel(liveUeAssumptions, liveUeSensitivity)}>Excel</button>
                  <button className="panel-btn" onClick={() => exportToPDF(uePanelRef.current?.innerHTML || "")}>PDF</button>
                </div>
              )}
              {latestModel?.type === "capTable" && liveCapComputed && (
                <div className="model-panel-actions">
                  <button
                    className="panel-btn"
                    onClick={() => copyMsg(capTableSummaryText(liveCapAssumptions, liveCapComputed), latestModel.idx)}
                  >
                    {copiedIdx === latestModel.idx ? "Copied" : "Copy"}
                  </button>
                  <button className="panel-btn" onClick={() => exportCapTableToExcel(liveCapAssumptions, liveCapComputed, liveCapPayoutTable)}>Excel</button>
                  <button className="panel-btn" onClick={() => exportToPDF(capPanelRef.current?.innerHTML || "")}>PDF</button>
                </div>
              )}
            </div>
            <div className="model-panel-body">
              {!latestModel && (
                <div className="model-empty">
                  <div className="model-empty-grid" />
                  <p className="model-empty-text">Your model will appear here.</p>
                </div>
              )}

              {latestModel?.type === "table" && (
                latestModel.tables.map((table, ti) => (
                  <div className="model-table-wrap" key={ti}>
                    <table className="model-table">
                      <thead>
                        <tr>
                          {table.headers.map((h, hi) => (
                            <th key={hi}>{h.replace(/\*\*/g, "")}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {table.rows.map((row, ri) => (
                          <tr key={ri} className={rowClass(row)}>
                            {row.map((cell, ci) => {
                              const { text, numeric } = displayCell(cell);
                              return (
                                <td key={ci} className={numeric ? "cell-num" : ""}>{text}</td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}

              {latestModel?.type === "dcf" && dcfFields && liveDcfComputed && (
                <div className="dcf-panel" ref={dcfPanelRef} onBlur={() => restoreLastValid("dcf", setDcfFields)}>
                  <div className={lb(["in.companyName", "in.baseRevenue", "in.ebitdaMargin", "in.taxRate", "in.daPct", "in.capexPct", "in.nwcPct", "in.wacc", "in.terminalGrowth", "in.netDebt", "in.sharesOutstanding"])}>
                    <div className="dcf-section-title">Assumptions</div>
                    <div className="dcf-assumptions-grid">
                      <label className={lr("in.companyName", "dcf-field dcf-field--wide")}>
                        <span>Company name</span>
                        <input
                          className="dcf-input dcf-input-text"
                          value={dcfFields.companyName}
                          onChange={(e) => updateDcfField("companyName", e.target.value)}
                        />
                      </label>
                      {[
                        ["baseRevenue", "Base revenue ($)"],
                        ["ebitdaMargin", "EBITDA margin (%)"],
                        ["taxRate", "Tax rate (%)"],
                        ["daPct", "D&A (% of revenue)"],
                        ["capexPct", "CapEx (% of revenue)"],
                        ["nwcPct", "Δ NWC (% of revenue)"],
                        ["wacc", "WACC (%)"],
                        ["terminalGrowth", "Terminal growth (%)"],
                        ["netDebt", "Net debt ($)"],
                        ["sharesOutstanding", "Shares outstanding"],
                      ].map(([key, label]) => (
                        <label className={lr("in." + key, "dcf-field")} key={key}>
                          <span>{label}</span>
                          <input
                            className="dcf-input"
                            value={dcfFields[key]}
                            onChange={(e) => updateDcfField(key, e.target.value)}
                          />
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className={lb(["growth", "revenue", "ebitda", "da", "ebit", "taxes", "nopat", "capex", "nwc", "ufcf", "discountFactor", "pv"])}>
                    <div className="dcf-section-title">5-year projection</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th></th>
                            {liveDcfComputed.years.map((y) => <th key={y.year}>Year {y.year}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          <tr className={lr("growth", "")}>
                            <td>Revenue growth</td>
                            {dcfFields.growth.map((g, gi) => (
                              <td key={gi} className="cell-num dcf-cell-editable">
                                <input
                                  aria-label={`Revenue growth, year ${gi + 1}`}
                                  className="dcf-input dcf-input--cell"
                                  value={g}
                                  onChange={(e) => updateDcfGrowth(gi, e.target.value)}
                                />
                              </td>
                            ))}
                          </tr>
                          <tr className={lr("revenue", "row-section")}>
                            <td>Revenue</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.revenue)}</td>)}
                          </tr>
                          <tr className={lr("ebitda", "row-section")}>
                            <td>EBITDA</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.ebitda)}</td>)}
                          </tr>
                          <tr className={lr("da", "")}>
                            <td>D&A</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.da)}</td>)}
                          </tr>
                          <tr className={lr("ebit", "")}>
                            <td>EBIT</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.ebit)}</td>)}
                          </tr>
                          <tr className={lr("taxes", "")}>
                            <td>Taxes</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.taxes)}</td>)}
                          </tr>
                          <tr className={lr("nopat", "")}>
                            <td>NOPAT</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.nopat)}</td>)}
                          </tr>
                          <tr className={lr("capex", "")}>
                            <td>CapEx</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.capex)}</td>)}
                          </tr>
                          <tr className={lr("nwc", "")}>
                            <td>Change in NWC</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.nwcChange)}</td>)}
                          </tr>
                          <tr className={lr("ufcf", "row-total")}>
                            <td>Unlevered free cash flow</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.ufcf)}</td>)}
                          </tr>
                          <tr className={lr("discountFactor", "")}>
                            <td>Discount factor</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{y.discountFactor.toFixed(3)}</td>)}
                          </tr>
                          <tr className={lr("pv", "row-total")}>
                            <td>Present value of FCF</td>
                            {liveDcfComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.pv)}</td>)}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["sumPV", "terminalValue", "pvTerminal", "ev", "lessNetDebt", "equity", "shares", "price"])}>
                    <div className="dcf-section-title">Valuation</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <tbody>
                          <tr className={lr("sumPV", "")}>
                            <td>Sum of PV (Years 1–5)</td>
                            <td className="cell-num">{formatMoney(liveDcfComputed.sumPV)}</td>
                          </tr>
                          <tr className={lr("terminalValue", "")}>
                            <td>Terminal value</td>
                            <td className="cell-num">
                              {liveDcfComputed.terminalValid
                                ? formatMoney(liveDcfComputed.terminalValue)
                                : <span className="dcf-error">WACC ≤ terminal growth</span>}
                            </td>
                          </tr>
                          <tr className={lr("pvTerminal", "")}>
                            <td>PV of terminal value</td>
                            <td className="cell-num">{liveDcfComputed.terminalValid ? formatMoney(liveDcfComputed.pvTerminalValue) : "—"}</td>
                          </tr>
                          <tr className={lr("ev", "row-total")}>
                            <td>Enterprise value</td>
                            <td className="cell-num">{liveDcfComputed.terminalValid ? formatMoney(liveDcfComputed.enterpriseValue) : "—"}</td>
                          </tr>
                          <tr className={lr("lessNetDebt", "")}>
                            <td>Less: net debt</td>
                            <td className="cell-num">{formatMoney(-liveDcfAssumptions.netDebt)}</td>
                          </tr>
                          <tr className={lr("equity", "row-total")}>
                            <td>Equity value</td>
                            <td className="cell-num">{liveDcfComputed.terminalValid ? formatMoney(liveDcfComputed.equityValue) : "—"}</td>
                          </tr>
                          <tr className={lr("shares", "")}>
                            <td>Shares outstanding</td>
                            <td className="cell-num">{liveDcfAssumptions.sharesOutstanding.toLocaleString("en-US")}</td>
                          </tr>
                          <tr className={lr("price", "row-total")}>
                            <td>Implied share price</td>
                            <td className="cell-num dcf-price-highlight">
                              {liveDcfComputed.terminalValid
                                ? formatPrice(liveDcfComputed.impliedSharePrice)
                                : <span className="dcf-error">n/a</span>}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["sensitivity"])}>
                    <div className="dcf-section-title">How the share value changes with the discount rate and growth</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th>WACC ↓ / growth →</th>
                            {liveDcfSensitivity.growthSteps.map((g, gi) => <th key={gi}>{formatPct(g)}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {liveDcfSensitivity.grid.map((row, wi) => (
                            <tr key={wi}>
                              <td>{formatPct(liveDcfSensitivity.waccSteps[wi])}</td>
                              {row.map((cell, gi) => (
                                <td key={gi} className="cell-num">
                                  {cell.error ? <span className="dcf-error">n/a</span> : formatPrice(cell.price)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <p className="dcf-note">
                    The AI picked the inputs, so check them. The math above is done by code, never by the AI.
                  </p>
                </div>
              )}

              {latestModel?.type === "lbo" && lboFields && liveLboComputed && (
                <div className="dcf-panel" ref={lboPanelRef} onBlur={() => restoreLastValid("lbo", setLboFields)}>
                  <div className={lb(["in.companyName", "in.entryRevenue", "in.ebitdaMargin", "in.daPct", "in.capexPct", "in.nwcPct", "in.taxRate", "in.entryMultiple", "in.exitMultiple", "in.holdingPeriod", "in.feePct", "in.minCash", "in.seniorMultiple", "in.seniorRate", "in.seniorAmortPct", "in.subMultiple", "in.subRate", "in.sweepPct"])}>
                    <div className="dcf-section-title">Assumptions</div>
                    <div className="dcf-assumptions-grid">
                      <label className={lr("in.companyName", "dcf-field dcf-field--wide")}>
                        <span>Company name</span>
                        <input
                          className="dcf-input dcf-input-text"
                          value={lboFields.companyName}
                          onChange={(e) => updateLboField("companyName", e.target.value)}
                        />
                      </label>
                      {[
                        ["entryRevenue", "Entry revenue ($)"],
                        ["ebitdaMargin", "EBITDA margin (%)"],
                        ["daPct", "D&A (% of revenue)"],
                        ["capexPct", "CapEx (% of revenue)"],
                        ["nwcPct", "Δ NWC (% of revenue)"],
                        ["taxRate", "Tax rate (%)"],
                        ["entryMultiple", "Entry EV / EBITDA (x)"],
                        ["exitMultiple", "Exit EV / EBITDA (x)"],
                        ["holdingPeriod", "Holding period (years)"],
                        ["feePct", "Transaction fees (% of EV)"],
                        ["minCash", "Minimum cash balance ($)"],
                        ["seniorMultiple", "Senior debt (x EBITDA)"],
                        ["seniorRate", "Senior interest rate (%)"],
                        ["seniorAmortPct", "Senior mandatory amort (% of orig.)"],
                        ["subMultiple", "Sub debt (x EBITDA)"],
                        ["subRate", "Sub debt interest rate (%)"],
                        ["sweepPct", "Cash sweep (% of excess FCF)"],
                      ].map(([key, label]) => (
                        <label className={lr("in." + key, "dcf-field")} key={key}>
                          <span>{label}</span>
                          <input
                            className="dcf-input"
                            value={lboFields[key]}
                            onChange={(e) => updateLboField(key, e.target.value)}
                          />
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className={lb(["su.entryEbitda", "su.entryEV", "su.fees", "su.minCash", "su.uses", "su.senior", "su.sub", "su.equity"])}>
                    <div className="dcf-section-title">Sources & uses</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <tbody>
                          <tr className={lr("su.entryEbitda", "")}>
                            <td>Entry EBITDA</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.entryEbitda)}</td>
                          </tr>
                          <tr className={lr("su.entryEV", "row-section")}>
                            <td>Entry enterprise value</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.entryEV)}</td>
                          </tr>
                          <tr className={lr("su.fees", "")}>
                            <td>Transaction fees</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.transactionFees)}</td>
                          </tr>
                          <tr className={lr("su.minCash", "")}>
                            <td>Minimum cash</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.minCash)}</td>
                          </tr>
                          <tr className={lr("su.uses", "row-total")}>
                            <td>Total uses</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.uses)}</td>
                          </tr>
                          <tr className={lr("su.senior", "")}>
                            <td>Senior debt</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.seniorDebt)}</td>
                          </tr>
                          <tr className={lr("su.sub", "")}>
                            <td>Sub debt</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.sourcesUses.subDebt)}</td>
                          </tr>
                          <tr className={lr("su.equity", "row-total")}>
                            <td>Sponsor equity (plug)</td>
                            <td className="cell-num">
                              {liveLboComputed.valid
                                ? formatMoney(liveLboComputed.sourcesUses.sponsorEquity)
                                : <span className="dcf-error">{formatMoney(liveLboComputed.sourcesUses.sponsorEquity)}: zero or less</span>}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["growth", "revenue", "ebitda", "da", "ebit", "interest", "taxes", "netIncome", "capex", "nwc", "fcf", "seniorBegin", "amort", "sweep", "seniorEnd", "subBalance", "cash", "netDebt", "leverage", "coverage"])}>
                    <div className="dcf-section-title">5-year projection & debt schedule</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th></th>
                            {liveLboComputed.years.map((y) => <th key={y.year}>Year {y.year}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          <tr className={lr("growth", "")}>
                            <td>Revenue growth</td>
                            {lboFields.growth.map((g, gi) => (
                              <td key={gi} className="cell-num dcf-cell-editable">
                                <input
                                  aria-label={`Revenue growth, year ${gi + 1}`}
                                  className="dcf-input dcf-input--cell"
                                  value={g}
                                  onChange={(e) => updateLboGrowth(gi, e.target.value)}
                                />
                              </td>
                            ))}
                          </tr>
                          <tr className={lr("revenue", "row-section")}>
                            <td>Revenue</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.revenue)}</td>)}
                          </tr>
                          <tr className={lr("ebitda", "row-section")}>
                            <td>EBITDA</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.ebitda)}</td>)}
                          </tr>
                          <tr className={lr("da", "")}>
                            <td>D&A</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.da)}</td>)}
                          </tr>
                          <tr className={lr("ebit", "")}>
                            <td>EBIT</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.ebit)}</td>)}
                          </tr>
                          <tr className={lr("interest", "")}>
                            <td>Interest expense</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.interestExpense)}</td>)}
                          </tr>
                          <tr className={lr("taxes", "")}>
                            <td>Taxes</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.taxes)}</td>)}
                          </tr>
                          <tr className={lr("netIncome", "")}>
                            <td>Net income</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.netIncome)}</td>)}
                          </tr>
                          <tr className={lr("capex", "")}>
                            <td>CapEx</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.capex)}</td>)}
                          </tr>
                          <tr className={lr("nwc", "")}>
                            <td>Change in NWC</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.nwcChange)}</td>)}
                          </tr>
                          <tr className={lr("fcf", "row-total")}>
                            <td>FCF for debt paydown</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.fcfForDebtPaydown)}</td>)}
                          </tr>
                          <tr className={lr("seniorBegin", "")}>
                            <td>Senior debt, beginning</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.seniorBeginBalance)}</td>)}
                          </tr>
                          <tr className={lr("amort", "")}>
                            <td>Mandatory amortization</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.mandatoryAmort)}</td>)}
                          </tr>
                          <tr className={lr("sweep", "")}>
                            <td>Cash sweep</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.cashSweep)}</td>)}
                          </tr>
                          <tr className={lr("seniorEnd", "row-section")}>
                            <td>Senior debt, ending</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.seniorEndBalance)}</td>)}
                          </tr>
                          <tr className={lr("subBalance", "")}>
                            <td>Sub debt balance</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.subEndBalance)}</td>)}
                          </tr>
                          <tr className={lr("cash", "row-section")}>
                            <td>Cash balance</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.cash)}</td>)}
                          </tr>
                          <tr className={lr("netDebt", "row-total")}>
                            <td>Net debt</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMoney(y.netDebt)}</td>)}
                          </tr>
                          <tr className={lr("leverage", "")}>
                            <td>Total debt / EBITDA</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMultiple(y.debtToEbitda)}</td>)}
                          </tr>
                          <tr className={lr("coverage", "")}>
                            <td>EBITDA / interest</td>
                            {liveLboComputed.years.map((y) => <td key={y.year} className="cell-num">{formatMultiple(y.interestCoverage)}</td>)}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["exit.exitEbitda", "exit.exitEV", "exit.exitNetDebt", "exit.exitEquity", "exit.proceeds", "exit.moic", "exit.irr"])}>
                    <div className="dcf-section-title">Exit & returns (Year {liveLboComputed.exit.year})</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <tbody>
                          <tr className={lr("exit.exitEbitda", "")}>
                            <td>Exit EBITDA</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.exit.exitEbitda)}</td>
                          </tr>
                          <tr className={lr("exit.exitEV", "row-section")}>
                            <td>Exit enterprise value</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.exit.exitEV)}</td>
                          </tr>
                          <tr className={lr("exit.exitNetDebt", "")}>
                            <td>Exit net debt</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.exit.exitNetDebt)}</td>
                          </tr>
                          <tr className={lr("exit.exitEquity", "row-total")}>
                            <td>Exit equity value</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.exit.exitEquityValue)}</td>
                          </tr>
                          <tr className={lr("exit.proceeds", "")}>
                            <td>Sponsor proceeds</td>
                            <td className="cell-num">{formatMoney(liveLboComputed.exit.sponsorProceeds)}</td>
                          </tr>
                          <tr className={lr("exit.moic", "row-total")}>
                            <td>MOIC</td>
                            <td className="cell-num dcf-price-highlight">
                              {liveLboComputed.valid
                                ? formatMultiple(liveLboComputed.returns.moic)
                                : <span className="dcf-error">n/a</span>}
                            </td>
                          </tr>
                          <tr className={lr("exit.irr", "row-total")}>
                            <td>IRR</td>
                            <td className="cell-num dcf-price-highlight">
                              {liveLboComputed.valid && liveLboComputed.returns.irr !== null
                                ? formatPct(liveLboComputed.returns.irr)
                                : <span className="dcf-error">n/a</span>}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["sensitivity"])}>
                    <div className="dcf-section-title">How the buyer's yearly return (IRR) changes</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th>Entry ↓ / Exit →</th>
                            {liveLboSensitivity.exitSteps.map((x, xi) => <th key={xi}>{formatMultiple(x, 1)}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {liveLboSensitivity.grid.map((row, ei) => (
                            <tr key={ei}>
                              <td>{formatMultiple(liveLboSensitivity.entrySteps[ei], 1)}</td>
                              {row.map((cell, xi) => (
                                <td key={xi} className="cell-num">
                                  {cell.error ? <span className="dcf-error">n/a</span> : formatPct(cell.irr)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <p className="dcf-note">
                    The AI picked the inputs, so check them. The math above is done by code, never by the AI.
                  </p>
                </div>
              )}

              {latestModel?.type === "unitEconomics" && ueFields && liveUeComputed && (
                <div className="dcf-panel" ref={uePanelRef} onBlur={() => restoreLastValid("ue", setUeFields)}>
                  <div className={lb(["in.companyName", "in.arpu", "in.grossMargin", "in.monthlyChurn", "in.cac", "in.monthlyDiscountRate", "in.projectionMonths"])}>
                    <div className="dcf-section-title">Assumptions</div>
                    <div className="dcf-assumptions-grid">
                      <label className={lr("in.companyName", "dcf-field dcf-field--wide")}>
                        <span>Company name</span>
                        <input
                          className="dcf-input dcf-input-text"
                          value={ueFields.companyName}
                          onChange={(e) => updateUeField("companyName", e.target.value)}
                        />
                      </label>
                      {[
                        ["arpu", "ARPU, monthly ($)"],
                        ["grossMargin", "Gross margin (%)"],
                        ["monthlyChurn", "Monthly churn (%)"],
                        ["cac", "CAC ($)"],
                        ["monthlyDiscountRate", "Monthly discount rate (%)"],
                        ["projectionMonths", "Projection months"],
                      ].map(([key, label]) => (
                        <label className={lr("in." + key, "dcf-field")} key={key}>
                          <span>{label}</span>
                          <input
                            className="dcf-input"
                            value={ueFields[key]}
                            onChange={(e) => updateUeField(key, e.target.value)}
                          />
                        </label>
                      ))}
                    </div>
                    {ueFields.notes && <p className="dcf-note">AI note: {ueFields.notes}</p>}
                  </div>

                  <div className={lb(["gp", "lifetime", "simpleLtv", "discountedLtv", "ltvCac", "payback"])}>
                    <div className="dcf-section-title">Summary</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <tbody>
                          <tr className={lr("gp", "")}>
                            <td>Gross profit / customer / month</td>
                            <td className="cell-num">{formatMoney(liveUeComputed.grossProfitPerMonth)}</td>
                          </tr>
                          <tr className={lr("lifetime", "")}>
                            <td>Average customer lifetime</td>
                            <td className="cell-num">
                              {liveUeComputed.avgLifetimeMonths !== null ? `${liveUeComputed.avgLifetimeMonths.toFixed(1)} mo` : "n/a"}
                            </td>
                          </tr>
                          <tr className={lr("simpleLtv", "row-section")}>
                            <td>Simple LTV</td>
                            <td className="cell-num">{formatMoney(liveUeComputed.simpleLTV)}</td>
                          </tr>
                          <tr className={lr("discountedLtv", "")}>
                            <td>Discounted LTV</td>
                            <td className="cell-num">{formatMoney(liveUeComputed.discountedLTV)}</td>
                          </tr>
                          <tr className={lr("ltvCac", "row-total")}>
                            <td>LTV / CAC</td>
                            <td className="cell-num dcf-price-highlight">
                              {liveUeComputed.ltvToCac !== null ? formatMultiple(liveUeComputed.ltvToCac) : <span className="dcf-error">n/a</span>}
                            </td>
                          </tr>
                          <tr className={lr("payback", "row-total")}>
                            <td>CAC payback</td>
                            <td className="cell-num dcf-price-highlight">
                              {liveUeComputed.cacPaybackMonths !== null
                                ? `${liveUeComputed.cacPaybackMonths.toFixed(1)} mo`
                                : <span className="dcf-error">not reached</span>}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["survival", "expectedGp", "cumulativeGp", "paybackReached"])}>
                    <div className="dcf-section-title">Monthly cohort (single customer)</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th></th>
                            {liveUeComputed.months.map((m) => <th key={m.month}>M{m.month}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          <tr className={lr("survival", "")}>
                            <td>Survival</td>
                            {liveUeComputed.months.map((m) => <td key={m.month} className="cell-num">{formatPct(m.survival, 1)}</td>)}
                          </tr>
                          <tr className={lr("expectedGp", "row-section")}>
                            <td>Expected gross profit</td>
                            {liveUeComputed.months.map((m) => <td key={m.month} className="cell-num">{formatMoney(m.expectedGrossProfit)}</td>)}
                          </tr>
                          <tr className={lr("cumulativeGp", "row-total")}>
                            <td>Cumulative gross profit</td>
                            {liveUeComputed.months.map((m) => <td key={m.month} className="cell-num">{formatMoney(m.cumulativeGrossProfit)}</td>)}
                          </tr>
                          <tr className={lr("paybackReached", "")}>
                            <td>Payback reached</td>
                            {liveUeComputed.months.map((m) => <td key={m.month} className="cell-num">{m.paybackReached ? "Yes" : ""}</td>)}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["sensitivity"])}>
                    <div className="dcf-section-title">How LTV / CAC changes</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th>Churn ↓ / CAC →</th>
                            {liveUeSensitivity.cacSteps.map((c, ci) => <th key={ci}>{formatMoney(c)}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {liveUeSensitivity.grid.map((row, ri) => (
                            <tr key={ri}>
                              <td>{formatPct(liveUeSensitivity.churnSteps[ri])}</td>
                              {row.map((cell, ci) => (
                                <td key={ci} className="cell-num">
                                  {cell.error ? <span className="dcf-error">n/a</span> : formatMultiple(cell.ltvToCac)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <p className="dcf-note">
                    The AI picked the inputs, so check them. The math above is done by code, never by the AI.
                  </p>
                </div>
              )}

              {latestModel?.type === "capTable" && capFields && liveCapComputed && liveCapPayoutTable && (
                <div className="dcf-panel" ref={capPanelRef} onBlur={() => restoreLastValid("cap", setCapFields)}>
                  <div className={lb(["block.company"])}>
                    <div className="dcf-section-title">Company</div>
                    <div className="dcf-assumptions-grid">
                      <label className="dcf-field dcf-field--wide">
                        <span>Company name</span>
                        <input
                          className="dcf-input dcf-input-text"
                          value={capFields.companyName}
                          onChange={(e) => updateCapField("companyName", e.target.value)}
                        />
                      </label>
                      <label className="dcf-field">
                        <span>Existing option pool shares</span>
                        <input
                          className="dcf-input"
                          value={capFields.optionPoolShares}
                          onChange={(e) => updateCapField("optionPoolShares", e.target.value)}
                        />
                      </label>
                    </div>
                  </div>

                  <div className={lb(["block.founders"])}>
                    <div className="dcf-section-title">Founders</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead><tr><th>Name</th><th>Shares</th><th></th></tr></thead>
                        <tbody>
                          {capFields.founders.map((f, i) => (
                            <tr key={i}>
                              <td className="dcf-cell-editable">
                                <input
                                  aria-label={`Founder ${i + 1} name`}
                                  className="dcf-input dcf-input-text dcf-input--cell"
                                  value={f.name}
                                  onChange={(e) => updateFounder(i, "name", e.target.value)}
                                />
                              </td>
                              <td className="cell-num dcf-cell-editable">
                                <input
                                  aria-label={`Founder ${i + 1} shares`}
                                  className="dcf-input dcf-input--cell"
                                  value={f.shares}
                                  onChange={(e) => updateFounder(i, "shares", e.target.value)}
                                />
                              </td>
                              <td><button className="panel-btn" onClick={() => removeFounder(i)}>Remove</button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="dcf-block-actions">
                      <button className="panel-btn" onClick={addFounder}>+ Add founder</button>
                    </div>
                  </div>

                  <div className={lb(["block.rounds"])}>
                    <div className="dcf-section-title">Rounds</div>
                    {capFields.rounds.map((r, i) => (
                      <div className="dcf-round-block" key={i}>
                        <div className="dcf-assumptions-grid">
                          <label className="dcf-field dcf-field--wide">
                            <span>Round name</span>
                            <input className="dcf-input dcf-input-text" value={r.name} onChange={(e) => updateRound(i, "name", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Pre-money ($)</span>
                            <input className="dcf-input" value={r.preMoney} onChange={(e) => updateRound(i, "preMoney", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Investment ($)</span>
                            <input className="dcf-input" value={r.investment} onChange={(e) => updateRound(i, "investment", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Target option pool (%)</span>
                            <input className="dcf-input" value={r.targetOptionPoolPct} onChange={(e) => updateRound(i, "targetOptionPoolPct", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Liquidation pref (x)</span>
                            <input className="dcf-input" value={r.liquidationPreference} onChange={(e) => updateRound(i, "liquidationPreference", e.target.value)} />
                          </label>
                        </div>
                        <div className="dcf-block-actions">
                          <button className="panel-btn" onClick={() => removeRound(i)}>Remove round</button>
                        </div>
                      </div>
                    ))}
                    <div className="dcf-block-actions">
                      <button className="panel-btn panel-btn--primary" onClick={addRound}>+ Add round</button>
                    </div>
                  </div>

                  <div className={lb(["block.safes"])}>
                    <div className="dcf-section-title">SAFEs (convert in the first priced round)</div>
                    {capFields.safes.map((s, i) => (
                      <div className="dcf-round-block" key={i}>
                        <div className="dcf-assumptions-grid">
                          <label className="dcf-field dcf-field--wide">
                            <span>SAFE name</span>
                            <input className="dcf-input dcf-input-text" value={s.name} onChange={(e) => updateSafe(i, "name", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Amount ($)</span>
                            <input className="dcf-input" value={s.amount} onChange={(e) => updateSafe(i, "amount", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Valuation cap ($)</span>
                            <input className="dcf-input" value={s.cap} onChange={(e) => updateSafe(i, "cap", e.target.value)} />
                          </label>
                          <label className="dcf-field">
                            <span>Discount (%)</span>
                            <input className="dcf-input" value={s.discount} onChange={(e) => updateSafe(i, "discount", e.target.value)} />
                          </label>
                        </div>
                        <div className="dcf-block-actions">
                          <button className="panel-btn" onClick={() => removeSafe(i)}>Remove SAFE</button>
                        </div>
                      </div>
                    ))}
                    <div className="dcf-block-actions">
                      <button className="panel-btn" onClick={addSafe}>+ Add SAFE</button>
                    </div>
                  </div>

                  <div className={lb(["block.final"])}>
                    <div className="dcf-section-title">Final cap table</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead><tr><th>Holder</th><th>Shares</th><th>Ownership %</th></tr></thead>
                        <tbody>
                          {liveCapComputed.finalOwnership.map((holder, hi) => (
                            <tr key={hi} className={holder.type === "founder" || holder.type === "pool" ? "row-section" : ""}>
                              <td>{holder.name}</td>
                              <td className="cell-num">{Math.round(holder.shares).toLocaleString("en-US")}</td>
                              <td className="cell-num">{formatPct(holder.pct)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className={lb(["block.payout"])}>
                    <div className="dcf-section-title">Exit payout table</div>
                    <div className="model-table-wrap">
                      <table className="model-table">
                        <thead>
                          <tr>
                            <th>Holder</th>
                            {liveCapPayoutTable.columns.map((col, ci) => <th key={ci}>{col.multiple}x</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {liveCapComputed.holders.map((holder, hi) => (
                            <tr key={hi}>
                              <td>{holder.name}</td>
                              {liveCapPayoutTable.columns.map((col, ci) => {
                                const p = col.payouts.find((x) => x.name === holder.name);
                                return <td key={ci} className="cell-num">{formatMoney(p ? p.payout : 0)}</td>;
                              })}
                            </tr>
                          ))}
                          <tr className="row-total">
                            <td>Exit value</td>
                            {liveCapPayoutTable.columns.map((col, ci) => <td key={ci} className="cell-num">{formatMoney(col.exitValue)}</td>)}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <p className="dcf-note">
                    The AI picked the inputs, so check them. The math above is done by code, never by the AI.
                    Round pricing and exit payouts use an iterative solver, since the option pool shuffle, SAFE conversion, and the
                    convert-vs-preference decision all depend on each other.
                  </p>
                </div>
              )}
            </div>
          </section>
        </main>
        <SiteFooter />
      </div>

      {/* First-visit popup explaining the two modes */}
      {showModesIntro && (
        <div className="modal-overlay" onClick={dismissModesIntro}>
          <DialogBox onClose={dismissModesIntro} className="modal modes-intro" labelledBy="modes-intro-title">
            <div className="modal-head">
              <span id="modes-intro-title">Two ways to use FinModel</span>
              <button className="modal-close" onClick={dismissModesIntro} aria-label="Close">×</button>
            </div>
            <div className="modal-body">
              {[MODES.build, MODES.learn].map((m) => (
                <div className="modes-intro-item" key={m.label}>
                  <div className="modes-intro-name">{m.label}</div>
                  <div className="modes-intro-tagline">{m.tagline}</div>
                  <p>{m.intro}</p>
                </div>
              ))}
              <p className="modal-hint">Switch any time with the Build / Learn toggle at the top.</p>
            </div>
            <div className="modal-foot">
              <button className="modal-btn modal-btn--go" onClick={dismissModesIntro} autoFocus>Got it</button>
            </div>
          </DialogBox>
        </div>
      )}

      {/* Edit Assumptions Modal */}
      {modal && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <DialogBox onClose={closeModal} className="modal" labelledBy="edit-assumptions-title">
            <div className="modal-head">
              <span id="edit-assumptions-title">Edit assumptions</span>
              <button className="modal-close" onClick={() => setModal(null)} aria-label="Close">×</button>
            </div>
            <div className="modal-body">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {modal.table.headers.map((h, hi) => <th key={hi}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {modal.table.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci}>
                            <input
                              className="cell-input"
                              aria-label={`${row[0] || `Row ${ri + 1}`}, ${modal.table.headers[ci] || `column ${ci + 1}`}`}
                              value={cell}
                              onChange={(e) => {
                                const t = JSON.parse(JSON.stringify(modal.table));
                                t.rows[ri][ci] = e.target.value;
                                setModal({ table: t });
                              }}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="modal-hint">Edit values above, then click Regenerate to recalculate the model with new inputs.</p>
            </div>
            <div className="modal-foot">
              <button className="modal-btn" onClick={() => setModal(null)}>Cancel</button>
              <button className="modal-btn modal-btn--go" onClick={regenerateWithEdits}>
                Regenerate ↗
              </button>
            </div>
          </DialogBox>
        </div>
      )}
    </>
  );
}

// A modal dialog box: focus stays inside, Escape closes it.
function DialogBox({ onClose, className, labelledBy, children }) {
  const ref = useRef(null);
  useDialogFocus(ref, onClose);
  return (
    <div ref={ref} className={className} role="dialog" aria-modal="true" aria-labelledby={labelledBy} onClick={(e) => e.stopPropagation()}>
      {children}
    </div>
  );
}
