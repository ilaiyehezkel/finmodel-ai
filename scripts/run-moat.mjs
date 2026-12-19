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
import { headlineFacts, fmt, capPct, exMeaningless, NOT_MEANINGFUL } from "../lib/valuation/moat.js";
import { discountRates } from "../lib/valuation/discountRates.js";
import { secGetter } from "../lib/valuation/promiseStore.js";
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
  if (co) { companies.push(co); continue; }
  // Not in our database: find it at the SEC and read its 10-K only (the
  // numbers need our stored financials).
  const list = await secGetter(process.env.SEC_USER_AGENT)("https://www.sec.gov/files/company_tickers.json");
  const hit = Object.values(list || {}).find((x) => x.ticker === t);
  if (!hit) { log(`${t}: not found`); continue; }
  log(`${t}: not in our database; found at the SEC (CIK ${hit.cik_str}). Reading its 10-K only.`);
  companies.push({ cik: hit.cik_str, ticker: t, name: hit.title, industry: "Capital Markets", is_financial: false, notInDb: true });
}

for (const co of companies) {
  if (co.notInDb) {
    const r = discountRates({ ...co, m: {} });
    log(`\n════ ${co.ticker} · ${co.name} ════`);
    log(`Cost of capital used: ${p1(r.wacc)}: ${r.reasons.wacc}`);
    log("(Not in our database, so there are no stored financials: no return on capital, margins or headline facts.)");
    continue;
  }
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
  log("Return on capital, with goodwill | without goodwill and acquired intangibles:");
  for (const y of n.returns.years) log(`  ${y.fiscalYear}: ${p1(fin ? y.roe : y.roic)} | ${exMeaningless(y, fin ? "roeExGoodwill" : "roicExGoodwill") ? "not meaningful" : capPct(fin ? y.roeExGoodwill : y.roicExGoodwill)}`);
  if (n.returns.years.some((y) => exMeaningless(y, fin ? "roeExGoodwill" : "roicExGoodwill"))) log(`  (not meaningful: ${NOT_MEANINGFUL})`);
  if (n.clearing) log(`Clearing money held for members (left out of cash and capital): ${fmt.money(n.clearing.held)}; own cash ${fmt.money(n.clearing.own)}`);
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
  try { r = await runEvidence(co, { db, save: !co.notInDb, log: (m) => log(`  · ${m}`) }); } catch (err) { if (err.code === "ai_run_cap") { log(`  ✗ ${err.message}`); process.exitCode = 1; break; } throw err; }
  total += r.cost?.usd || 0;
  log(`  AI cost: $${(r.cost?.usd || 0).toFixed(4)}`);
  const sm = r.summary;
  const byId = new Map(r.items.map((it) => [it.id, it]));
  const cite = (ids) => ids.map((id) => `${id}: “${byId.get(id).quote}”`).join("\n        ");
  if (!sm) log("  (no summary)");
  else {
    log("  Where an advantage could come from:");
    const parts = (x) => (x.parts?.length ? `\n        [touches ${x.parts.map((q) => `${q.name} ${Math.round(q.share * 100)}%`).join(", ")}; reach ${x.reach}; weight ${x.weight.toFixed(2)}]` : `\n        [${x.named === false ? "names no part of the business; ranked last; " : ""}reach ${x.reach}; weight ${x.weight?.toFixed(2)}]`);
    for (const a of sm.advantages) for (const x of a.sentences) log(`    ${MOAT_TYPES.find((t) => t.id === a.type).name}: ${x.text}${x.coverage ? ` (from the ${x.coverage} segment's own summary)` : ""}${parts(x)}\n        ${cite(x.quotes)}`);
    log("  What could weaken it:");
    for (const x of sm.threats) log(`    ${x.text}${parts(x)}\n        ${cite(x.quotes)}`);
    for (const w of sm.rewritten || []) log(`  Grounding: “${w.before}” claimed ${w.problems.join(", ")} → ${w.after ? `rewritten: “${w.after}”` : "dropped"}`);
    if (sm.ungrounded?.length) log(`  Still not backed by its quotes after the rewrite, dropped: ${sm.ungrounded.map((u) => `“${u.text}” (${u.problems.join(", ")})`).join("; ")}`);
    if (sm.covered?.length) log(`  Segments added by their own summary call: ${sm.covered.join(", ")}`);
    log(`  No clear sign of: ${sm.noSign.map((id) => MOAT_TYPES.find((t) => t.id === id).name).join(", ") || "(none)"}`);
    log(`  Generic competition statements left out: ${sm.generic.length}; sentences dropped by the checks: ${sm.dropped}; dropped as too small a part of revenue: ${sm.small ?? 0}`);
    if (r.segments) log(`  Revenue breakdown used (${r.segments.basis === "net" ? "revenue less transaction-based expenses" : "revenue"}): ${[...(r.segments.segments.length >= 2 ? r.segments.segments : []), ...r.segments.products.slice(0, 8)].map((x) => `${x.name} ${Math.round(x.share * 100)}%`).join("; ")}`);
    else log("  Revenue breakdown: not tagged in the 10-K");
  }
  if (jsonDir) {
    mkdirSync(jsonDir, { recursive: true });
    writeFileSync(join(jsonDir, `${co.ticker}.json`), JSON.stringify({ numbers: co.numbers, evidence: r }, null, 1));
  }
}
log(`\nTotal AI cost: $${total.toFixed(4)}`);
