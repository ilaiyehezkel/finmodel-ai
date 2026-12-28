// Nothing built on the pipeline's Finnhub prices may reach a user who isn't
// an admin: not a figure, not a statistic, not a label
// (docs/market-data.md, "Public prices"). And when the monthly limit for
// Narwhal prices is reached, saved closes keep the pages working.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadCompany, publicFloatShare } from "./data.js";
import { classDetail, PRICE_FIELDS, PRICE_STATS, OVER_BUDGET_NOTE, NO_SAVED_PRICE, PEER_PRICES_LIMIT } from "./marketPrices.js";
import { createPriceService, createMemoryStore, listingIds, NO_CLOSE_RETRY_MS, PAUSE_AFTER_TIMEOUT_MS, MONTHLY_CAP_MICRO, OWN_TTL_MS } from "../market/narwhal.js";
import { createNarwhalDbStore } from "../market/narwhalStore.js";
import { methodAvailability, noPeersReason } from "./compute.js";
import { checkCompany } from "./runChecks.js";
import { computeNumbers } from "./moatStore.js";
import { proposeFor } from "./assumptions.js";

const ROOT = new URL("../../", import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const NOW = new Date("2026-12-21T16:00:00Z");
const MONTH = "2026-12";

function fakeDb(tables) {
  return {
    from(table) {
      let rows = [...(tables[table] || [])];
      let cols = "*";
      const embed = (row) => (table === "companies" && /company_metrics\(/.test(cols) ? { ...row, company_metrics: tables.company_metrics.find((m) => m.cik === row.cik) || null } : row);
      const b = {
        select(c) { cols = c; return b; }, or() { return b; }, order() { return b; }, limit() { return b; },
        eq(k, v) { rows = rows.filter((r) => r[k] === v); return b; }, in(k, vs) { rows = rows.filter((r) => vs.includes(r[k])); return b; },
        gte(k, v) { rows = rows.filter((r) => r[k] >= v); return b; }, lte(k, v) { rows = rows.filter((r) => r[k] <= v); return b; },
        maybeSingle: async () => ({ data: rows[0] ? embed(rows[0]) : null, error: null }),
        then: (res, rej) => Promise.resolve({ data: rows.map(embed), error: null }).then(res, rej),
      };
      return b;
    },
  };
}

// A company whose parent waives dividends (the one label that depends on a
// market value), two listed classes, and nine peers. `px`: the Finnhub price
// the pipeline stored, and what it built on it.
const SIX = [["AMZN", "Nasdaq"], ["ENB", "NYSE"], ["ET", "TXSE"], ["GLW", "NYSE"], ["FLS", "NYSE"], ["SKT", "NYSE"]];
function universe(px, { ticker = "AAA", exchange = "Nasdaq", classes = true } = {}) {
  const share_classes = classes ? [{ member: "A", symbol: ticker, shares: 60 }, { member: "B", symbol: `${ticker}.B`, shares: 40 }] : null;
  const companies = Array.from({ length: 10 }, (_, i) => ({
    cik: 900 + i, ticker: i ? `P${i}` : ticker, name: `Co ${i}`, exchange: i ? "Nasdaq" : exchange, industry: "Ind", sector: "Sec", sic: 3570, is_financial: false,
    shares_outstanding: 100, public_float: 300, share_classes: i ? null : share_classes, ads_ratio: null,
  }));
  const company_metrics = companies.map((c, i) => ({
    cik: c.cik, net_income_ttm: 100, eps_ttm: 1, ebitda_ttm: 200, revenue_ttm: 1000 + i, total_debt: 50, cash: 10, cash_and_investments: 10, total_equity: 500, operating_income_ttm: 150, operating_margin: 0.15, revenue_growth: 0.05,
    dividends_per_share_ttm: 2, dividends_paid_ttm: 60, traits: { waivedDividends: null }, dividend_yield: px && 60 / (px * 100),
    price: px, price_time: px && "2026-12-18T21:00:00Z", market_cap: px && px * 100, enterprise_value: px && px * 100 + 40, pe: px, ev_ebitda: px && px / 2, ev_sales: px && px / 10,
    valuation_flag: px > 50 ? "market cap is over 20x the latest public float" : null,
    market_cap_detail: px && !i && share_classes ? share_classes.map((s) => ({ member: s.member, symbol: px > 50 ? s.symbol : null, shares: s.shares, price: px, priced: px > 50 ? "own" : "primary" })) : null,
  }));
  const fy = [2025, 2024, 2023].map((y) => ({ cik: 900, period_type: "FY", fiscal_year: y, period_end: `${y}-12-31`, revenue: 1000, operating_income: 150, net_income: 100, d_and_a: 50, capex: 40, operating_cash_flow: 160, income_tax: 21, dividends_per_share: 2, dividends_paid: 60, shares_diluted: 100, total_equity: 500, total_debt: 50, cash: 10 }));
  const financials = [...fy, { ...fy[0], period_type: "TTM", fiscal_year: null, period_end: "2026-09-30" }];
  const stat = (metric, v) => ({ level: "industry", group_name: "Ind", metric, p25: v * 0.9, median: v, p75: v * 1.1, n: 10, computed_at: "2026-12-20" });
  return { companies, company_metrics, financials, sector_stats: [...(px ? PRICE_STATS.map((m) => stat(m, px)) : []), stat("gross_margin", 0.4)] };
}

function narwhal({ close = () => 20, found = () => true, store = createMemoryStore(), now = () => NOW, extra = {} } = {}) {
  const calls = [];
  const client = {
    async batch(ids) {
      calls.push(ids);
      const ok = ids.filter(found);
      if (!ok.length) return { status: 404, prices: [], errors: [], costMicro: 0, balanceMicro: null };
      return { status: 200, prices: ok.map((id) => ({ id: id.includes(":") ? id : `XNYS:${id}`, price: "1", previous_close: String(close(id)), market_session: "open", timestamp: "2026-12-21T15:00:00Z", ...extra })), errors: ids.filter((id) => !found(id)).map((id) => ({ id, code: "not_found" })), costMicro: ok.length * 2000, balanceMicro: null };
    },
  };
  return { calls, store, svc: createPriceService({ client, store, now }) };
}

const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (["computed_at", "createdAt"].includes(k) ? undefined : x)));

test("the public answer is the same whatever Finnhub price is stored, or none: no figure and no label rests on it", async () => {
  for (const withPrices of [true, false]) {
    const answers = [];
    for (const px of [null, 3, 5, 99999]) {
      const c = await loadCompany(fakeDb(universe(px)), "AAA", withPrices ? { prices: narwhal({ close: () => 5 }).svc } : {});
      answers.push(plain({ company: c, flags: checkCompany(c).flags }));
      assert.equal(c.price, withPrices ? 5 : null);
      if (!withPrices) for (const k of PRICE_FIELDS) assert.equal(c.m[k], null, k);
    }
    for (const a of answers.slice(1)) assert.deepEqual(a, answers[0]);
  }
  // The label that needs a market value: shown from a Narwhal close, never from the stored price.
  const from = async (opts) => (await loadCompany(fakeDb(universe(5)), "AAA", opts)).traits.waivedDividends;
  assert.ok(await from({ prices: narwhal({ close: () => 5 }).svc }), "Narwhal close: the check runs");
  assert.equal(await from({}), null, "no Narwhal close: the check doesn't run");
  assert.equal(publicFloatShare({ shares_outstanding: 100, public_float: 300 }, null), null);
});

test("moat numbers are the same whatever Finnhub price is stored", () => {
  const run = (px) => {
    const u = universe(px);
    return plain(computeNumbers(u.companies[0], { fy: u.financials.slice(0, 3).reverse(), extras: {}, metrics: u.company_metrics[0], tenK: null }));
  };
  assert.deepEqual(run(99999), run(null));
});

test("AMZN, ENB, ET, GLW, FLS, SKT: a Narwhal close fetched on open, or no price at all", async () => {
  for (const [ticker, exchange] of SIX) {
    const db = () => fakeDb(universe(777, { ticker, exchange, classes: false }));
    const live = narwhal({ close: () => 20 });
    const c = await loadCompany(db(), ticker, { prices: live.svc });
    assert.equal(c.price, 20, ticker);
    assert.equal(c.priceDate, "2026-12-18");
    assert.equal(c.priceSource, "Narwhal API");
    const none = await loadCompany(db(), ticker, { prices: narwhal({ found: () => false }).svc });
    for (const x of [none, await loadCompany(db(), ticker)]) {
      assert.equal(x.price, null, ticker);
      assert.equal(x.priceSource, null);
      assert.ok(!JSON.stringify(x).includes("777"), `${ticker}: the stored price is nowhere`);
      assert.equal(methodAvailability(x, "dcf").ok, false);
    }
  }
});

test("Texas Stock Exchange companies: the bare ticker, then the exchange they moved from", async () => {
  assert.deepEqual(listingIds("ET", "TXSE"), ["ET", "XNYS:ET", "XNAS:ET"]);
  assert.deepEqual(listingIds("BRK-B", "NYSE"), ["XNYS:BRK.B", "BRK.B"]);
  assert.deepEqual(listingIds("ET", "TXSE", "XNYS:ET"), ["XNYS:ET", "ET", "XNAS:ET"]);
  const only = narwhal({ found: (id) => id === "XNAS:TXCP" });
  const r = await only.svc.get([{ symbol: "TXCP", exchange: "TXSE" }], { ttlMs: OWN_TTL_MS });
  assert.equal(r.prices.get("TXCP").close, 20);
  assert.deepEqual(only.calls, [["TXCP"], ["XNYS:TXCP"], ["XNAS:TXCP"]]);
  assert.equal((await only.store.usage(MONTH)).spent_micro, 2000, "ids that aren't found are free");
});

test("share classes come from the SEC cover page, not from which ones Finnhub had a price for", () => {
  const cls = (symbol, member = symbol) => ({ member, symbol, shares: 10 });
  const priced = (co) => classDetail(co).map((d) => d.priced);
  assert.deepEqual(priced({ cik: 1, ticker: "GOOGL", share_classes: [cls("GOOGL"), cls(null, "B"), cls("GOOG")] }), ["own", "primary", "own"]);
  assert.deepEqual(priced({ cik: 1, ticker: "NEW", share_classes: [cls("OLD"), cls(null, "B")] }), ["primary", "primary"], "the only listed class, under an old ticker");
  assert.deepEqual(priced({ cik: 1, ticker: "ZLAB", share_classes: [cls("ZLAB"), cls("9688")] }), ["own", "primary"]);
  assert.deepEqual(priced({ cik: 1403161, ticker: "V", share_classes: [cls("V"), cls(null, "us-gaap:CommonClassCMember")] }), ["own", "primary × 4"]);
  assert.equal(classDetail({ cik: 1, ticker: "Z", share_classes: [cls("Z")], ads_ratio: 5 })[0].shares, 2);
  assert.equal(classDetail({ cik: 1, ticker: "Z", share_classes: null }), null);
});

test("no page, route or shared module outside the admin area reads Finnhub or its tables", () => {
  const files = [];
  const walk = (dir) => { for (const n of readdirSync(join(ROOT, dir))) { const p = join(dir, n); if (statSync(join(ROOT, p)).isDirectory()) walk(p); else if (/\.js$/.test(n) && !/\.test\.js$/.test(n)) files.push(p); } };
  walk("app"); walk("lib");
  const at = (re) => files.filter((f) => re.test(read(f).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n"))).sort();
  assert.deepEqual(at(/market\/finnhub|createFinnhubClient/), ["lib/market/finnhub.js"], "only the pipeline imports the client");
  assert.deepEqual(at(/finnhub\.io|FINNHUB_API_KEY/), ["lib/market/finnhub.js", "lib/valuation/guidance.js", "lib/valuation/guidanceStore.js"]);
  assert.deepEqual(at(/news: true/), [], "nobody asks for the headlines");
  assert.deepEqual(at(/from\("prices"\)/), []);
  // Stored metrics and sector statistics: written by the pipeline's store
  // (which no page uses), and read only where the price columns are dropped
  // or not selected.
  assert.deepEqual(at(/market\/store["'.]/), []);
  assert.deepEqual(at(/from\("(company_metrics|sector_stats)"\)|company_metrics\(/), ["lib/market/store.js", "lib/valuation/data.js", "lib/valuation/moatStore.js", "lib/valuation/nonLenders.js"]);
  const data = read("lib/valuation/data.js");
  assert.match(data, /stripPriceFields\(metrics\.data \|\| \{\}\)/);
  assert.match(data, /filter\(\(s\) => !PRICE_STATS\.includes\(s\.metric\)\)/);
  assert.doesNotMatch(read("lib/valuation/moatStore.js").match(/const PEER_COLS = .*/)[0], new RegExp(`\\b(${PRICE_FIELDS.join("|")})\\b`));
  assert.doesNotMatch(read("lib/valuation/nonLenders.js").match(/const COLS = .*/)[0], new RegExp(`\\b(${PRICE_FIELDS.join("|")})\\b`));
  assert.doesNotMatch(read("app/components/landing/showcase.json"), /"(price|market_cap|pe|ev_ebitda|ev_sales)"/i);
});

// ── The monthly limit for prices ────────────────────────────────

const spentUp = async (store) => { await store.reserve(MONTH, MONTHLY_CAP_MICRO); return store; };
const saveClose = (store, symbol, close = 18) => store.savePrices([{ symbol, listing_id: `XNAS:${symbol}`, close, close_date: "2026-11-27", fetched_at: "2026-11-01T00:00:00Z" }]);

test("monthly price limit reached: saved closes with their dates keep the methods working", async () => {
  const store = createMemoryStore();
  for (const s of ["AAA", ...Array.from({ length: 9 }, (_, i) => `P${i + 1}`)]) await saveClose(store, s);
  const n = narwhal({ store: await spentUp(store) });
  const c = await loadCompany(fakeDb(universe(777, { classes: false })), "AAA", { prices: n.svc });
  assert.equal(n.calls.length, 0, "nothing is bought");
  assert.equal(c.price, 18);
  assert.equal(c.priceDate, "2026-11-27");
  assert.match(c.priceNote, /^This closing price is \d+ trading days old\. /);
  assert.ok(c.priceNote.endsWith(OVER_BUDGET_NOTE));
  assert.equal(c.peerPricesMissing, false, "peers use their saved closes");
  for (const m of ["dcf", "pe"]) assert.equal(methodAvailability(c, m).ok, true, m);
});

test("monthly price limit reached with nothing saved: one plain reason on the page and in each method", async () => {
  const none = await loadCompany(fakeDb(universe(777, { classes: false })), "AAA", { prices: narwhal({ store: await spentUp(createMemoryStore()) }).svc });
  assert.equal(none.price, null);
  assert.equal(none.priceNote, NO_SAVED_PRICE);
  assert.equal(methodAvailability(none, "dcf").reason, NO_SAVED_PRICE);
  // The company's own close is saved, its peers' aren't.
  const store = createMemoryStore();
  await saveClose(store, "AAA");
  const c = await loadCompany(fakeDb(universe(777, { classes: false })), "AAA", { prices: narwhal({ store: await spentUp(store) }).svc });
  assert.equal(c.price, 18);
  assert.equal(noPeersReason(c, "pe"), PEER_PRICES_LIMIT);
});

test("many page loads at once, on several servers, never pass the monthly limit", async () => {
  const store = createMemoryStore();
  await store.reserve(MONTH, MONTHLY_CAP_MICRO - 5 * 2000);
  const servers = Array.from({ length: 12 }, () => narwhal({ store }));
  await Promise.all(servers.map((s, i) => s.svc.get([{ symbol: `T${i}`, exchange: "NYSE" }], { ttlMs: OWN_TTL_MS })));
  assert.equal(servers.reduce((a, s) => a + s.calls.length, 0), 5);
  assert.equal((await store.usage(MONTH)).spent_micro, MONTHLY_CAP_MICRO);
});

test("database failures: saved prices that can't be read aren't bought again, and one that can't be saved is bought once", async () => {
  const broken = { ...createMemoryStore(), readPrices: async () => { throw new Error("down"); } };
  const a = narwhal({ store: broken });
  const r = await a.svc.get([{ symbol: "A", exchange: "NYSE" }], { ttlMs: OWN_TTL_MS });
  assert.equal(a.calls.length, 0);
  assert.deepEqual([r.failed, r.overBudget], [true, false]);
  const unsaved = narwhal({ store: { ...createMemoryStore(), savePrices: async () => {} } });
  for (let i = 0; i < 3; i++) assert.equal((await unsaved.svc.get([{ symbol: "A", exchange: "NYSE" }], { ttlMs: OWN_TTL_MS })).prices.get("A").close, 20);
  assert.equal(unsaved.calls.length, 1);
  // The database store: one retry, then an error, never "nothing saved".
  let reads = 0;
  const q = { select: () => q, in: async () => { reads++; return { data: null, error: { message: "down" } }; } };
  await assert.rejects(createNarwhalDbStore({ from: () => q }).readPrices(["A"]));
  assert.equal(reads, 2);
});

test("a price without a usable close isn't paid for again on every open; a timeout stays counted and pauses requests", async () => {
  let at = NOW;
  const pre = narwhal({ now: () => at, extra: { market_session: "pre", timestamp: "2026-12-18T23:00:00Z" } });
  const get = (s) => s.svc.get([{ symbol: "A", exchange: "NYSE" }], { ttlMs: OWN_TTL_MS });
  await get(pre); await get(pre);
  assert.equal(pre.calls.length, 1);
  at = new Date(NOW.getTime() + NO_CLOSE_RETRY_MS + 1);
  await get(pre);
  assert.equal(pre.calls.length, 2, "asked again later");

  let sent = 0;
  let t = NOW;
  const store = createMemoryStore();
  const svc = createPriceService({ store, now: () => t, client: { async batch() { sent++; return { status: 0, prices: [], errors: [], costMicro: 0, balanceMicro: null, maybeBilled: true }; } } });
  await get({ svc }); await get({ svc });
  assert.equal(sent, 1);
  assert.equal((await store.usage(MONTH)).spent_micro, 2000);
  t = new Date(NOW.getTime() + PAUSE_AFTER_TIMEOUT_MS + 1);
  await get({ svc });
  assert.equal(sent, 2);
});

// ── AI limits on the method pages ───────────────────────────────

test("AI limits: saved suggestions are used, else the company's own history, with one plain sentence and no AI call", async () => {
  const c = await loadCompany(fakeDb(universe(null, { classes: false })), "AAA", { prices: narwhal().svc });
  const ask = async () => { throw new Error("no AI call expected"); };
  const allowed = async () => ({ allowed: true, used: 1, limit: 30 });
  const usedUp = async () => ({ allowed: false, used: 30, limit: 30 });
  const cases = [
    [{ gate: async () => ({ code: "ai_paused", message: "Paused for today." }), consume: allowed }, /Paused for today\. These assumptions come from/],
    [{ consume: usedUp }, /You've used today's AI messages/],
    [{ consume: async () => { throw new Error("database down"); } }, /AI suggestions aren't available right now/],
  ];
  const good = JSON.stringify({ revenueGrowthY1: 0.06, terminalGrowth: 0.025, ebitdaMargin: 0.2, wacc: 0.09 });
  for (const [deps, re] of cases) {
    const out = await proposeFor("dcf", c, { ask, ...deps });
    assert.match(out.notice, re);
    assert.ok(out.assumptions);
    // An unusable saved answer falls back too.
    assert.match((await proposeFor("dcf", c, { ask, ...deps, saved: async () => "not json" })).notice, re);
    const earlier = await proposeFor("dcf", c, { ask, ...deps, saved: async () => good });
    assert.equal(earlier.source, "ai");
    assert.equal(earlier.assumptions.wacc, 0.09);
  }
});
