import test from "node:test";
import assert from "node:assert/strict";
import { parseTickersExchange, pickListings, classifySubmission, recentFilings } from "./universe.js";
import { classifySic, isFinancialSic, percentile, computeGroupStats, resolveBenchmark } from "./sectors.js";
import { fundamentalMetrics, priceMetrics } from "./metrics.js";
import { isPriceStale, tradingDaysBetween, filingStatus } from "./staleness.js";
import { RateLimiter, limitedGet } from "./http.js";
import { createSecClient, parseDailyIndex, URLS } from "./sec.js";
import { createFinnhubClient, toFinnhubSymbol } from "./finnhub.js";
import { estimateStorage } from "./estimate.js";

// ── Universe ──

const submission = ({ sic = 3571, name = "Acme Corp", forms, fye = "1231" }) => ({
  name, sic: String(sic), fiscalYearEnd: fye,
  filings: {
    recent: {
      accessionNumber: forms.map((_, i) => `0000000000-26-00000${i}`),
      form: forms.map((f) => f[0]),
      filingDate: forms.map((f) => f[1]),
      reportDate: forms.map((f) => f[2] || ""),
    },
  },
});
const TODAY = { today: "2026-12-05" };

test("foreign filers (20-F, 40-F) are excluded; a company that switched to 10-K is included", () => {
  const twentyF = classifySubmission(submission({ forms: [["6-K", "2026-11-01"], ["20-F", "2026-04-01", "2025-12-31"]] }), TODAY);
  assert.deepEqual([twentyF.include, twentyF.reason], [false, "foreign filer (20-F)"]);

  const fortyF = classifySubmission(submission({ forms: [["40-F", "2026-03-01", "2025-12-31"]] }), TODAY);
  assert.deepEqual([fortyF.include, fortyF.reason], [false, "foreign filer (40-F)"]);

  const switched = classifySubmission(submission({
    forms: [["10-Q", "2026-11-05", "2026-09-30"], ["10-K", "2026-03-01", "2025-12-31"], ["20-F", "2025-04-01", "2024-12-31"]],
  }), TODAY);
  assert.equal(switched.include, true);
  assert.deepEqual([switched.last10kFiled, switched.last10qFiled, switched.lastPeriodEnd], ["2026-03-01", "2026-11-05", "2026-09-30"]);
});

test("blank check companies, funds/ETFs and companies with no recent 10-K/10-Q are excluded", () => {
  const recent = [["10-Q", "2026-11-05", "2026-09-30"]];
  assert.match(classifySubmission(submission({ sic: 6770, forms: recent }), TODAY).reason, /blank check/);
  assert.match(classifySubmission(submission({ sic: 6221, forms: recent }), TODAY).reason, /fund or ETF/);
  assert.match(classifySubmission(submission({ sic: 6726, forms: recent }), TODAY).reason, /fund or ETF/);
  assert.match(classifySubmission(submission({ name: "Gold Shares ETF", sic: 0, forms: recent }), TODAY).reason, /ETF/);
  assert.match(classifySubmission(submission({ forms: [["10-K", "2024-03-01", "2023-12-31"]] }), TODAY).reason, /last 18 months/);
});

test("only NYSE and Nasdaq listings are kept, one primary ticker per company", () => {
  const rows = parseTickersExchange({
    fields: ["cik", "name", "ticker", "exchange"],
    data: [
      [1, "Big Co", "BIGC", "Nasdaq"],
      [1, "Big Co", "BIGCP", "Nasdaq"],
      [2, "Pref Co", "PRF-PA", "NYSE"],
      [2, "Pref Co", "PRF", "NYSE"],
      [3, "Pink Co", "PINK", "OTC"],
      [4, "Cboe Co", "CBO", "CBOE"],
      [5, "No Exchange", "NOEX", null],
    ],
  });
  const listings = pickListings(rows);
  assert.deepEqual([...listings.keys()].sort(), [1, 2]);
  assert.equal(listings.get(1).ticker, "BIGC");
  assert.equal(listings.get(2).ticker, "PRF"); // plain ticker over the preferred share
});

test("banks and insurers are flagged as financial; brokers and REITs are not", () => {
  const bank = classifySubmission(submission({ sic: 6021, forms: [["10-Q", "2026-11-05"]] }), TODAY);
  assert.deepEqual([bank.isFinancial, bank.industry, bank.sector], [true, "Banks", "Financials"]);
  assert.equal(isFinancialSic(6035), true);  // savings institution
  assert.equal(isFinancialSic(6141), true);  // personal credit
  assert.equal(isFinancialSic(6331), true);  // property & casualty insurance
  assert.equal(isFinancialSic(6411), true);  // insurance agents
  assert.equal(isFinancialSic(6211), false); // broker-dealer
  assert.equal(isFinancialSic(6798), false); // REIT
  assert.deepEqual(classifySic(6798), { industry: "REITs", sector: "Real Estate" });
  assert.deepEqual(classifySic(2834), { industry: "Pharmaceuticals & Biotechnology", sector: "Health Care" });
  assert.deepEqual(classifySic(7372), { industry: "Software & IT Services", sector: "Information Technology" });
  assert.deepEqual(classifySic(null), { industry: "Other", sector: "Other" });
});

test("recent filings are listed with form, date and period", () => {
  const f = recentFilings(submission({ forms: [["10-Q", "2026-11-05", "2026-09-30"], ["4", "2026-11-06"]] }), new Set(["10-Q"]));
  assert.deepEqual(f, [{ accession: "0000000000-26-000000", form: "10-Q", filed: "2026-11-05", report_date: "2026-09-30" }]);
});

// ── Sector percentiles ──

test("percentiles use linear interpolation (Excel PERCENTILE.INC), checked by hand", () => {
  const nine = [2, 4, 6, 8, 10, 12, 14, 16, 18];
  assert.equal(percentile(nine, 0.25), 6);   // position 2
  assert.equal(percentile(nine, 0.5), 10);   // position 4
  assert.equal(percentile(nine, 0.75), 14);  // position 6
  const four = [10, 20, 30, 40];
  assert.equal(percentile(four, 0.25), 17.5); // position 0.75 → 10 + 0.75 × 10
  assert.equal(percentile(four, 0.5), 25);    // position 1.5
  assert.equal(percentile(four, 0.75), 32.5); // position 2.25 → 30 + 0.25 × 10
  assert.equal(percentile([7], 0.75), 7);
  assert.equal(percentile([], 0.5), null);
});

test("group stats exclude negative or zero multiples and missing values, and count n", () => {
  const rows = [
    { industry: "Software", sector: "IT", pe: -5, ev_ebitda: 10, gross_margin: 0.8 },
    { industry: "Software", sector: "IT", pe: 0, ev_ebitda: -3, gross_margin: -0.1 },
    { industry: "Software", sector: "IT", pe: 20, ev_ebitda: null, gross_margin: 0.6 },
    { industry: "Software", sector: "IT", pe: 40, ev_ebitda: 30, gross_margin: null },
  ];
  const stats = computeGroupStats(rows);
  const get = (level, metric) => stats.find((s) => s.level === level && s.metric === metric);
  assert.deepEqual(
    (({ p25, median, p75, n }) => ({ p25, median, p75, n }))(get("industry", "pe")),
    { p25: 25, median: 30, p75: 35, n: 2 } // only 20 and 40
  );
  assert.equal(get("industry", "ev_ebitda").n, 2);       // 10 and 30
  assert.equal(get("industry", "gross_margin").n, 3);    // negative margins are valid data
  assert.equal(get("sector", "pe").n, 2);
});

test("the industry is used when it has at least 8 companies, otherwise the sector", () => {
  const stats = [
    { level: "industry", group_name: "Semis", metric: "pe", median: 30, n: 7 },
    { level: "industry", group_name: "Software", metric: "pe", median: 40, n: 8 },
    { level: "sector", group_name: "IT", metric: "pe", median: 25, n: 60 },
  ];
  assert.equal(resolveBenchmark(stats, { industry: "Semis", sector: "IT" }, "pe").level, "sector");
  assert.equal(resolveBenchmark(stats, { industry: "Software", sector: "IT" }, "pe").level, "industry");
  assert.equal(resolveBenchmark(stats, { industry: "Unknown", sector: "IT" }, "pe").group_name, "IT");
  assert.equal(resolveBenchmark(stats, { industry: "X", sector: "Y" }, "pe"), null);
});

// ── Derived metrics ──

const p = (values, end) => ({ end, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v }])) });
const TTM = p({
  revenue: 1000, gross_profit: 400, operating_income: 200, net_income: 120, income_tax: 30, d_and_a: 50,
  operating_cash_flow: 250, capex: 80, cash: 100, total_debt: 300, total_equity: 500, eps_diluted: 6,
}, "2026-09-30");

test("derived metrics match hand calculations", () => {
  const m = fundamentalMetrics({ ttm: TTM, fyLatest: p({ revenue: 1000 }, "2025-12-31"), fyPrior: p({ revenue: 800 }, "2024-12-31"), isFinancial: false });
  assert.equal(m.ebitda_ttm, 250);           // 200 + 50
  assert.equal(m.fcf_ttm, 170);              // 250 − 80
  assert.equal(m.gross_margin, 0.4);
  assert.equal(m.operating_margin, 0.2);
  assert.equal(m.net_margin, 0.12);
  // tax rate 30 / (120 + 30) = 20%; NOPAT 200 × 0.8 = 160; invested capital 300 + 500 − 100 = 700
  // Invested capital: debt 300 + equity 500 − cash beyond operating cash (100 − 2% × 1000).
  assert.ok(Math.abs(m.roic - 160 / 720) < 1e-12);
  assert.equal(m.revenue_growth, 0.25);      // 1000 / 800 − 1

  const pm = priceMetrics(m, { price: 50, sharesOutstanding: 20, isFinancial: false });
  assert.equal(pm.market_cap, 1000);         // 50 × 20
  assert.equal(pm.enterprise_value, 1200);   // 1000 + 300 − 100
  assert.ok(Math.abs(pm.pe - 50 / 6) < 1e-12);
  assert.equal(pm.ev_ebitda, 4.8);           // 1200 / 250
  assert.equal(pm.ev_sales, 1.2);            // 1200 / 1000
});

test("meaningless metrics are left empty", () => {
  const loss = p({ revenue: 1000, eps_diluted: -2, operating_income: -50, d_and_a: 10, cash: 100, total_debt: 0 }, "2026-09-30");
  const m = fundamentalMetrics({ ttm: loss, isFinancial: false });
  const pm = priceMetrics(m, { price: 10, sharesOutstanding: 100, isFinancial: false });
  assert.equal(pm.pe, null);          // negative EPS
  assert.equal(pm.ev_ebitda, null);   // negative EBITDA
  assert.equal(pm.enterprise_value, 900); // market cap 1000 + debt 0 − cash 100
  assert.equal(pm.ev_sales, 0.9);         // 900 / 1000: EV/Sales still applies with negative EBITDA

  const bank = fundamentalMetrics({ ttm: TTM, isFinancial: true });
  assert.equal(bank.roic, null);
  const bankPm = priceMetrics(bank, { price: 50, sharesOutstanding: 20, isFinancial: true });
  assert.deepEqual([bankPm.enterprise_value, bankPm.ev_ebitda, bankPm.ev_sales], [null, null, null]);
  assert.ok(bankPm.pe > 0); // P/E still applies to banks

  // Non-consecutive fiscal years: no growth figure.
  const gap = fundamentalMetrics({ ttm: TTM, fyLatest: p({ revenue: 1000 }, "2025-12-31"), fyPrior: p({ revenue: 800 }, "2023-12-31") });
  assert.equal(gap.revenue_growth, null);
  // Missing shares: no market cap or EV.
  assert.equal(priceMetrics(m, { price: 10, sharesOutstanding: null }).market_cap, null);
});

// ── Stale data ──

test("prices older than 2 trading days are stale (weekends and NYSE holidays don't count)", () => {
  assert.equal(tradingDaysBetween("2026-12-04", "2026-12-07"), 1);  // Fri → Mon
  assert.equal(isPriceStale("2026-12-04T21:00:00Z", new Date("2026-12-07T08:00:00Z")), false);
  assert.equal(isPriceStale("2026-12-04T21:00:00Z", new Date("2026-12-09T08:00:00Z")), true);   // Mon, Tue, Wed
  assert.equal(tradingDaysBetween("2026-11-25", "2026-11-30"), 2);  // Thanksgiving (Thu 26th) skipped
  assert.equal(isPriceStale(null), true);
});

test("a company is overdue when its next 10-Q or 10-K is past the SEC deadline plus grace", () => {
  const q = filingStatus({ lastPeriodEnd: "2026-06-30", fiscalYearEnd: "1231", now: new Date("2026-11-25T00:00:00Z") });
  assert.deepEqual([q.nextPeriodEnd, q.expectedForm, q.dueBy, q.overdue], ["2026-09-30", "10-Q", "2026-11-14", true]);
  assert.equal(filingStatus({ lastPeriodEnd: "2026-06-30", fiscalYearEnd: "1231", now: new Date("2026-11-16T00:00:00Z") }).overdue, false);

  const k = filingStatus({ lastPeriodEnd: "2026-09-30", fiscalYearEnd: "1231", now: new Date("2027-03-10T00:00:00Z") });
  assert.deepEqual([k.nextPeriodEnd, k.expectedForm, k.dueBy, k.overdue], ["2026-12-31", "10-K", "2027-03-31", false]);
  assert.equal(filingStatus({ lastPeriodEnd: null }).overdue, false);
});

// ── Network clients (all mocked) ──

function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

test("the SEC client sends the User-Agent and stays under 10 requests per second", async () => {
  const clock = fakeClock();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, at: clock.now(), ua: init.headers["User-Agent"] });
    return { ok: true, status: 200, json: async () => ({ ok: 1 }) };
  };
  const sec = createSecClient({ userAgent: "FinModel AI test@example.com", fetchImpl, ...clock });
  for (let i = 0; i < 30; i++) await sec.submissions(320193);
  assert.ok(calls.every((c) => c.ua === "FinModel AI test@example.com"));
  assert.equal(calls[0].url, "https://data.sec.gov/submissions/CIK0000320193.json");
  for (let i = 10; i < calls.length; i++) {
    assert.ok(calls[i].at - calls[i - 10].at >= 1000, "no more than 10 requests in any second");
  }
  assert.throws(() => createSecClient({ userAgent: "" }), /SEC_USER_AGENT/);
});

test("rate-limited requests retry after 429 and 5xx, and 404 returns null", async () => {
  const clock = fakeClock();
  const limiter = new RateLimiter(100, clock);
  const statuses = [429, 503, 200];
  const fetchImpl = async () => {
    const status = statuses.shift();
    return { ok: status === 200, status, headers: { get: () => null }, json: async () => ({ done: true }) };
  };
  assert.deepEqual(await limitedGet("u", { limiter, fetchImpl, sleep: clock.sleep }), { done: true });
  const notFound = async () => ({ ok: false, status: 404, headers: { get: () => null } });
  assert.equal(await limitedGet("u", { limiter, fetchImpl: notFound, sleep: clock.sleep }), null);
  const forbidden = async () => ({ ok: false, status: 403, headers: { get: () => null } });
  await assert.rejects(() => limitedGet("u", { limiter, fetchImpl: forbidden, sleep: clock.sleep }), /HTTP 403/);
});

test("Finnhub: key in a header (never the URL), share-class symbols converted, free-tier pacing", async () => {
  const clock = fakeClock();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, at: clock.now(), headers: init.headers });
    const unknown = url.includes("NOPE");
    return { ok: true, status: 200, json: async () => (unknown ? { c: 0, t: 0 } : { c: 123.45, t: 1764882000 }) };
  };
  const fh = createFinnhubClient({ apiKey: "SECRET-KEY", fetchImpl, ...clock });
  const q = await fh.quote("BRK-B");
  assert.equal(q.price, 123.45);
  assert.equal(q.time, new Date(1764882000 * 1000).toISOString());
  assert.equal(await fh.quote("NOPE"), null);
  assert.ok(calls[0].url.includes("symbol=BRK.B"));
  assert.ok(calls.every((c) => !c.url.includes("SECRET-KEY") && c.headers["X-Finnhub-Token"] === "SECRET-KEY"));
  for (let i = 0; i < 59; i++) await fh.quote("AAPL");
  assert.ok(calls[60].at - calls[0].at >= 60000, "no more than 60 calls a minute");
  assert.equal(toFinnhubSymbol("BF-B"), "BF.B");
});

test("the SEC daily index is parsed into filings", () => {
  const text = [
    "Description:           Daily Index of EDGAR Dissemination Feed by Company Name",
    "CIK|Company Name|Form Type|Date Filed|Filename",
    "--------------------------------------------------------------------------------",
    "320193|Apple Inc.|10-K|20261031|edgar/data/320193/0000320193-26-000026.txt",
    "19617|JPMORGAN CHASE & CO|8-K|20261031|edgar/data/19617/0000019617-26-000123.txt",
    "garbage line",
  ].join("\n");
  assert.deepEqual(parseDailyIndex(text), [
    { cik: 320193, name: "Apple Inc.", form: "10-K", filed: "2026-10-31", accession: "0000320193-26-000026" },
    { cik: 19617, name: "JPMORGAN CHASE & CO", form: "8-K", filed: "2026-10-31", accession: "0000019617-26-000123" },
  ]);
  assert.deepEqual(parseDailyIndex(null), []);
  assert.equal(URLS.dailyIndex("2026-12-04"), "https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/master.20261204.idx");
});

test("the full-universe storage estimate fits the 500 MB free plan", () => {
  const e = estimateStorage({ companies: 6500 });
  assert.ok(e.totalMb < 250, `estimate ${e.totalMb} MB`);
  assert.ok(e.byTable.financials > 10);
});
