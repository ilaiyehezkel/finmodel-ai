// Builds FinModel's snapshot of Aswath Damodaran's US industry data, used for
// default discount rates (lib/valuation/discountRates.js).
//
// Damodaran updates these tables once a year, in the first weeks of January.
// To refresh: download the four spreadsheets below into an empty folder, then
//   node scripts/fetch-damodaran.mjs <folder>
// and commit the two JSON files it writes. Nothing here uses market prices
// from Finnhub; every number comes from Damodaran's published tables.
//
// Source pages (free to use; Damodaran asks only, optionally, for acknowledgement):
//   https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datacurrent.html
//   https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datahistory.html#rules

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx-js-style");

const BASE = "https://pages.stern.nyu.edu/~adamodar";
export const FILES = {
  wacc: `${BASE}/pc/datasets/wacc.xls`,
  vebitda: `${BASE}/pc/datasets/vebitda.xls`,
  indname: `${BASE}/pc/datasets/indname.xls`,
};

const dir = process.argv[2];
if (!dir) {
  console.error("Usage: node scripts/fetch-damodaran.mjs <folder with wacc.xls, vebitda.xls, indname.xls>");
  process.exit(1);
}

const sheetRows = (file, sheet) => {
  const wb = XLSX.read(readFileSync(path.join(dir, file)), { type: "buffer" });
  const ws = wb.Sheets[sheet];
  if (!ws) throw new Error(`${file}: no sheet "${sheet}"`);
  return XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false });
};
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const excelDate = (serial) => new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);

// ── Cost of capital by industry ──
const wacc = sheetRows("wacc.xls", "Industry Averages");
const label = (text) => wacc.find((r) => typeof r[0] === "string" && r[0].startsWith(text));
const updated = excelDate(label("Date updated:")[1]);
const riskFree = num(label("Long Term Treasury bond rate")[3]);
const equityRiskPremium = num(label("Risk Premium to Use for Equity")[3]);
if (!(riskFree > 0 && riskFree < 0.1) || !(equityRiskPremium > 0 && equityRiskPremium < 0.1)) throw new Error("wacc.xls: risk-free rate or equity risk premium not found");

const head = wacc.findIndex((r) => r[0] === "Industry Name");
const cols = wacc[head];
const col = (name) => {
  const i = cols.findIndex((c) => String(c).trim() === name);
  if (i < 0) throw new Error(`wacc.xls: no column "${name}"`);
  return i;
};
const C = {
  firms: col("Number of Firms"), beta: col("Beta"), costOfEquity: col("Cost of Equity"), equityWeight: col("E/(D+E)"),
  costOfDebt: col("Cost of Debt"), taxRate: col("Tax Rate"), debtWeight: col("D/(D+E)"), costOfCapital: col("Cost of Capital"),
};
// Industries, plus his two US market averages ("Total Market" and "Total
// Market (without financials)") kept separately for small groups.
const industries = {};
const market = {};
for (const r of wacc.slice(head + 1)) {
  const name = typeof r[0] === "string" ? r[0].trim() : "";
  if (!name) continue;
  const row = Object.fromEntries(Object.entries(C).map(([k, i]) => [k, num(r[i])]));
  if (!(row.costOfEquity > 0) || !(row.costOfCapital > 0)) continue;
  if (name.startsWith("Total Market")) market[name] = row;
  else industries[name] = row;
}
if (!market["Total Market"] || !market["Total Market (without financials)"]) throw new Error("wacc.xls: market average rows not found");

// ── EV/EBITDA by industry (to estimate a company's debt share from SEC figures) ──
const veb = sheetRows("vebitda.xls", "Industry Averages");
const vhead = veb.findIndex((r) => r[0] === "Industry Name");
// The first EV/EBITDA column is for companies with positive EBITDA.
const evCol = veb[vhead].findIndex((c) => String(c).trim() === "EV/EBITDA");
for (const r of veb.slice(vhead + 1)) {
  const name = typeof r[0] === "string" ? r[0].trim() : "";
  const target = industries[name] || market[name];
  if (target && num(r[evCol]) > 0) target.evEbitda = num(r[evCol]);
}

// ── Which industry each US-listed company is in ──
const ind = sheetRows("indname.xls", "By industry");
const ih = ind[0];
const at = (name) => ih.indexOf(name);
const [iTicker, iIndustry, iCountry] = [at("Exchange:Ticker"), at("Industry Group"), at("Country")];
const tickers = {};
for (const r of ind.slice(1)) {
  if (r[iCountry] !== "United States") continue;
  const [exchange, ticker] = String(r[iTicker] || "").split(":");
  if (!/^(NYSE|Nasdaq)/i.test(exchange || "") || !ticker) continue;
  const industry = String(r[iIndustry] || "").trim();
  if (!industries[industry]) continue;
  tickers[ticker.trim().toUpperCase().replace(/\./g, "-")] = industry;
}

const month = new Date(`${updated}T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const snapshot = {
  source: {
    author: "Aswath Damodaran",
    title: "Cost of Equity and Capital (US)",
    updated, label: month,
    page: `${BASE}/New_Home_Page/datafile/wacc.html`,
    dataPage: `${BASE}/New_Home_Page/datacurrent.html`,
    usageRules: `${BASE}/New_Home_Page/datahistory.html#rules`,
    files: FILES,
  },
  riskFree, equityRiskPremium,
  // Damodaran's after-tax cost of debt uses the 25% US marginal tax rate
  // (wacc.xls: "use the marginal tax rate for cost of debt? Yes").
  marginalTax: 0.25,
  market,
  industries,
};
const stamp = updated.slice(0, 7);
const out = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "lib", "valuation", "damodaran");
writeFileSync(path.join(out, `us-${stamp}.json`), JSON.stringify(snapshot, null, 1) + "\n");
writeFileSync(path.join(out, `us-tickers-${stamp}.json`), JSON.stringify({ updated, tickers }) + "\n");
console.log(`Wrote ${Object.keys(industries).length} industries and ${Object.keys(tickers).length} US tickers (${month}).`);
