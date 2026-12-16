// Runs the Moat page for a few companies from the command line.
//
//   node --env-file=.env.local scripts/run-moat.mjs KO MSFT [--json=dir] [--numbers-only] [--yes]
//
// Prints the numbers (code only), then estimates the AI cost of reading
// filings not yet cached. Above $1 it prints the estimate and stops unless
// --yes is given. Then reads the filings and prints evidence counts per moat
// type with one example each side, and the total AI cost.

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { adminClient, latestTenK, readMoatRow, loadNumbers, estimateEvidence, runEvidence } from "../lib/valuation/moatStore.js";
import { setRunCap } from "../lib/ai/runCap.js";
import { headlineFacts, fmt } from "../lib/valuation/moat.js";
import { byType } from "../lib/valuation/moatEvidence.js";
import { MOAT_TYPES } from "../lib/valuation/moatContent.js";

const args = process.argv.slice(2);
const tickers = args.filter((a) => !a.startsWith("--")).map((t) => t.toUpperCase());
const opt = (k) => args.find((a) => a.startsWith(`--${k}`));
const jsonDir = opt("json=")?.split("=")[1];
const LIMIT_USD = 1;
const db = adminClient();
if (!db) throw new Error("Supabase isn't configured.");
const log = (...a) => console.log(...a);
const p1 = (v) => (typeof v === "number" && Number.isFinite(v) ? fmt.pct1(v) : "—");

const companies = [];
for (const t of tickers) {
  const { data: co } = await db.from("companies").select("cik, ticker, name, industry, sector, is_financial").eq("ticker", t).maybeSingle();
  if (!co) { log(`${t}: not found`); continue; }
  companies.push(co);
}

for (const co of companies) {
  const tenK = await latestTenK(db, co.cik);
  const n = await loadNumbers(co, { reader: db, db, tenK, row: await readMoatRow(db, co.cik) });
  co.numbers = n;
  log(`\n════ ${co.ticker} · ${co.name} ════`);
  log(`Latest 10-K: ${tenK?.accession} filed ${tenK?.filed}`);
  const fin = n.isFinancial;
  log(`${fin ? "Cost of equity" : "Cost of capital"} used: ${p1(n.hurdle?.value)} — ${n.hurdle?.reason}`);
  log(fin ? "Year | Net income | Avg equity | ROE" : "Year | NOPAT | Invested capital (avg) | ROIC | tax");
  for (const y of n.returns.years) {
    log(fin
      ? `  ${y.fiscalYear} | ${fmt.money(y.netIncome)} | ${fmt.money(y.avgEquity)} | ${y.roe != null ? p1(y.roe) : `not shown (${y.unreliable})`}`
      : `  ${y.fiscalYear} | ${fmt.money(y.nopat)} | ${fmt.money(y.investedCapital)} | ${y.roic != null ? p1(y.roic) : `not shown (${y.unreliable})`} | ${fmt.pct0(y.taxRate)}${y.taxSource === "fallback" ? "*" : ""} | lease interest ${fmt.money(y.leaseInterest)}${y.note ? ` | ${y.note}` : ""}`);
  }
  const s = n.returns.summary;
  if (s) log(`Years above: ${s.beat} of ${s.usable} (avg spread ${p1(s.avgSpread)})`);
  log(`Peers: ${n.peers.group?.level} ${n.peers.group?.name}; gross median ${p1(n.peers.gross?.median)} (${n.peers.gross?.n || 0}), operating median ${p1(n.peers.operating?.median)} (${n.peers.operating?.n || 0})`);
  log(`  operating-margin peers: ${(n.peers.operating?.peers || []).map((p) => p.ticker).join(", ")}`);
  if (n.peers.gross) log(`  gross-margin peers: ${n.peers.gross.peers.map((p) => p.ticker).join(", ")}`);
  log(`Gross margin definition: revenue − ${n.margins.grossTag || "(stored gross profit)"}; years recalculated: ${n.margins.grossFixes?.map((f) => `${f.fiscalYear} ${p1(f.stored)}→${p1(f.used)}`).join(", ") || "none"}`);
  log(`Lease interest rate (pre-tax cost of debt): ${p1(n.leaseDebtCost)}`);
  log("Margins (gross | operating):");
  log("  " + n.margins.years.map((m) => `${m.fiscalYear} ${p1(m.gross)} | ${p1(m.operating)}`).join("; "));
  log(`Pricing: ${n.pricing.available ? n.pricing.text : n.pricing.why}`);
  log(`Reinvestment: capex ${p1(n.reinvestment.capexAvg5)} of revenue, R&D ${p1(n.reinvestment.rndAvg5)} (5-year averages)`);
  for (const x of n.notes) log(`Note: ${x.text}`);
  log("Headline facts:");
  for (const f of headlineFacts(n)) log(`  • ${f}`);
}
if (opt("numbers-only")) process.exit(0);

// ── Evidence: estimate first ──
let estimate = 0;
for (const co of companies) {
  const e = await estimateEvidence(co, { db });
  co.estimate = e;
  estimate += e.usd;
}
log(`\nEstimated AI cost for filings not yet read: $${estimate.toFixed(2)} (${companies.map((c) => `${c.ticker} $${c.estimate.usd.toFixed(2)}`).join(", ")})`);
if (estimate > LIMIT_USD && !opt("yes")) {
  log(`That's over $${LIMIT_USD}. Stopping. Run again with --yes to go ahead.`);
  process.exit(2);
}
const cap = setRunCap(estimate);
log(`Hard stop for this run: $${cap.toFixed(2)} of AI spend (--max-spend=N to change).`);

let total = 0;
for (const co of companies) {
  log(`\n════ ${co.ticker} evidence ════`);
  let r;
  try { r = await runEvidence(co, { db, log: (m) => log(`  · ${m}`) }); } catch (err) { if (err.code === "ai_run_cap") { log(`  ✗ ${err.message}`); process.exitCode = 1; break; } throw err; }
  total += r.cost?.usd || 0;
  log(`  AI cost: $${(r.cost?.usd || 0).toFixed(4)}`);
  const g = byType(r.items);
  for (const t of MOAT_TYPES) {
    const x = g[t.id];
    log(`  ${t.name}: ${x.for.length} for, ${x.against.length} against`);
    if (x.for[0]) log(`    for: “${x.for[0].quote}” (${x.for[0].section}, FY${x.for[0].fiscalYear} 10-K${x.for[0].change ? `, ${x.for[0].change}` : ""})`);
    if (x.against[0]) log(`    against: “${x.against[0].quote}” (${x.against[0].section}, FY${x.against[0].fiscalYear} 10-K${x.against[0].change ? `, ${x.against[0].change}` : ""})`);
  }
  if (jsonDir) {
    mkdirSync(jsonDir, { recursive: true });
    writeFileSync(join(jsonDir, `${co.ticker}.json`), JSON.stringify({ numbers: co.numbers, evidence: r }, null, 1));
  }
}
log(`\nTotal AI cost: $${total.toFixed(4)}`);
