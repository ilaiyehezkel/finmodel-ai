// Prints capital allocation and insider trades for tickers, from SEC data.
//   node --env-file=.env.local scripts/run-capital.mjs AAPL META [--rows=8]
// No AI. Parsed Form 4 filings are cached in guidance_excerpts.
import { adminClient } from "../lib/valuation/promiseStore.js";
import { loadCapital } from "../lib/valuation/capitalStore.js";

const args = process.argv.slice(2);
const tickers = args.filter((a) => !a.startsWith("--"));
const show = Number((args.find((a) => a.startsWith("--rows=")) || "--rows=8").slice(7));
const db = adminClient();
const money = (v) => (Number.isFinite(v) ? `$${(v / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })}M` : "—");

for (const t of tickers) {
  const { data: company } = await db.from("companies").select("cik, ticker, name").eq("ticker", t).maybeSingle();
  if (!company) { console.log(`${t}: not found`); continue; }
  const started = Date.now();
  const r = await loadCapital(company, { db });
  console.log(`\n════ ${t} · ${company.name} ════ (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  console.log(`  ${r.shares?.text || "No share count data."}`);
  if (r.splits.length) console.log(`  Splits detected: ${r.splits.map((s) => `×${+s.ratio.toFixed(3)}`).join(", ")}`);
  for (const y of r.years) {
    console.log(`  ${y.label}: diluted ${(y.dilutedShares / 1e6).toFixed(0)}M · buybacks ${money(y.buybackUsd)}${y.buybackShares ? ` (${(y.buybackShares / 1e6).toFixed(1)}M sh)` : ""} · SBC ${money(y.sbcUsd)}`);
    if (y.priceLine) console.log(`      ${y.priceLine}`);
  }
  console.log(`  Insiders (${r.form4Read} Form 4 filings${r.form4Capped ? ", capped" : ""}): ${r.insiders.text}`);
  for (const x of r.insiders.rows.slice(0, show)) {
    console.log(`    ${x.date} ${x.name} (${x.role}) ${x.kind} ${x.shares?.toLocaleString("en-US")} @ ${x.price ? `$${x.price.toFixed(2)}` : "—"} = ${money(x.value)}${x.plan ? " · 10b5-1 plan" : ""}${x.tax ? " · to cover taxes" : ""}`);
  }
}
