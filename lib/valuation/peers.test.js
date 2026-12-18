import test from "node:test";
import assert from "node:assert/strict";
import { industryUnlikeSector, metricsNeedingPeers, resolvePeerGroups, customBenchmark, applyPeerFit, MIN_CUSTOM_PEERS, NO_PEERS_REASON } from "./peers.js";
import { runComparison, benchmarkFor } from "./compute.js";
import { hasForbiddenWords } from "./wording.js";

const ma = { ticker: "MA", name: "Mastercard", sic: 7389, industry: "Transaction & Payment Processing", sector: "Financials" };
const smallIndustry = [
  { level: "industry", group_name: "Transaction & Payment Processing", metric: "pe", p25: 11, median: 30, p75: 34, n: 3 },
  { level: "sector", group_name: "Financials", metric: "pe", p25: 9.5, median: 11.3, p75: 15.9, n: 495 },
  { level: "sector", group_name: "Financials", metric: "ev_sales", p25: 1.8, median: 3.9, p75: 6.4, n: 49 },
];
const row = (ticker, pe, ev_sales = null, sic = 7389) => ({ ticker, name: `${ticker} Inc`, sic, pe, ev_ebitda: null, ev_sales });

test("an industry is very different from its sector when its SIC code belongs to another sector", () => {
  assert.equal(industryUnlikeSector(ma), true);               // 7389 is business services (Industrials)
  assert.equal(industryUnlikeSector({ sic: 6021, sector: "Financials" }), false);
  assert.equal(industryUnlikeSector({ sic: null, sector: "Financials" }), false);
  assert.deepEqual(metricsNeedingPeers(ma, smallIndustry), ["pe", "ev_ebitda", "ev_sales"]);
  // A normal small industry keeps the sector fallback.
  assert.deepEqual(metricsNeedingPeers({ sic: 6799, industry: "Diversified Financials", sector: "Financials" }, []), []);
  // An industry with 8+ valid companies keeps its own statistic.
  const big = [{ level: "industry", group_name: ma.industry, metric: "pe", n: 8 }];
  assert.equal(metricsNeedingPeers(ma, big).includes("pe"), false);
});

test("payment processors use the hand-picked group, excluding the company itself", () => {
  const manualRows = [row("MA", 35, 16.6), row("V", 35, 18), row("PYPL", 11, 1.5), row("FIS", 20, 2.5), row("GPN", 12, 3.6), row("AXP", 18), row("CPAY", 25, 7.2)];
  const groups = resolvePeerGroups(ma, smallIndustry, { manualRows, sic4Rows: [], sic3Rows: [] });
  const pe = groups.pe;
  assert.equal(pe.level, "custom");
  assert.equal(pe.kind, "manual");
  assert.equal(pe.group_name, "Payment networks and processors");
  assert.equal(pe.n, 6);
  assert.ok(!pe.peers.some((p) => p.ticker === "MA"));
  assert.deepEqual(pe.peers.map((p) => p.value), [11, 12, 18, 20, 25, 35]);
  assert.equal(pe.median, 19);                                   // (18 + 20) / 2
  // EV/Sales: 5 valid peers (AXP has none).
  assert.equal(groups.ev_sales.n, 5);
  // EV/EBITDA: none valid anywhere → doesn't fit.
  assert.equal(groups.ev_ebitda.none, true);
});

test("without a hand-picked group: same 4-digit SIC, then 3-digit, else no group", () => {
  const co = { ticker: "XX", sic: 5331, industry: "Consumer Staples Retail", sector: "Consumer Staples" };
  const four = ["A", "B", "C", "D", "E"].map((t) => row(t, 20, 1, 5331));
  const g1 = resolvePeerGroups(co, [], { sic4Rows: four, sic3Rows: [] });
  assert.equal(g1.pe.kind, "sic4");
  assert.match(g1.pe.group_name, /SIC code 5331/);
  const g2 = resolvePeerGroups(co, [], { sic4Rows: four.slice(0, 3), sic3Rows: [...four, row("F", 10, 1, 5339)] });
  assert.equal(g2.pe.kind, "sic3");
  assert.equal(g2.pe.n, 6);
  const g3 = resolvePeerGroups(co, [], { sic4Rows: four.slice(0, 2), sic3Rows: four.slice(0, 4) });
  assert.equal(g3.pe.none, true);
  assert.equal(customBenchmark({ rows: four.slice(0, MIN_CUSTOM_PEERS - 1) }, "pe", "XX"), null);
});

test("no sensible peer group: comparison methods don't fit and can't be calculated", () => {
  const fit = { pe: { label: "best" }, "forward-pe": { label: "best" }, "cycle-pe": { label: "caution" }, "ev-sales": { label: "best" }, dcf: { label: "best" } };
  const peerGroups = { pe: { none: true, reason: NO_PEERS_REASON } };
  const next = applyPeerFit(fit, peerGroups);
  for (const id of ["pe", "forward-pe", "cycle-pe"]) assert.equal(next[id].label, "no", id);
  assert.equal(next["ev-sales"].label, "best");
  assert.equal(next.dcf.label, "best");
  assert.ok(!hasForbiddenWords(NO_PEERS_REASON));

  const c = {
    ...ma, price: 100, is_financial: false, stats: smallIndustry, peerGroups,
    m: { market_cap: 1e10, net_income_ttm: 5e8, pe: 20 }, fit: next,
  };
  assert.equal(benchmarkFor(c, "pe"), null);
  const r = runComparison(c, "pe");
  assert.equal(r.unavailable, true);
  assert.equal(r.reason, NO_PEERS_REASON);
});

test("a custom peer group drives the comparison and is named in the sources", () => {
  const bench = customBenchmark({ kind: "manual", name: "Payment networks and processors", reason: "r", rows: [10, 20, 30, 40, 50].map((v, i) => row(`P${i}`, v)) }, "pe", "MA");
  const c = { ...ma, price: 100, is_financial: false, stats: smallIndustry, peerGroups: { pe: bench }, m: { market_cap: 1e10, net_income_ttm: 5e8, pe: 20 } };
  const r = runComparison(c, "pe");
  // 100M price-equivalent shares; median 30x × $500M = $15B → $150.
  assert.equal(r.base, 150);
  assert.equal(r.low, 100);
  assert.equal(r.high, 200);
  assert.ok(r.sources.some((s) => /Payment networks and processors \(similar companies picked by hand\)/.test(s.detail)));
});

import { ledgerSections, sectionFor } from "./ledger.js";
test("result inputs fall into ledger sections", () => {
  assert.equal(sectionFor("Revenue (last 12 months)"), "Company figures");
  assert.equal(sectionFor("Total debt"), "Company figures");
  assert.equal(sectionFor("Discount rate: what the company's money costs each year (WACC)"), "Assumptions");
  assert.equal(sectionFor("Revenue growth, years 1–5"), "Assumptions");
  assert.equal(sectionFor("Actual revenue growth, last 5 years (per year)"), "Track record");
  assert.equal(sectionFor("Payout ratio (dividends ÷ profit)"), "Track record");
  assert.equal(sectionFor("Similar companies' P/E: low / middle / high"), "Peer group");
  assert.equal(sectionFor("This company's P/E"), "Peer group");
  assert.equal(sectionFor("Revenue growth the current price assumes (each year, 5 years)"), "Calculation");
  assert.equal(sectionFor("Cycle-average P/E at the current price"), "Calculation");
  const s = ledgerSections([{ label: "Total debt" }, { label: "Tax rate" }, { label: "Shares outstanding" }]);
  assert.deepEqual(s.map((x) => [x.title, x.rows.length]), [["Company figures", 2], ["Assumptions", 1]]);
});
