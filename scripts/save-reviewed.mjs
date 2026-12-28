// Saves the reviewed DCF inputs of every company on the one-time list
// (lib/valuation/oneTimeItems.json) to lib/valuation/oneTimeReviewed.json, so
// its DCF keeps them while a newer filing is being checked.
//
//   npm run reviewed:save
//
// Run it after changing the list. It only reads the database. A company
// whose newer filing isn't in the list yet keeps what was saved before.

import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { loadCompany } from "../lib/valuation/data.js";
import { historyDefaults } from "../lib/valuation/assumptions.js";
import { bridgeInputs, dcfBase, oneTimeInputs } from "../lib/valuation/compute.js";
import { createNarwhalDbStore } from "../lib/market/narwhalStore.js";
import { readOnlyFetch } from "../lib/valuation/demoSnapshot.js";

const file = (n) => new URL(`../lib/valuation/${n}`, import.meta.url);
const list = JSON.parse(readFileSync(file("oneTimeItems.json")));
const saved = JSON.parse(readFileSync(file("oneTimeReviewed.json")));
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: readOnlyFetch() },
});
// Only the share count needs a price, and only with several share classes at
// different prices (market cap ÷ price). Saved closes are used; with none,
// any one price gives the same count for a single class, and a company with
// several classes gets its count when the page is opened (compute.js dcfBase).
const store = createNarwhalDbStore(db);
const priced = (guess) => ({ async get(requests) {
  const symbols = requests.map((r) => r.symbol), saved = await store.readPrices(symbols);
  const prices = new Map();
  for (const s of symbols) { const r = saved.get(s); if (r) prices.set(s, { close: r.close, date: r.close_date, fresh: true }); else { guess.any = true; prices.set(s, { close: 100, date: "2026-01-02", fresh: true }); } }
  return { prices, overBudget: false, failed: false, billed: 0 };
} });
const load = async (t, guess) => { for (let i = 0; ; i++) { try { return await loadCompany(db, t, { prices: priced(guess) }); } catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 1500)); } } };

const out = {}, kept = [], liveShares = [];
const todo = Object.entries(list).filter(([, e]) => e.items.some((i) => i.period === "TTM"));
const one = async ([cik, e]) => {
  const guess = {};
  const c = await load(e.ticker, guess);
  if (c?.ttm?.period_end !== e.ttmEnd) { kept.push(e.ticker); if (saved[cik]) out[cik] = saved[cik]; return; }
  const { assumptions, reasons, growthStart } = historyDefaults(c);
  const { companyName, ...base } = dcfBase(c);
  if (guess.any && c.share_classes?.length > 1) { base.sharesOutstanding = null; liveShares.push(e.ticker); }
  out[cik] = { ticker: e.ticker, ttmEnd: e.ttmEnd, assumptions, reasons, growthStart, base, inputs: [...oneTimeInputs(c), ...bridgeInputs(c)] };
};
for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(one));
writeFileSync(file("oneTimeReviewed.json"), `${JSON.stringify(Object.fromEntries(Object.entries(out).sort(([a], [b]) => a - b)), null, 1)}\n`);
console.log(`Saved ${Object.keys(out).length} of ${todo.length}.${kept.length ? ` A newer filing is waiting: ${kept.join(", ")}.` : ""}${liveShares.length ? ` Share count taken when opened: ${liveShares.join(", ")}.` : ""}`);
