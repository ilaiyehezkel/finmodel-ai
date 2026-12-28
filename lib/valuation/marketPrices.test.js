import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { marketCapFromDetail, metricsFromCloses, couldUsePrice, symbolsFor, levelsNeeded, groupStats, topPeers, stripPriceFields, PRICE_FIELDS, OVER_BUDGET_NOTE, MAX_PEERS } from "./marketPrices.js";
import { createPriceService, createMemoryStore } from "../market/narwhal.js";
import { loadCompany } from "./data.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("market cap across share classes uses each listed class's own close", () => {
  const detail = [
    { member: "A", symbol: "GOOGL", shares: 100, price: 1, priced: "own" },
    { member: "B", symbol: null, shares: 10, price: 1, priced: "primary" },
    { member: "C", symbol: "GOOG", shares: 50, price: 1, priced: "own" },
    { member: "D", symbol: null, shares: 4, price: 1, priced: "primary × 1.5" },
  ];
  const closes = new Map([["GOOGL", 200], ["GOOG", 190]]);
  assert.equal(marketCapFromDetail(detail, 200, closes), 100 * 200 + 10 * 200 + 50 * 190 + 4 * 200 * 1.5);
  assert.deepEqual(symbolsFor({ ticker: "GOOGL", fund: { market_cap_detail: detail } }), ["GOOGL", "GOOG"]);
});

test("price metrics from a close; the market-cap check is redone", () => {
  const row = { ticker: "X", shares_outstanding: 10, public_float: 1, is_financial: false, fund: { net_income_ttm: 20, eps_ttm: 2, ebitda_ttm: 30, revenue_ttm: 100, total_debt: 50, cash_and_investments: 10 } };
  const pm = metricsFromCloses(row, new Map([["X", 40]]));
  assert.equal(pm.price, 40);
  assert.equal(pm.market_cap, 400);
  assert.equal(pm.pe, 20);
  assert.equal(pm.ev_ebitda, 440 / 30);
  assert.match(pm.valuation_flag, /public float/);
});

test("peers that couldn't give any statistic aren't priced", () => {
  assert.equal(couldUsePrice({ shares_outstanding: 1, fund: { net_income_ttm: -5, revenue_ttm: 0 } }), false);
  assert.equal(couldUsePrice({ shares_outstanding: 1, fund: { net_income_ttm: 5 } }), true);
  assert.equal(couldUsePrice({ shares_outstanding: 0, fund: { net_income_ttm: 5 } }), false, "no share count, no market cap");
  assert.equal(couldUsePrice({ shares_outstanding: 1, is_financial: true, fund: { total_equity: 9 } }, "pb"), true);
});

test("the industry is priced when it has 8 usable companies, else the sector", () => {
  const c = { industry: "Ind", sector: "Sec" };
  const row = (i, industry) => ({ cik: i, industry, sector: "Sec", shares_outstanding: 1, fund: { net_income_ttm: 1, revenue_ttm: 1, ebitda_ttm: 1, total_debt: 0, cash: 0 } });
  const eight = Array.from({ length: 8 }, (_, i) => row(i, "Ind"));
  assert.deepEqual(levelsNeeded(c, eight), { pe: "industry", ev_ebitda: "industry", ev_sales: "industry" });
  assert.deepEqual(levelsNeeded(c, eight.slice(1)), { pe: "sector", ev_ebitda: "sector", ev_sales: "sector" });
  const rows = eight.map((r, i) => ({ ...r, ticker: `T${i}`, name: `T${i}`, pm: { pe: i + 1, ev_ebitda: null, ev_sales: 2 } }));
  const stats = groupStats("industry", "Ind", rows, ["pe", "ev_ebitda", "ev_sales"]);
  assert.deepEqual(stats.map((s) => s.metric), ["pe", "ev_sales"], "no statistic without values");
  assert.equal(stats.find((s) => s.metric === "pe").median, 4.5);
  // The page gets names and SEC revenue, never the peers' prices or multiples.
  assert.deepEqual(Object.keys(stats[0].peers[0]).sort(), ["name", "revenue", "ticker"]);
});

test("peer groups: at most the 20 largest by SEC revenue; no revenue goes last, by book value", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ cik: i, ticker: `T${i}`, shares_outstanding: 1, fund: { net_income_ttm: 1, revenue_ttm: i < 25 ? (i + 1) * 10 : null, total_equity: i } }));
  const top = topPeers(rows, ["pe"]);
  assert.equal(MAX_PEERS, 20);
  assert.equal(top.length, 20);
  assert.deepEqual(top.slice(0, 2).map((r) => r.ticker), ["T24", "T23"]);
  const banks = topPeers(rows.slice(20), ["pe"]);
  assert.deepEqual(banks.map((r) => r.ticker), ["T24", "T23", "T22", "T21", "T20", "T29", "T28", "T27", "T26", "T25"]);
  // A company that couldn't give the statistic isn't picked, however large.
  assert.ok(!topPeers([...rows, { cik: 99, ticker: "BIG", shares_outstanding: 1, fund: { net_income_ttm: -1, revenue_ttm: 1e12 } }], ["pe"]).some((r) => r.ticker === "BIG"));
});

// ── loadCompany end to end, on a fake database ──

function fakeDb(tables) {
  const embed = (table, row, cols) => (table === "companies" && /company_metrics\(/.test(cols)
    ? { ...row, company_metrics: tables.company_metrics.find((m) => m.cik === row.cik) || null } : row);
  return {
    from(table) {
      let rows = [...(tables[table] || [])];
      let cols = "*";
      const b = {
        select(c) { cols = c; return b; },
        eq(k, v) { rows = rows.filter((r) => r[k] === v); return b; },
        in(k, vs) { rows = rows.filter((r) => vs.includes(r[k])); return b; },
        gte(k, v) { rows = rows.filter((r) => r[k] >= v); return b; },
        lte(k, v) { rows = rows.filter((r) => r[k] <= v); return b; },
        or() { return b; },
        order() { return b; },
        limit() { return b; },
        maybeSingle() { return Promise.resolve({ data: rows[0] ? embed(table, rows[0], cols) : null, error: null }); },
        then(res, rej) { return Promise.resolve({ data: rows.map((r) => embed(table, r, cols)), error: null }).then(res, rej); },
      };
      return b;
    },
  };
}

function universe() {
  const companies = [];
  const metrics = [];
  for (let i = 0; i < 10; i++) {
    const t = i === 0 ? "AAA" : `P${i}`;
    companies.push({ cik: i + 1, ticker: t, name: t, exchange: "Nasdaq", industry: "Ind", sector: "Sec", sic: 3570, is_financial: false, shares_outstanding: 10, public_float: 1000 });
    metrics.push({
      cik: i + 1, net_income_ttm: 10, eps_ttm: 1, ebitda_ttm: 20, revenue_ttm: 100, total_debt: 0, cash: 0, cash_and_investments: 0, total_equity: 50,
      // Stored Finnhub figures that must never reach a public page.
      price: 999, price_time: "2026-12-18T21:00:00Z", market_cap: 9990, pe: 999, ev_ebitda: 499, ev_sales: 99, dividend_yield: 0.5, enterprise_value: 9990,
    });
  }
  return {
    companies, company_metrics: metrics, financials: [],
    sector_stats: [
      { level: "industry", group_name: "Ind", metric: "pe", p25: 900, median: 999, p75: 1000, n: 10 },
      { level: "industry", group_name: "Ind", metric: "gross_margin", p25: 0.1, median: 0.2, p75: 0.3, n: 10 },
    ],
  };
}

function service(closeFor = () => 20) {
  const calls = [];
  const client = {
    calls,
    async batch(ids) {
      calls.push(ids);
      const prices = ids.map((id) => ({ id, price: 1, previous_close: closeFor(id), market_session: "open", timestamp: "2026-12-21T15:00:00Z" }));
      return { status: 200, prices, errors: [], costMicro: prices.length * 2000, balanceMicro: null };
    },
  };
  return { client, svc: createPriceService({ client, store: createMemoryStore(), now: () => new Date("2026-12-21T16:00:00Z") }) };
}

test("public company data: Finnhub figures removed, everything price-based rebuilt from Narwhal closes", async () => {
  const db = fakeDb(universe());
  const { client, svc } = service((id) => (id === "XNAS:AAA" ? 20 : 30));
  const c = await loadCompany(db, "AAA", { prices: svc });
  assert.equal(c.price, 20);
  assert.equal(c.priceDate, "2026-12-18");
  assert.equal(c.priceSource, "Narwhal API");
  assert.equal(c.priceNote, null);
  assert.equal(c.m.market_cap, 200);
  assert.equal(c.m.pe, 20);
  assert.equal(c.m.ev_ebitda, 10);
  assert.equal(c.priceTime, null);
  assert.ok(!JSON.stringify(c).includes("999") && !JSON.stringify(c).includes("9990"), "no stored Finnhub figure anywhere");
  const pe = c.stats.find((s) => s.metric === "pe" && s.level === "industry");
  assert.equal(pe.n, 9, "the 9 peers; the company itself is left out");
  assert.equal(pe.median, 30);
  assert.equal(pe.peers.length, 9);
  assert.ok(!JSON.stringify(c.stats).includes("\"value\""), "no per-peer value");
  assert.deepEqual(pe.close_dates, { from: "2026-12-18", to: "2026-12-18" });
  assert.ok(c.stats.some((s) => s.metric === "gross_margin"), "statistics without prices are kept");
  assert.deepEqual(client.calls[0], ["XNAS:AAA"], "the company's own price first");

  // Opening it again buys nothing (own price 1 day, peers 30 days).
  const before = client.calls.length;
  await loadCompany(db, "AAA", { prices: svc });
  assert.equal(client.calls.length, before);
});

test("without a price service: no price, no price statistics, no Finnhub fallback", async () => {
  const c = await loadCompany(fakeDb(universe()), "AAA");
  assert.equal(c.price, null);
  assert.equal(c.m.market_cap, null);
  for (const k of PRICE_FIELDS) assert.equal(c.m[k], null, k);
  assert.ok(!c.stats.some((s) => ["pe", "ev_ebitda", "ev_sales"].includes(s.metric)));
  assert.deepEqual(Object.keys(stripPriceFields({ price: 1, revenue_ttm: 2 })).sort(), [...PRICE_FIELDS, "revenue_ttm"].sort());
});

test("over the monthly limit: the last saved close with its date and the note", async () => {
  const db = fakeDb(universe());
  const store = createMemoryStore();
  await store.savePrices([{ symbol: "AAA", listing_id: "XNAS:AAA", close: 18, close_date: "2026-11-27", fetched_at: "2026-11-28T00:00:00Z" }]);
  await store.reserve("2026-12", 9_500_000);
  const client = { calls: 0, async batch() { this.calls++; return { status: 200, prices: [], errors: [] }; } };
  const svc = createPriceService({ client, store, now: () => new Date("2026-12-21T16:00:00Z") });
  const c = await loadCompany(db, "AAA", { prices: svc });
  assert.equal(client.calls, 0);
  assert.equal(c.price, 18);
  assert.equal(c.priceDate, "2026-11-27");
  assert.match(c.priceNote, /^This closing price is \d+ trading days old\. /);
  assert.ok(c.priceNote.endsWith(OVER_BUDGET_NOTE));
  assert.equal(OVER_BUDGET_NOTE, "Prices update again next month");
});

test("every public route that loads a company passes the Narwhal service; the tape and search show no price", () => {
  for (const r of ["company", "assumptions"]) {
    const src = read(`../../app/api/valuation/${r}/route.js`);
    assert.match(src, /narwhalPriceService\(\)/, r);
    for (const line of src.split("\n").filter((l) => /await loadCompany\(/.test(l))) assert.match(line, /\{ prices(: narwhalPriceService\(\))?(, second: secondSourceService\(\))? \}\)/, `${r}: ${line.trim()}`);
  }
  assert.doesNotMatch(read("./data.js"), /from\("prices"\)/, "the Finnhub prices table isn't read");
  assert.doesNotMatch(read("./data.js").split("export async function searchCompanies")[1].split("export")[0], /market_cap/);
  assert.match(read("./guidanceStore.js"), /if \(news && env\.FINNHUB_API_KEY\)/, "Finnhub headlines only when asked");
  assert.doesNotMatch(read("../../app/api/valuation/assumptions/route.js"), /news: true/);
});

test("every valuation page carries the visible 'Data by Narwhal API' link, and prices are labelled by their close date", () => {
  const shell = read("../../app/valuation/components/ValuationShell.js");
  assert.match(shell, /<NarwhalCredit \/>/);
  const src = read("../../app/valuation/components/PriceSource.js");
  assert.match(src, /href=\{NARWHAL_URL\}/);
  assert.match(src, /NARWHAL_URL = "https:\/\/narwhalapi\.com"/);
  assert.match(src, />Data by Narwhal API</);
  assert.match(read("./wording.js"), /`Closing price on \$\{closeDate\(date\)\}`/);
  assert.match(read("../../app/valuation/components/CompanyStrip.js"), /priceLabel\(company\)/);
  // Every page under /valuation renders inside ValuationShell.
  const pages = ["page.js", "summary/page.js", "saved/page.js", "management/page.js", "moat/page.js"];
  for (const p of pages) {
    const file = `../../app/valuation/${p}`;
    const text = read(file);
    const client = [...text.matchAll(/from "\.\/(\w+)"/g)].map((m) => m[1]);
    const all = text + client.map((c) => { try { return read(`../../app/valuation/${p.replace(/[^/]*$/, "")}${c}.js`); } catch { return ""; } }).join("");
    assert.match(all, /ValuationShell/, p);
  }
});

test("peers that couldn't be priced: no skewed median, the methods say why", async () => {
  const { noPeersReason, PEER_PRICES_MISSING } = await import("./compute.js");
  const client = {
    async batch(ids) {
      if (ids.length === 1 && ids[0] === "XNAS:AAA") return { status: 200, prices: [{ id: "XNAS:AAA", price: 1, previous_close: 20, market_session: "open", timestamp: "2026-12-21T15:00:00Z" }], errors: [], costMicro: 2000, balanceMicro: null };
      return { status: 503, prices: [], errors: [] };
    },
  };
  const svc = createPriceService({ client, store: createMemoryStore(), now: () => new Date("2026-12-21T16:00:00Z") });
  const c = await loadCompany(fakeDb(universe()), "AAA", { prices: svc });
  assert.equal(c.price, 20);
  assert.equal(c.peerPricesMissing, true);
  assert.ok(!c.stats.some((s) => s.metric === "pe"));
  assert.equal(noPeersReason(c, "pe"), PEER_PRICES_MISSING);
});

test("a close more than 2 trading days old is said to be old", async () => {
  const { oldPriceNote } = await import("./marketPrices.js");
  assert.equal(oldPriceNote("2026-12-24", "2026-12-28"), null, "a weekend and Christmas aren't trading days");
  assert.equal(oldPriceNote("2026-12-23", "2026-12-28"), null, "2 trading days");
  assert.equal(oldPriceNote("2026-12-22", "2026-12-28"), "This closing price is 3 trading days old");
  assert.equal(oldPriceNote("2026-12-18", "2026-12-26"), "This closing price is 4 trading days old");
  assert.equal(oldPriceNote(null), null);
});
