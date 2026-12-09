import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseCoverPage, adsRatioFromTitle, marketCapFromClasses, shareCountMismatch, normalizeSymbol,
  instanceUrl, latestPeriodicFiling, loadShareAdjustments, incorporatedOutsideUS, symbolCandidates,
} from "./shareClasses.js";
import { priceMetrics } from "./metrics.js";
import { latestPublicFloat } from "./xbrl.js";
import { parseTickersExchange, pickListings, preferredOnlyListings, isPreferredTicker } from "./universe.js";
import { indexDatesToCheck, advanceProcessedThrough } from "./sec.js";
import { loadSectorOverrides } from "./sectors.js";

// ── Cover page fixtures (shaped like EDGAR's extracted XBRL instances) ──

const ctx = (id, member, instant = "2026-10-21") => `
  <context id="${id}"><entity><identifier scheme="http://www.sec.gov/CIK">0001652044</identifier>
  ${member ? `<segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">${member}</xbrldi:explicitMember></segment>` : ""}
  </entity><period>${instant ? `<instant>${instant}</instant>` : "<startDate>2026-07-01</startDate><endDate>2026-09-30</endDate>"}</period></context>`;

// Alphabet: A and C listed (GOOGL, GOOG), B unlisted, plus listed preferred depositary shares.
const ALPHABET = `<xbrl>
  ${ctx("c-1", null, null)}${ctx("c-2", "us-gaap:CommonClassAMember", null)}${ctx("c-3", "goog:CapitalClassCMember", null)}
  ${ctx("c-4", "goog:DepositarySharesSeriesAMember", null)}
  ${ctx("c-28", "us-gaap:CommonClassAMember")}${ctx("c-29", "us-gaap:CommonClassBMember")}${ctx("c-30", "goog:CapitalClassCMember")}
  <dei:Security12bTitle contextRef="c-2">Class&#160;A Common Stock, $0.001 par value</dei:Security12bTitle>
  <dei:TradingSymbol contextRef="c-2">GOOGL</dei:TradingSymbol>
  <dei:TradingSymbol contextRef="c-3">GOOG</dei:TradingSymbol>
  <dei:Security12bTitle contextRef="c-4">Depositary Shares, each representing a 1/20th interest in a share of Series A Preferred Stock</dei:Security12bTitle>
  <dei:TradingSymbol contextRef="c-4">GOOGM</dei:TradingSymbol>
  <dei:EntityCommonStockSharesOutstanding contextRef="c-28" unitRef="shares">5888000000</dei:EntityCommonStockSharesOutstanding>
  <dei:EntityCommonStockSharesOutstanding contextRef="c-29" unitRef="shares">827000000</dei:EntityCommonStockSharesOutstanding>
  <dei:EntityCommonStockSharesOutstanding contextRef="c-30" unitRef="shares">5579000000</dei:EntityCommonStockSharesOutstanding>
</xbrl>`;

const BERKSHIRE = `<xbrli:xbrl>
  <xbrli:context id="A_sym"><xbrli:entity><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:CommonClassAMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:startDate>2026-07-01</xbrli:startDate><xbrli:endDate>2026-09-30</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:context id="B_sym"><xbrli:entity><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:CommonClassBMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:startDate>2026-07-01</xbrli:startDate><xbrli:endDate>2026-09-30</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:context id="A_sh"><xbrli:entity><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:CommonClassAMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2026-10-28</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:context id="B_sh"><xbrli:entity><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementClassOfStockAxis">us-gaap:CommonClassBMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2026-10-28</xbrli:instant></xbrli:period></xbrli:context>
  <dei:TradingSymbol contextRef="A_sym">BRK.A</dei:TradingSymbol>
  <dei:TradingSymbol contextRef="B_sym">BRK.B</dei:TradingSymbol>
  <dei:EntityCommonStockSharesOutstanding contextRef="A_sh" unitRef="shares">480476</dei:EntityCommonStockSharesOutstanding>
  <dei:EntityCommonStockSharesOutstanding contextRef="B_sh" unitRef="shares">1403805594</dei:EntityCommonStockSharesOutstanding>
</xbrli:xbrl>`;

const ADS_COMPANY = `<xbrl>
  ${ctx("c-1", null, null)}${ctx("c-5", null)}
  <dei:Security12bTitle contextRef="c-1">American Depositary Shares, each representing 13 Ordinary Shares, par value $0.0001 per share</dei:Security12bTitle>
  <dei:TradingSymbol contextRef="c-1">ONC</dei:TradingSymbol>
  <dei:EntityCommonStockSharesOutstanding contextRef="c-5" unitRef="shares">1484939031</dei:EntityCommonStockSharesOutstanding>
</xbrl>`;

test("cover page: every share class, with trading symbols for the listed ones", () => {
  const p = parseCoverPage(ALPHABET);
  assert.equal(p.asOf, "2026-10-21");
  assert.equal(p.adsRatio, null);
  assert.deepEqual(p.classes.map((c) => [c.member, c.shares, c.symbol]), [
    ["us-gaap:CommonClassAMember", 5888000000, "GOOGL"],
    ["us-gaap:CommonClassBMember", 827000000, null],      // unlisted
    ["goog:CapitalClassCMember", 5579000000, "GOOG"],
  ]); // the preferred depositary shares have no share count, so they're not a class here

  const b = parseCoverPage(BERKSHIRE);
  assert.deepEqual(b.classes.map((c) => [c.shares, c.symbol]), [[480476, "BRK.A"], [1403805594, "BRK.B"]]);
});

test("cover page: a single-class company and an ADS ratio", () => {
  const p = parseCoverPage(ADS_COMPANY);
  assert.deepEqual(p.classes.map((c) => [c.member, c.shares, c.symbol]), [[null, 1484939031, "ONC"]]);
  assert.equal(p.adsRatio, 13);
});

test("ADS ratios are read from the security title; preferred depositary shares aren't ADSs", () => {
  assert.equal(adsRatioFromTitle("American Depositary Shares, each representing 13 Ordinary Shares"), 13);
  assert.equal(adsRatioFromTitle("American Depositary Shares, each representing thirteen (13) ordinary shares"), 13);
  assert.equal(adsRatioFromTitle("American Depositary Shares, each representing 80,000 Ordinary Shares"), 80000);
  assert.equal(adsRatioFromTitle("American Depositary Shares, each of which represents ten ordinary shares"), 10);
  assert.equal(adsRatioFromTitle("Depositary Shares, each representing a 1/20th interest in a share of Series A Preferred Stock"), null);
  assert.equal(adsRatioFromTitle("Class A Common Stock"), null);
});

// ── Market cap across share classes ──

const quotes = (o) => new Map(Object.entries(o).map(([k, v]) => [normalizeSymbol(k), v]));

test("Alphabet: Class A and B at the GOOGL price, Class C at the GOOG price", () => {
  const { classes } = parseCoverPage(ALPHABET);
  const r = marketCapFromClasses({ classes, primaryTicker: "GOOGL", quotes: quotes({ GOOGL: 280, GOOG: 282 }) });
  assert.equal(r.marketCap, 5888000000 * 280 + 827000000 * 280 + 5579000000 * 282);
  assert.deepEqual(r.detail.map((d) => d.priced), ["own", "primary", "own"]);
});

test("Berkshire: Class A at the BRK-A price and Class B at the BRK-B price (dot and dash tickers match)", () => {
  const { classes } = parseCoverPage(BERKSHIRE);
  const r = marketCapFromClasses({ classes, primaryTicker: "BRK-B", quotes: quotes({ "BRK-B": 500, "BRK-A": 750000 }) });
  assert.equal(r.marketCap, 480476 * 750000 + 1403805594 * 500);
  // Counting only the primary class would have understated it by a third.
  assert.ok(r.marketCap > 1403805594 * 500 * 1.4);
});

test("unlisted classes use their conversion ratio when one is configured (Visa)", () => {
  const classes = [
    { member: "us-gaap:CommonClassAMember", shares: 1000, symbol: "V" },
    { member: "v:CommonClassB1Member", shares: 100, symbol: null },
    { member: "us-gaap:CommonClassCMember", shares: 10, symbol: null },
  ];
  const conversions = { "v:CommonClassB1Member": 1.54, "us-gaap:CommonClassCMember": 4 };
  const r = marketCapFromClasses({ classes, primaryTicker: "V", quotes: quotes({ V: 300 }), conversions });
  assert.ok(Math.abs(r.marketCap - (1000 * 300 + 100 * 300 * 1.54 + 10 * 300 * 4)) < 1e-6);
  assert.equal(r.detail[1].priced, "primary × 1.54");
});

test("ADS companies: ordinary shares are divided by the ADS ratio", () => {
  const { classes, adsRatio } = parseCoverPage(ADS_COMPANY);
  const r = marketCapFromClasses({ classes, primaryTicker: "ONC", quotes: quotes({ ONC: 300 }), adsRatio });
  assert.ok(Math.abs(r.marketCap - (1484939031 / 13) * 300) < 1);
  assert.equal(marketCapFromClasses({ classes, primaryTicker: "ONC", quotes: new Map() }).marketCap, null);
});

test("a market cap over 20× the public float is flagged as a share-count mismatch", () => {
  assert.equal(shareCountMismatch(666e9, 20e9), true);   // ONC before the ADS fix
  assert.equal(shareCountMismatch(51e9, 20e9), false);   // after
  assert.equal(shareCountMismatch(100e9, null), false);  // no float: can't tell
});

test("the latest public float comes from the newest 10-K cover", () => {
  const cf = { facts: { dei: { EntityPublicFloat: { units: { USD: [
    { end: "2024-06-28", val: 18e9, accn: "A", form: "10-K", filed: "2025-02-20" },
    { end: "2025-06-30", val: 20e9, accn: "B", form: "10-K", filed: "2026-02-20" },
  ] } } } } };
  assert.deepEqual(latestPublicFloat(cf), { value: 20e9, asOf: "2025-06-30", accn: "B" });
  assert.equal(latestPublicFloat({}), null);
});

// ── P/E and the other price metrics ──

const fund = { eps_ttm: 2, net_income_ttm: 500, revenue_ttm: 2000, ebitda_ttm: 700, total_debt: 100, cash: 50 };

test("several share classes: P/E = market cap ÷ net income, not a per-class EPS", () => {
  const pm = priceMetrics(fund, { price: 10, marketCap: 8000, multiClass: true, isFinancial: false });
  assert.equal(pm.market_cap, 8000);
  assert.equal(pm.pe, 16); // 8000 / 500
  assert.equal(pm.enterprise_value, 8050);
});

test("ADS: P/E = price ÷ (EPS per ordinary share × ratio)", () => {
  // Net income consistent with EPS: 2 per ordinary share × 1,300 shares.
  const pm = priceMetrics({ ...fund, net_income_ttm: 2600 }, { price: 260, sharesOutstanding: 1300, adsRatio: 13, isFinancial: false });
  assert.equal(pm.market_cap, 26000);   // 260 × 1300 / 13
  assert.equal(pm.pe, 10);              // 260 / (2 × 13)
});

test("a market cap far above the public float is kept, with a warning", () => {
  // Floats are measured once a year and can be stale, misreported, or small
  // because insiders own most shares, so the check never blanks the value.
  const pm = priceMetrics(fund, { price: 10, marketCap: 8000, warning: "market cap is over 20x the latest public float", isFinancial: false });
  assert.equal(pm.market_cap, 8000);
  assert.ok(pm.pe > 0);
  assert.match(pm.valuation_flag, /public float/);
  assert.equal(priceMetrics(fund, { price: 10, marketCap: 8000, isFinancial: false }).valuation_flag, null);
});

test("totals and non-class figures on the share-class axis aren't counted (BlackRock), and repeats count once (Paramount)", () => {
  const xml = `<xbrl>${ctx("s", null, null)}
    ${ctx("a", "us-gaap:CommonStockMember")}${ctx("b", "blk:FullyDilutedSharesMember")}${ctx("c", "blk:ExchangeableUnitsMember")}
    ${ctx("d", "us-gaap:SeriesBMandatoryConvertiblePreferredStockMember")}${ctx("e", "us-gaap:CommonStockMember")}
    <dei:TradingSymbol contextRef="s">BLK</dei:TradingSymbol>
    <dei:EntityCommonStockSharesOutstanding contextRef="a" unitRef="shares">154423421</dei:EntityCommonStockSharesOutstanding>
    <dei:EntityCommonStockSharesOutstanding contextRef="b" unitRef="shares">162030348</dei:EntityCommonStockSharesOutstanding>
    <dei:EntityCommonStockSharesOutstanding contextRef="c" unitRef="shares">7606927</dei:EntityCommonStockSharesOutstanding>
    <dei:EntityCommonStockSharesOutstanding contextRef="d" unitRef="shares">30000000</dei:EntityCommonStockSharesOutstanding>
    <dei:EntityCommonStockSharesOutstanding contextRef="e" unitRef="shares">154423421</dei:EntityCommonStockSharesOutstanding>
  </xbrl>`;
  assert.deepEqual(parseCoverPage(xml).classes.map((c) => [c.member, c.shares]), [["us-gaap:CommonStockMember", 154423421]]);
});

test("companies incorporated outside the US always get their cover page checked for an ADS ratio", () => {
  assert.equal(incorporatedOutsideUS("E9"), true);  // Cayman Islands
  assert.equal(incorporatedOutsideUS("L2"), true);  // Ireland
  assert.equal(incorporatedOutsideUS("DE"), false);
  assert.equal(incorporatedOutsideUS(""), false);
  assert.equal(incorporatedOutsideUS(undefined), false);
});

test("without EPS, P/E falls back to market cap ÷ net income", () => {
  const pm = priceMetrics({ ...fund, eps_ttm: null }, { price: 10, sharesOutstanding: 100, isFinancial: false });
  assert.equal(pm.pe, 2); // 1000 / 500
});

// ── Listings ──

test("preferred-only companies are left out; every listed common class is kept", () => {
  const rows = parseTickersExchange({
    fields: ["cik", "name", "ticker", "exchange"],
    data: [
      [1067983, "BERKSHIRE HATHAWAY INC", "BRK-B", "NYSE"],
      [1067983, "BERKSHIRE HATHAWAY INC", "BRK-A", "NYSE"],
      [1652044, "Alphabet Inc.", "GOOGL", "Nasdaq"],
      [1652044, "Alphabet Inc.", "GOOG", "Nasdaq"],
      [75488, "PACIFIC GAS & ELECTRIC CO", "PCG-PE", "NYSE"],
      [75488, "PACIFIC GAS & ELECTRIC CO", "PCG-PA", "NYSE"],
      [99, "Some REIT", "ABC", "NYSE"],
      [99, "Some REIT", "ABC-PA", "NYSE"],
    ],
  });
  const l = pickListings(rows);
  assert.equal(l.has(75488), false);
  assert.deepEqual(preferredOnlyListings(rows).map((r) => r.ticker), ["PCG-PE"]);
  assert.deepEqual([l.get(1067983).ticker, l.get(1067983).tickers], ["BRK-B", ["BRK-B", "BRK-A"]]);
  assert.deepEqual([l.get(1652044).ticker, l.get(1652044).tickers], ["GOOGL", ["GOOGL", "GOOG"]]);
  assert.deepEqual(l.get(99).tickers, ["ABC"]);
  assert.equal(isPreferredTicker("ETI-P"), true);
  assert.equal(isPreferredTicker("HEI-A"), false);
});

test("the cover page is read from the latest 10-K/10-Q's XBRL instance", () => {
  const sub = { filings: { recent: {
    form: ["8-K", "10-Q", "10-K"], accessionNumber: ["x", "0001652044-26-000084", "y"],
    filingDate: ["2026-11-01", "2026-10-29", "2026-02-01"], primaryDocument: ["a.htm", "goog-20260930.htm", "b.htm"],
  } } };
  const f = latestPeriodicFiling(sub);
  assert.equal(f.accession, "0001652044-26-000084");
  assert.equal(instanceUrl(1652044, f.accession, f.primaryDocument),
    "https://www.sec.gov/Archives/edgar/data/1652044/000165204426000084/goog-20260930_htm.xml");
});

// ── Nightly daily index tracking ──

test("a weekday index that isn't published yet is retried next run, not skipped", () => {
  // Wednesday run: Tuesday's index (12-08) isn't out yet.
  assert.deepEqual(indexDatesToCheck("2026-12-07", "2026-12-09"), ["2026-12-08"]);
  assert.equal(advanceProcessedThrough("2026-12-07", [{ date: "2026-12-08", found: false }], "2026-12-09"), "2026-12-07");
  // Thursday run: both days are checked and processed.
  assert.deepEqual(indexDatesToCheck("2026-12-07", "2026-12-10"), ["2026-12-08", "2026-12-09"]);
  assert.equal(advanceProcessedThrough("2026-12-07", [{ date: "2026-12-08", found: true }, { date: "2026-12-09", found: true }], "2026-12-10"), "2026-12-09");
});

test("weekends and old missing days count as handled; the first run starts at yesterday", () => {
  const results = [
    { date: "2026-12-05", found: false }, // Saturday
    { date: "2026-12-06", found: false }, // Sunday
    { date: "2026-12-07", found: true },
  ];
  assert.equal(advanceProcessedThrough("2026-12-04", results, "2026-12-08"), "2026-12-07");
  // Thanksgiving (no index) is no longer retried once it's more than 4 days old.
  assert.equal(advanceProcessedThrough("2026-11-25", [{ date: "2026-11-26", found: false }, { date: "2026-11-27", found: true }], "2026-12-01"), "2026-11-27");
  assert.deepEqual(indexDatesToCheck(null, "2026-12-09"), ["2026-12-08"]);
  assert.deepEqual(indexDatesToCheck("2026-12-08", "2026-12-09"), []);
});

// ── Configuration files ──

test("share adjustments: Visa's class conversion rates are configured", () => {
  const adj = loadShareAdjustments(JSON.parse(readFileSync(new URL("../../pipeline/share-adjustments.json", import.meta.url), "utf8")));
  assert.deepEqual(adj.get(1403161).conversions, {
    "v:CommonClassB1Member": 1.54, "v:CommonClassB2Member": 1.4924, "v:CommonClassB3Member": 1.4773, "us-gaap:CommonClassCMember": 4,
  });
});

test("the six reviewed sector overrides are in place", () => {
  const json = JSON.parse(readFileSync(new URL("../../pipeline/sector-overrides.json", import.meta.url), "utf8"));
  const o = loadSectorOverrides(json);
  const by = (t) => o.get(json.overrides.find((x) => x.ticker === t).cik);
  assert.equal(by("CSCO").industry, "Communications Equipment");
  assert.equal(by("ANET").industry, "Communications Equipment");
  assert.equal(by("PANW").industry, "Software & IT Services");
  assert.equal(by("IBM").industry, "Software & IT Services");
  assert.deepEqual([by("GE").industry, by("GE").sector], ["Aerospace & Defense", "Industrials"]);
  assert.deepEqual([by("LRCX").industry, by("LRCX").sector], ["Semiconductors & Electronic Components", "Information Technology"]);
  assert.deepEqual([by("SPCX").industry, by("SPCX").sector], ["Aerospace & Defense", "Industrials"]);
});

test("class tickers written without a separator are retried in separated form (BFA → BF-A)", () => {
  assert.deepEqual(symbolCandidates("BFA"), ["BFA", "BF-A"]);
  assert.deepEqual(symbolCandidates("BFB"), ["BFB", "BF-B"]);
  assert.deepEqual(symbolCandidates("WSOB"), ["WSOB", "WSO-B"]);
  assert.deepEqual(symbolCandidates("BRK.A"), ["BRK-A"]);   // already separated
  assert.deepEqual(symbolCandidates("V"), ["V"]);           // too short to be a class ticker
  assert.deepEqual(symbolCandidates("9688"), ["9688"]);
});
