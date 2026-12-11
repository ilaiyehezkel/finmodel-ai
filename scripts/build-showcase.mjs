// Writes app/components/landing/showcase.json: the real data behind the home
// page visuals (a football field and a DCF table for one company, and the
// largest companies' tickers). Signed-out visitors can't read market data,
// so the home page uses this snapshot, dated, instead of live queries.
//
//   npm run showcase            (default company: AAPL)
//   npm run showcase -- AAPL
//
// Assumptions are FinModel's history-based defaults (no AI). Every figure
// comes from SEC filings; the share price is the stored Finnhub price.

import { writeFileSync } from "node:fs";
import { createStore } from "../lib/market/store.js";
import { createSecClient } from "../lib/market/sec.js";
import { extractFinancials } from "../lib/market/xbrl.js";
import { loadCompany } from "../lib/valuation/data.js";
import { companyTraits, rowsFromPeriods } from "../lib/valuation/traits.js";
import { methodFit } from "../lib/valuation/fit.js";
import { applyPeerFit } from "../lib/valuation/peers.js";
import {
  runDcf, runComparison, runForwardPe, runCyclePe, runDdm, runTotalPayout, methodAvailability, dcfBase,
} from "../lib/valuation/compute.js";
import { defaultsFor } from "../lib/valuation/assumptions.js";
import { computeDCF, validateAssumptions } from "../lib/dcf.js";

const ticker = (process.argv[2] || "AAPL").toUpperCase();
const store = createStore({ url: process.env.NEXT_PUBLIC_SUPABASE_URL, secretKey: process.env.SUPABASE_SECRET_KEY });
const sec = createSecClient({ userAgent: process.env.SEC_USER_AGENT });

const c0 = await loadCompany(store.sb, ticker);
if (!c0) throw new Error(`No company ${ticker}`);
// Buyback figures straight from SEC XBRL, in case the weekly refresh hasn't stored them yet.
const ex = extractFinancials(await sec.companyFacts(c0.cik), { fiscalYearEnd: c0.fiscal_year_end, isFinancial: c0.is_financial });
const rows = rowsFromPeriods(ex.periods);
const fy = rows.fy.slice(-11);
const traits = { ...(c0.traits || {}), ...companyTraits({ fy, ttm: rows.ttm, isFinancial: c0.is_financial }) };
const c = { ...c0, traits, fy: c0.fy.map((r) => ({ ...r, ...(fy.find((x) => x.fiscal_year === r.fiscal_year) || {}) })) };
c.fit = applyPeerFit(methodFit(traits), c0.peerGroups);

const dcfPlan = defaultsFor("dcf", c);
const runs = [
  ["dcf", () => runDcf(c, dcfPlan)],
  ["pe", () => runComparison(c, "pe")],
  ["forward-pe", () => runForwardPe(c, dcfPlan)],
  ["cycle-pe", () => runCyclePe(c)],
  ["ev-ebitda", () => runComparison(c, "ev-ebitda")],
  ["ev-sales", () => runComparison(c, "ev-sales")],
  ["ddm", () => runDdm(c, defaultsFor("ddm", c))],
  ["total-payout", () => runTotalPayout(c, defaultsFor("total-payout", c))],
];
const field = [];
for (const [id, run] of runs) {
  if (!methodAvailability(c, id).ok) continue;
  const r = run();
  if (r.unavailable || !Number.isFinite(r.low)) continue;
  field.push({ method: id, methodName: r.methodName, low: r.low, base: r.base, high: r.high, fit: c.fit[id] ? { label: c.fit[id].label, reason: c.fit[id].reason } : null });
}

// The DCF table: five projected years, in $ billions.
const a = validateAssumptions({ ...dcfPlan.assumptions, ...dcfBase(c) });
const computed = computeDCF(a);
const b = (v) => Math.round((v / 1e9) * 10) / 10;
const dcfTable = {
  years: computed.years.map((y) => y.year),
  rows: [
    ["Revenue", computed.years.map((y) => b(y.revenue))],
    ["EBITDA", computed.years.map((y) => b(y.ebitda))],
    ["Taxes", computed.years.map((y) => b(y.taxes))],
    ["Capital spending", computed.years.map((y) => b(y.capex))],
    ["Free cash flow", computed.years.map((y) => b(y.ufcf))],
    ["Present value", computed.years.map((y) => b(y.pv))],
  ],
  assumptions: { growthY1: a.revenueGrowth[0], ebitdaMargin: a.ebitdaMargin, wacc: a.wacc, terminalGrowth: a.terminalGrowth },
  impliedSharePrice: computed.impliedSharePrice,
};

const { data: top } = await store.sb.from("company_metrics").select("market_cap, companies(ticker)").not("market_cap", "is", null)
  .order("market_cap", { ascending: false }).limit(40);
const tickers = (top || []).map((r) => (Array.isArray(r.companies) ? r.companies[0] : r.companies)?.ticker).filter(Boolean).slice(0, 36);

const out = {
  generatedAt: new Date().toISOString(),
  company: { ticker: c.ticker, name: c.name, sector: c.sector, industry: c.industry },
  financialsThrough: c.m.period_end,
  price: c.price,
  priceTime: c.priceTime,
  field,
  dcf: dcfTable,
  tickers,
};
writeFileSync(new URL("../app/components/landing/showcase.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
console.log(`${c.ticker}: ${field.length} methods, price ${c.price}, DCF ${computed.impliedSharePrice.toFixed(2)}, ${tickers.length} tickers`);
for (const f of field) console.log(`  ${f.methodName.padEnd(20)} ${f.low.toFixed(2)} / ${f.base.toFixed(2)} / ${f.high.toFixed(2)}  ${f.fit?.label ?? ""}`);
