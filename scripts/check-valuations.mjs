// Runs every valuation method on default assumptions (no AI, free) for a list
// of companies, with every red flag (lib/valuation/checks.js), and prints a
// report. Nothing is shown to users.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/check-valuations.mjs [--tickers COST,KO] [--sec] [--log] [--json out.json] [--fetch-prices]
//
// --tickers   default: the verified test set (lib/valuation/goldenSet.json) plus KO, MSFT, MA
// --sec       fill columns the database doesn't have yet (dividends payable,
//             10-K cover shares; migration 20261226000000) from SEC company
//             facts, with the pipeline's own extraction code
// --log       write the flags to valuation_flags (/admin/status)
// --fetch-prices  let Narwhal fetch missing closes (costs credit); default: saved closes only
//
// financials.dev answers are saved in second_source_snapshots when that table
// exists, else in .cache/second-source.json (git-ignored), so a rerun spends
// no calls. Keys are read from the environment and never printed.

import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { adminClient } from "../lib/valuation/promiseStore.js";
import { loadUnlessHeld } from "../lib/market/held.js";
import { loadCompany, attachChecks } from "../lib/valuation/data.js";
import { createPriceService, createNarwhalClient } from "../lib/market/narwhal.js";
import { createNarwhalDbStore } from "../lib/market/narwhalStore.js";
import { createSecondSource, createSnapshotStore, createFinancialsDevClient } from "../lib/market/financialsDev.js";
import { createSecClient } from "../lib/market/sec.js";
import { extractFinancials, latestAnnualCoverShares } from "../lib/market/xbrl.js";
import { checkCompany } from "../lib/valuation/runChecks.js";
import { logFlags } from "../lib/valuation/flagStore.js";
import { cashOwed } from "../lib/valuation/basics.js";

const { values: opts } = parseArgs({ options: {
  tickers: { type: "string" }, sec: { type: "boolean", default: false }, log: { type: "boolean", default: false },
  json: { type: "string" }, "fetch-prices": { type: "boolean", default: false },
} });

const golden = JSON.parse(readFileSync(new URL("../lib/valuation/goldenSet.json", import.meta.url), "utf8"));
const tickers = opts.tickers ? opts.tickers.split(",").map((t) => t.trim().toUpperCase()) : [...golden.companies.map((c) => c.ticker), "KO", "MSFT", "MA"];

const db = adminClient();
if (!db) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set.");

// Narwhal: saved closes only unless --fetch-prices.
const narwhalStore = createNarwhalDbStore(db);
const prices = createPriceService({
  client: createNarwhalClient({ apiKey: process.env.NARWHAL_API_KEY || "none" }),
  store: opts["fetch-prices"] ? narwhalStore : { ...narwhalStore, reserve: async () => false, settle: async () => {} },
});

// Second source: the database table, or a local file until the migration is applied.
const dbSnapshots = createSnapshotStore(db);
const tableReady = !(await dbSnapshots.read(0, "ttm", "probe")).unavailable;
const cacheFile = new URL("../.cache/second-source.json", import.meta.url);
function fileSnapshots() {
  const load = () => (existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {});
  return {
    async read(cik, kind, key) { return { row: load()[`${cik}|${kind}|${key}`] || null }; },
    async save(row) {
      const all = load();
      all[`${row.cik}|${row.kind}|${row.filing_key}`] = row;
      mkdirSync(new URL("../.cache/", import.meta.url), { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(all, null, 1));
    },
    async callsToday(now = new Date()) {
      const day = new Date(now).toISOString().slice(0, 10);
      return Object.values(load()).filter((r) => String(r.fetched_at).startsWith(day)).length;
    },
  };
}
const second = createSecondSource({
  client: createFinancialsDevClient({ apiKey: process.env.FINANCIALS_DEV_API_KEY }),
  store: tableReady ? dbSnapshots : fileSnapshots(),
});
const sec = opts.sec ? createSecClient({ userAgent: process.env.SEC_USER_AGENT }) : null;

const fmt = (v) => (Number.isFinite(v) ? `$${v.toFixed(2)}` : "—");
const report = [];
console.log(`Second source store: ${tableReady ? "second_source_snapshots" : ".cache/second-source.json (migration not applied)"}`);
for (const t of tickers) {
  const { company: c, held } = await loadUnlessHeld(() => loadCompany(db, t, { prices }));
  if (held) { console.log(`\n${t}: skipped, hidden. ${held}`); report.push({ ticker: t, held: true }); continue; }
  if (!c) { console.log(`\n${t}: not in the database`); report.push({ ticker: t, missing: true }); continue; }
  const filled = [];
  if (sec && (!("dividends_payable" in c.m) || !c.shares10k)) {
    const cf = await sec.companyFacts(c.cik);
    const ex = extractFinancials(cf, { fiscalYearEnd: c.fiscal_year_end, isFinancial: c.is_financial, industry: c.industry, sic: c.sic });
    if (!("dividends_payable" in c.m)) {
      const bs = ex.balanceSheet;
      c.m.dividends_payable = bs && bs.date === c.m.balance_sheet_date ? bs.dividends_payable?.value ?? null : null;
      filled.push(`dividends payable ${c.m.dividends_payable ?? "none reported"}${bs && bs.date !== c.m.balance_sheet_date ? ` (SEC balance sheet ${bs.date} ≠ stored ${c.m.balance_sheet_date})` : ""}`);
    }
    if (!c.shares10k) {
      const { data: row } = await db.from("companies").select("last_10k_filed").eq("cik", c.cik).single();
      const k = latestAnnualCoverShares(cf, { latest10kFiled: row?.last_10k_filed ?? null });
      c.shares10k = k ? { shares: k.value, asOf: k.asOf, accn: k.accn } : null;
      filled.push(`10-K cover shares ${k?.value ?? "none"}${k ? ` (${k.asOf})` : ""}`);
    }
  }
  await attachChecks(c, second);
  const { results, flags } = checkCompany(c);
  const owed = cashOwed(c);
  console.log(`\n${c.ticker} ${c.name}: close ${fmt(c.price)} on ${c.priceDate ?? "—"} · second source ${c.secondSource.ttm}/${c.secondSource.dividends}${filled.length ? ` · from SEC: ${filled.join("; ")}` : ""}`);
  if (owed.total > 0) for (const p of owed.parts) console.log(`  cash owed: ${p.label}: $${(p.amount / 1e9).toFixed(2)}B`);
  for (const r of results) {
    const line = r.unavailable ? `unavailable: ${String(r.reason).slice(0, 110)}` : `${fmt(r.low)} / ${fmt(r.base)} / ${fmt(r.high)}${r.base && c.price ? `  (base ${Math.round((r.base / c.price) * 100)}% of price)` : ""}`;
    console.log(`  ${r.method.padEnd(13)} ${line}`);
  }
  for (const f of flags) console.log(`  FLAG ${f.severity.padEnd(4)} ${(f.method || "data").padEnd(13)} ${f.code}: ${f.message}`);
  if (opts.log) {
    const res = await logFlags(db, c, flags);
    if (res.error) console.log(`  (flags not logged: ${res.error})`);
  }
  report.push({
    ticker: c.ticker, price: c.price, priceDate: c.priceDate, secondSource: c.secondSource, filled, owed,
    results: results.map((r) => ({ method: r.method, unavailable: !!r.unavailable, reason: r.unavailable ? r.reason : undefined, low: r.low, base: r.base, high: r.high })),
    flags: flags.map(({ method, code, severity, message, details }) => ({ method, code, severity, message, details })),
  });
}
if (opts.json) writeFileSync(opts.json, JSON.stringify(report, null, 1));
const all = report.flatMap((r) => (r.flags || []).map((f) => ({ ...f, ticker: r.ticker })));
console.log(`\n${report.length} companies, ${all.length} flags (${all.filter((f) => f.severity === "hide").length} hide a method).`);
