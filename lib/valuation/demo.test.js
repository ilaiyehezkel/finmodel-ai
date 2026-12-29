// The public demo (/demo): saved files only, three companies, nothing that
// can make a request, and a build script that can't write to the database.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { DEMO_COMPANIES, DEMO_SECTIONS, DEMO_PATHS, demoView } from "./demoCompanies.js";
import { readOnlyFetch, savedPricesOnly, snapshotProblems, keyFigures, placeholder, dcfPart } from "./demoSnapshot.js";
import { pageSummary } from "./moatSummary.js";
import { byType } from "./moatEvidence.js";
import { BETA_NOTICE } from "../valuationBeta.js";

const ROOT = new URL("../../", import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const code = (p) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
const PAGE = "app/demo/[[...view]]/page.js";

// Every file the page pulls in, following relative imports. The site header
// is left out: it's the same on every public page and only checks sign-in.
function reached(start) {
  const seen = new Set();
  const visit = (p) => {
    if (seen.has(p)) return;
    seen.add(p);
    if (!p.endsWith(".js")) return;
    for (const m of read(p).matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      const base = relative(ROOT, resolve(ROOT, dirname(p), m[1]));
      const file = [base, `${base}.js`, `${base}/index.js`].find((f) => /\.\w+$/.test(f) && existsSync(join(ROOT, f)));
      assert.ok(file, `${p} imports ${m[1]}`);
      if (file !== "app/components/SiteHeader.js") visit(file);
    }
  };
  visit(start);
  return [...seen];
}

test("nothing the demo page loads can make a request, read the database or call AI", () => {
  const files = reached(PAGE);
  for (const f of ["app/demo/DemoPage.js", "app/valuation/components/ResultView.js", "app/valuation/moat/MoatSections.js", "app/valuation/management/ManagementSections.js", "app/demo/snapshot/MA.json"]) assert.ok(files.includes(f), `${f} is checked`);
  for (const f of files) {
    assert.doesNotMatch(f, /^lib\/(ai|supabase)\/|^lib\/claude|narwhal|finnhub|financialsDev|Store\.js$|^lib\/valuation\/data\.js$|^app\/api\//, f);
    if (f.endsWith(".js")) assert.doesNotMatch(code(f), /\bfetch\(|["'`]\/api\/|XMLHttpRequest|sendBeacon|createClient|getSupabase|next\/headers|searchParams/, f);
  }
});

test("only three companies and three sections exist; any other address is a 404", () => {
  assert.deepEqual(DEMO_COMPANIES.map((c) => c.ticker), ["MA", "COST", "MSFT"]);
  assert.deepEqual(DEMO_SECTIONS.map((s) => s.slug), ["dcf", "moat", "management"]);
  assert.deepEqual(readdirSync(join(ROOT, "app/demo/snapshot")).sort(), ["COST.json", "MA.json", "MSFT.json"]);
  const page = read(PAGE);
  assert.match(page, /export const dynamicParams = false/);
  assert.match(page, /export const dynamic = "force-static"/);
  assert.equal(DEMO_PATHS.length, 13);
  for (const p of DEMO_PATHS) assert.ok(demoView(p), p.join("/"));
  assert.deepEqual([demoView().company.ticker, demoView().section.slug], ["MA", "dcf"]);
  for (const p of [["tesla"], ["TSLA", "dcf"], ["apple"], ["mastercard", "saved"], ["mastercard", "dcf", "x"], ["constructor"]]) assert.equal(demoView(p), null, p.join("/"));
});

test("the saved files hold no Finnhub field, cost or user data", () => {
  for (const { ticker } of DEMO_COMPANIES) {
    const s = JSON.parse(read(`app/demo/snapshot/${ticker}.json`));
    assert.equal(s.ticker, ticker);
    assert.deepEqual(snapshotProblems(s), [], ticker);
  }
});

test("the saved pages: no moat line from an older report, no split names, no -0.0%", () => {
  for (const { ticker } of DEMO_COMPANIES) {
    const text = read(`app/demo/snapshot/${ticker}.json`);
    assert.doesNotMatch(text, /[^\d.][-−]0\.0%|equals about less|Linked in|three six five/, ticker);
    const { evidence: ev } = JSON.parse(text).moat;
    const p = pageSummary(ev.summary, ev.items, byType(ev.items));
    const byId = new Map(ev.items.map((it) => [it.id, it]));
    const shown = [...p.advantages.flatMap((a) => a.sentences), ...p.threats];
    assert.ok(shown.length, ticker);
    for (const x of shown) for (const id of x.quotes) assert.notEqual(byId.get(id).change, "dropped", `${ticker}: ${x.text}`);
    assert.doesNotMatch(shown.map((x) => x.text).join(" "), /OpenAI/);
  }
});

test("the check on a snapshot catches what must not be public", () => {
  const good = { ready: true, ticker: "AAPL", price: 5, priceSource: "Narwhal API", dates: { snapshotDate: "2026-12-28", priceDate: "2026-12-24", balanceSheetDate: "2026-09-26", financialsThrough: "2026-09-26" }, dcf: {}, moat: {}, management: {} };
  assert.deepEqual(snapshotProblems(good), []);
  for (const bad of [{ dcf: { m: { market_cap: 1 } } }, { moat: { pe: 3 } }, { management: { cost: { usd: 1 } } }, { priceSource: "Finnhub" }, { dates: { ...good.dates, priceDate: null } }, { dcf: { note: "from financials.dev" } }, { moat: null }]) {
    assert.ok(snapshotProblems({ ...good, ...bad }).length, JSON.stringify(bad));
  }
  assert.deepEqual(snapshotProblems(placeholder("AAPL")), []);
});

test("the build script can't write to the database, buy a price or call AI", async () => {
  const src = code("scripts/build-demo.mjs");
  assert.match(src, /global: \{ fetch: readOnlyFetch\(\) \}/);
  assert.equal((src.match(/createClient\(/g) || []).length, 1, "one database client, the read-only one");
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\(|narwhalPriceService|createNarwhalClient|createPriceService|runEvidence|runTracker|aiCall|adminClient|secondSource|createStore/);

  const sent = [];
  const ro = readOnlyFetch(async (url, init) => { sent.push(init?.method || "GET"); return new Response("[]"); });
  assert.equal((await ro("https://db.example/rest")).status, 200);
  for (const method of ["POST", "PATCH", "PUT", "DELETE", "post"]) assert.equal((await ro("https://db.example/rest", { method })).status, 405, method);
  assert.deepEqual(sent, ["GET"], "a write never leaves the computer");

  const svc = savedPricesOnly({ readPrices: async (s) => new Map(s.filter((x) => x === "AAPL").map((x) => [x, { close: 5, close_date: "2026-12-24", fetched_at: "2026-12-24T22:00:00Z" }])) });
  const r = await svc.get([{ symbol: "AAPL" }, { symbol: "NEW" }], { ttlMs: 0 });
  assert.deepEqual([...r.prices.keys()], ["AAPL"], "a price that isn't saved stays missing");
  assert.equal(r.billed, 0);
});

test("finance leases from an older date are labelled; the closing price is never called today's", () => {
  const c = { price: 10, m: { balance_sheet_date: "2026-11-22", total_debt: 6, cash: 1, cash_and_investments: 1 }, traits: { financeLeases: { value: 2, date: "2026-11-22", asOf: "2026-08-30" } } };
  assert.deepEqual(keyFigures(c, {}).financeLeases, { value: 2, asOf: "2026-08-30" });
  assert.equal(keyFigures({ ...c, traits: { financeLeases: { value: 2, date: "2026-11-22" } } }, {}).financeLeases, null);
  const part = dcfPart(null, { method: "dcf", summary: "It starts from today's price. The current price is $10." });
  assert.equal(part.result.summary, "It starts from the closing price. The closing price is $10.");
});

test("the page shows the beta notice, dates and price source, and the home page links to it", () => {
  const page = read("app/demo/DemoPage.js");
  assert.match(page, /\{BETA_NOTICE\}/);
  assert.match(BETA_NOTICE, /^Beta:/);
  assert.match(page, /<NarwhalCredit \/>/);
  assert.match(page, /closingPriceLabel\(dates\.priceDate\)/);
  assert.match(page, /Snapshot saved on/);
  assert.match(page, /numbers are being prepared/);
  assert.match(page, /three companies only/);
  for (const f of ["DemoPage", "DemoDcf", "DemoMoat", "DemoManagement"]) assert.doesNotMatch(read(`app/demo/${f}.js`), /href="\/valuation|\blive\b|today's price/, f);
  assert.match(read("app/components/landing/LandingClient.js"), /<a className="btn btn--outline" href="\/demo">See a demo<\/a>/);
});
