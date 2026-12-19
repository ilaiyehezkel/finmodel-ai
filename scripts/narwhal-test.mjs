// Opens companies the way the public pages do (lib/valuation/data.js with
// Narwhal API prices) and reports the credit each one used. Prices and the
// usage ledger are kept in memory (not the database), so this works before
// the narwhal_prices migration is applied and saves nothing. The hard stop
// applies as in production: $9.50 a month and a $0.50 balance floor (the
// balance comes from Narwhal's X-Narwhal-Balance header).
//
//   node --env-file=.env.local scripts/narwhal-test.mjs --dry-run      (counts prices, calls nothing)
//   node --env-file=.env.local scripts/narwhal-test.mjs                (real Narwhal calls)
//   … -- AAPL MSFT                                                     (other companies)
//   --cache=FILE   keep the in-memory prices in FILE between runs, so a rerun
//                  doesn't buy them again (the usage ledger starts at zero)
//
// Keys come from the environment and are never printed.

import { createStore } from "../lib/market/store.js";
import { createNarwhalClient, createPriceService, createMemoryStore, usageMonth, PRICE_COST_MICRO } from "../lib/market/narwhal.js";
import { loadCompany, loadPeers } from "../lib/valuation/data.js";

const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const DEFAULT = ["AAPL", "GOOGL", "BRK-B", "JPM", "XOM", "JNJ", "HD", "ONC", "ARCC", "ABCL"];
const tickers = args.filter((a) => !a.startsWith("--")).map((t) => t.toUpperCase());
const list = tickers.length ? tickers : DEFAULT;

const store = createStore({ url: process.env.NEXT_PUBLIC_SUPABASE_URL, secretKey: process.env.SUPABASE_SECRET_KEY });

// Dry run: a client that answers every id with a made-up close and counts.
function countingClient() {
  return {
    async batch(ids) {
      const prices = ids.map((id) => ({ id: id.includes(":") ? id : `XNAS:${id}`, price: 10, previous_close: 10, market_session: "closed", timestamp: new Date(Date.now() - 86400000).toISOString() }));
      return { status: 200, prices, errors: [], costMicro: prices.length * PRICE_COST_MICRO, balanceMicro: null };
    },
  };
}

let requests = 0;
// Every response's status, rate-limit window and per-id error codes.
const statuses = {};
const tally = (k) => { statuses[k] = (statuses[k] || 0) + 1; };
const loggingFetch = async (url, opts) => {
  const res = await fetch(url, opts);
  tally(`HTTP ${res.status}`);
  if (res.status !== 200) tally(`HTTP ${res.status} window ${res.headers.get("x-ratelimit-limit")}/${res.headers.get("x-ratelimit-short-limit")} retry-after ${res.headers.get("retry-after")}`);
  if (res.ok) { const j = await res.clone().json().catch(() => ({})); for (const e of j.errors || []) tally(`id error ${e.code}`); }
  return res;
};
const base = dry ? countingClient() : createNarwhalClient({ apiKey: process.env.NARWHAL_API_KEY, fetchImpl: loggingFetch });
const client = { async batch(ids) { requests++; return base.batch(ids); } };
const mem = createMemoryStore();
const cacheArg = args.find((a) => a.startsWith("--cache="));
const cacheFile = cacheArg ? cacheArg.split("=").slice(1).join("=") : null;
const fs = await import("node:fs");
if (cacheFile && !dry && fs.existsSync(cacheFile)) await mem.savePrices(JSON.parse(fs.readFileSync(cacheFile, "utf8")));
const svc = createPriceService({ client, store: mem });
const month = usageMonth();
const spent = async () => (await mem.usage(month))?.spent_micro ?? 0;

const rows = [];
for (const t of list) {
  const s0 = await spent();
  const r0 = requests;
  const t0 = Date.now();
  const c = await loadCompany(store.sb, t, { prices: svc });
  if (!c) { console.log(`${t}: not found`); continue; }
  // Banks and insurers: the price-to-book page also lists industry peers.
  if (c.is_financial && c.price) await loadPeers(store.sb, c, "pb", "industry", { prices: svc });
  const used = (await spent()) - s0;
  const pe = c.stats.find((s) => s.metric === "pe" && s.level === "industry") || c.stats.find((s) => s.metric === "pe");
  const row = {
    ticker: c.ticker, sector: c.sector, industry: c.industry,
    price: c.price, date: c.priceDate, note: c.priceNote,
    marketCap: c.m.market_cap, pe: c.m.pe,
    peerGroup: pe ? `${pe.level}: ${pe.group_name} (n=${pe.n})` : "—",
    prices: used / PRICE_COST_MICRO, usd: used / 1e6, requests: requests - r0, seconds: (Date.now() - t0) / 1000,
  };
  rows.push(row);
  console.log(`${row.ticker.padEnd(6)} ${String(row.price ?? "—").padStart(9)} ${row.date ?? "—"}  ${String(row.prices).padStart(4)} prices  $${row.usd.toFixed(3)}  ${row.requests} req  ${row.seconds.toFixed(1)}s  ${row.peerGroup}${row.note ? `  [${row.note}]` : ""}`);
}

// Opening each company again: everything comes from the saved prices.
const s1 = await spent();
for (const t of list) await loadCompany(store.sb, t, { prices: svc });
const again = (await spent()) - s1;

if (cacheFile && !dry) fs.writeFileSync(cacheFile, JSON.stringify([...mem.prices.values()]));
const u = await mem.usage(month);
console.log(`\n${dry ? "DRY RUN (nothing called)" : "Narwhal"}: ${rows.reduce((a, r) => a + r.prices, 0)} prices, $${((u?.spent_micro ?? 0) / 1e6).toFixed(3)}, ${requests} requests; reopening all ${list.length}: $${(again / 1e6).toFixed(3)}`);
if (!dry) console.log("Responses:", JSON.stringify(statuses));
if (!dry && u?.balance_micro != null) console.log(`Balance Narwhal reported after the test: $${(u.balance_micro / 1e6).toFixed(2)}`);
if (process.env.OUT_JSON) fs.writeFileSync(process.env.OUT_JSON, JSON.stringify({ dry, rows, reopenUsd: again / 1e6, totalUsd: (u?.spent_micro ?? 0) / 1e6, balanceUsd: u?.balance_micro != null ? u.balance_micro / 1e6 : null, requests }, null, 1));
