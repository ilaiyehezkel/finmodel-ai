// Writes app/demo/snapshot/AAPL.json, COST.json and MSFT.json: everything
// the public demo (/demo) shows. The page reads only these files, so it
// makes no request and can't load another company.
//
//   npm run demo:snapshot                    save the numbers and print them
//   npm run demo:snapshot -- --print         only print them
//   npm run demo:snapshot -- --placeholder   back to "being prepared"
//
// Run it after a data update. It only reads the database (readOnlyFetch
// refuses anything else), uses closing prices already saved from Narwhal
// (it can't buy one: open the company in FinModel first if the close is
// old), and makes no AI call. Moat evidence and the promise tracker are the
// saved results; when one is missing, the page says it isn't in the demo.
// Figures not in the database come from the SEC (free).

import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { createNarwhalDbStore } from "../lib/market/narwhalStore.js";
import { correctClass } from "../lib/market/companyClass.js";
import { loadCompany } from "../lib/valuation/data.js";
import { runDefault } from "../lib/valuation/runChecks.js";
import { latestTenK, readMoatRow, loadNumbers, evidenceStale } from "../lib/valuation/moatStore.js";
import { readCachedResult } from "../lib/valuation/promiseStore.js";
import { loadCapital } from "../lib/valuation/capitalStore.js";
import { money, price } from "../lib/valuation/wording.js";
import { DEMO_COMPANIES } from "../lib/valuation/demoCompanies.js";
import { readOnlyFetch, savedPricesOnly, dcfPart, moatPart, managementPart, reportLinks, keyFigures, snapshotProblems, placeholder } from "../lib/valuation/demoSnapshot.js";

const save = (ticker, data) => writeFileSync(new URL(`../app/demo/snapshot/${ticker}.json`, import.meta.url), `${JSON.stringify(data, null, 1)}\n`);

if (process.argv.includes("--placeholder")) {
  for (const { ticker } of DEMO_COMPANIES) save(ticker, placeholder(ticker));
  console.log("The demo now says its numbers are being prepared.");
  process.exit(0);
}

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: readOnlyFetch() },
});
const prices = savedPricesOnly(createNarwhalDbStore(db));
const today = new Date().toISOString().slice(0, 10);
const read = async (query) => { const { data, error } = await query; if (error) throw new Error(error.message); return data; };

async function snapshot(ticker) {
  const notes = [];
  const co = correctClass(await read(db.from("companies").select("cik, ticker, name, industry, sector, sic, is_financial").eq("ticker", ticker).single()));
  const c = await loadCompany(db, ticker, { prices });
  if (!(c?.price > 0)) throw new Error(`${ticker}: no saved closing price. Open the company in FinModel once, then run this again.`);
  const dcf = runDefault(c, "dcf");
  if (dcf.unavailable) notes.push(`DCF not shown: ${dcf.reason}`);

  const [tenK, row, tracker, reports] = await Promise.all([
    latestTenK(db, co.cik), readMoatRow(db, co.cik), readCachedResult(co.cik, { db }),
    read(db.from("filings").select("form, filed, report_date, accession").eq("cik", co.cik).in("form", ["10-K", "10-Q"]).order("filed", { ascending: false }).limit(8)),
  ]);
  // Saved numbers, or worked out now (loadNumbers' own save is refused).
  const numbers = await loadNumbers(co, { reader: db, db, tenK, row });
  if (!row?.evidence) notes.push("MISSING: moat evidence isn't stored (the page says it isn't in the demo)");
  else if (!row.evidence.summary) notes.push("moat evidence is from an older version, without the written summary (short notes are shown)");
  if (row?.evidence && evidenceStale(row, tenK)) notes.push("moat evidence is marked for a refresh");
  if (!tracker) notes.push("MISSING: the promise tracker result isn't stored (the page says it isn't in the demo)");
  else if (reports[0] && tracker.latestAccession !== reports[0].accession && reports[0].filed > tracker.lastFiled) notes.push(`tracker is older than the latest ${reports[0].form}, filed ${reports[0].filed}`);
  const capital = await loadCapital({ cik: co.cik, ticker }, { db, reader: null }).catch((e) => { notes.push(`MISSING: cash and insiders (${e.message})`); return null; });

  const figures = keyFigures(c, dcf);
  const data = {
    ready: true, ticker, name: c.name, sector: c.sector, industry: c.industry,
    price: c.price, priceSource: c.priceSource,
    dates: { snapshotDate: today, priceDate: c.priceDate, balanceSheetDate: c.m.balance_sheet_date, financialsThrough: c.m.period_end },
    figures, reports: reportLinks(co.cik, reports),
    dcf: dcfPart(c, dcf), moat: moatPart(c, numbers, row?.evidence), management: managementPart(c, tracker, capital),
  };
  const problems = snapshotProblems(data);
  if (problems.length) throw new Error(`${ticker}: ${problems.join("; ")}`);

  console.log(`\n${c.name} (${ticker})`);
  console.log(`  DCF low / base / high   ${dcf.unavailable ? "not shown" : [dcf.low, dcf.base, dcf.high].map(price).join(" / ")}`);
  console.log(`  Closing price           ${price(c.price)} on ${c.priceDate}`);
  console.log(`  Debt                    ${money(figures.debt)} (balance sheet ${c.m.balance_sheet_date}${figures.financeLeases ? `; includes finance leases of ${money(figures.financeLeases.value)} as of ${figures.financeLeases.asOf}` : ""})`);
  console.log(`  Cash and investments    ${money(figures.cash)}`);
  console.log(`  Shares                  ${Math.round(figures.shares).toLocaleString("en-US")}`);
  console.log(`  12-month free cash flow ${money(figures.freeCashFlow)} (to ${c.m.period_end})`);
  const age = Math.round((Date.parse(today) - Date.parse(c.priceDate)) / 86400000);
  if (age > 4) notes.push(`the saved close is ${age} days old: open ${ticker} in FinModel to update it, then run this again`);
  for (const n of notes) console.log(`  Note: ${n}`);
  return data;
}

// All three are worked out before any file is written.
const out = [];
for (const { ticker } of DEMO_COMPANIES) out.push(await snapshot(ticker));
if (process.argv.includes("--print")) console.log("\nNothing saved (--print).");
else {
  for (const s of out) save(s.ticker, s);
  console.log(`\nSaved ${out.length} files in app/demo/snapshot.`);
}
