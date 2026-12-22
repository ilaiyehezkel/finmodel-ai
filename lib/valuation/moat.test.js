import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { taxRate, returnsByYear, returnsSummary, pricingPower, headlineFacts, moatNumbers, moatExtras, stats, trendText, balanceSheetNotes, consistentGross, marginPeers, withPeers, debtAt, clearingMoney, goodwillGap, capPct } from "./moat.js";
import { scaleWithoutCount, mergeSegmentItems, segmentFilterSystem, accountingEntry, MOAT_TOPIC, tenKSections, candidateSentences, validItems, combineEvidence, textIndex, byType, MIN_SECTIONS_CHARS, FILTER_SYSTEM, EXTRACT_SYSTEM, isTableRow, applyVerify, verifyInput, VERIFY_SYSTEM, growthOnly } from "./moatEvidence.js";
import { exhibit13Name } from "./moatStore.js";
import { cleanMoatView, viewOutdated } from "./moatViews.js";
import { MOAT_TYPES, MOAT_NOTE, FINANCIAL_NOTE } from "./moatContent.js";
import { hasForbiddenWords, MOAT_VERDICT_WORDS, FORBIDDEN_WORDS, ALLOWED_PHRASES } from "./wording.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const row = (end, o = {}) => ({ period_end: end, fiscal_year: Number(end.slice(0, 4)), revenue: 1000, gross_profit: 600, operating_income: 200, net_income: 150, income_tax: 40, total_equity: 800, total_debt: 300, cash: 100, short_term_investments: 0, capex: 50, ...o });

test("tax rate: effective, clamped to 0–35%, 21% when missing or distorted", () => {
  close(taxRate({ income_tax: 20, net_income: 80 }, 100).rate, 0.2);
  assert.equal(taxRate({ income_tax: 45, net_income: 55 }, 100).rate, 0.35);
  assert.equal(taxRate({ income_tax: -5, net_income: 105 }, 100).rate, 0);
  assert.deepEqual([taxRate({ income_tax: 70, net_income: 30 }, 100).rate, taxRate({ income_tax: 70, net_income: 30 }, 100).source], [0.21, "fallback"]);
  assert.equal(taxRate({ income_tax: 5, net_income: -50 }, -45).why, "pretax loss");
  assert.equal(taxRate({ net_income: 10 }, null).rate, 0.21);
  // Pretax from net income + tax when the pretax tag is missing.
  close(taxRate({ income_tax: 25, net_income: 75 }, null).rate, 0.25);
});

test("ROIC: NOPAT over average invested capital with leases, minus cash beyond operating cash", () => {
  const fy = [row("2023-12-31"), row("2024-12-31", { total_equity: 900, short_term_investments: 50 })];
  const extras = { leases: { "2023-12-31": 100, "2024-12-31": 120 }, pretax: { "2024-12-31": 190 } };
  const [y] = returnsByYear(fy, extras);
  close(y.taxRate, 40 / 190);
  close(y.nopat, 200 * (1 - 40 / 190));
  // Operating cash (2% of sales, 20) stays in invested capital.
  close(y.icStart, 800 + 300 + 100 - (100 - 20));
  close(y.icEnd, 900 + 300 + 120 - (100 + 50 - 20));
  close(y.roic, y.nopat / ((1120 + 1190) / 2));
  // Dividends declared but unpaid aren't spare cash either.
  const [d] = returnsByYear([row("2023-12-31"), row("2024-12-31", { dividends_payable: 30 })]);
  close(d.icEnd, 800 + 300 - (100 - 20 - 30));
  const s = returnsSummary([y], 0.08);
  assert.equal(s.beat, 1);
  close(s.avgSpread, y.roic - 0.08);
});

test("ROIC is left out, with the reason, when it can't be calculated reliably", () => {
  const neg = returnsByYear([row("2023-12-31", { total_equity: 10, total_debt: 0, cash: 500 }), row("2024-12-31", { total_equity: 10, total_debt: 0, cash: 500 })]);
  assert.equal(neg[0].roic, undefined);
  assert.match(neg[0].unreliable, /invested capital was negative/);
  // Acquisition years are shown, with a note.
  const acq = returnsByYear([row("2023-12-31"), row("2024-12-31")], { acquisitions: { "2024-12-31": 400 } });
  assert.ok(acq[0].roic > 0);
  assert.match(acq[0].note, /^includes about \$400 of acquisitions that year \(39% of starting invested capital\)/);
  const gw = returnsByYear([row("2023-12-31"), row("2024-12-31")], { goodwill: { "2023-12-31": 100, "2024-12-31": 500 } });
  assert.match(gw[0].note, /acquisitions/);
  const noOp = returnsByYear([row("2023-12-31"), row("2024-12-31", { operating_income: null })]);
  assert.equal(noOp[0].unreliable, "operating income not reported");
  const debtGap = returnsByYear([row("2023-12-31", { total_debt: null }), row("2024-12-31")]);
  assert.match(debtGap[0].unreliable, /total debt couldn't be read at the start of the year/);
  // No figure in either year: unread, unless the latest balance sheet was
  // read and has no debt, and no year shows any.
  const none = [row("2023-12-31", { total_debt: null }), row("2024-12-31", { total_debt: null })];
  assert.match(returnsByYear(none)[0].unreliable, /couldn't be read at the start or end/);
  assert.ok(returnsByYear(none, {}, { latestDebt: 0 })[0].roic > 0);
  assert.equal(returnsByYear(none, {}, { latestDebt: 500 })[0].roic, undefined);
  assert.equal(returnsByYear([row("2022-12-31"), ...none], {}, { latestDebt: 0 })[1].roic, undefined);
  const s = returnsSummary([...neg, ...acq], 0.08);
  assert.equal(s.usable, 1);
  assert.equal(s.skipped.length, 1);
});

test("banks and insurers: return on equity against the cost of equity", () => {
  const fy = [row("2023-12-31", { operating_income: null }), row("2024-12-31", { operating_income: null, total_equity: 1000 })];
  const n = moatNumbers({ fy, rates: { wacc: 0.07, costOfEquity: 0.1, reasons: {} }, isFinancial: true, ticker: "BNK" });
  close(n.returns.years[0].roe, 150 / 900);
  assert.equal(n.hurdle.value, 0.1);
  assert.equal(n.hurdle.label, "cost of equity");
  assert.match(headlineFacts(n)[0], /^It earned more on shareholders' money than they expect \(10\.0% a year\) in 1 of 1 years$/);
  assert.match(FINANCIAL_NOTE, /return on equity/);
});

test("negative equity from buybacks is explained", () => {
  const fy = [row("2024-12-31"), row("2025-12-31", { total_equity: -1.8e9 })];
  const [note] = balanceSheetNotes(fy, {}, "MCD");
  assert.equal(note.id, "negative-equity");
  assert.match(note.text, /buybacks and dividends/);
});

test("margins: spread, trend and headline wording", () => {
  const st = stats([0.27, 0.28, 0.3, 0.31, 0.32].map((value, x) => ({ x, value })));
  close(st.min, 0.27);
  assert.match(trendText(st.slope), /^rising about 1\.3 points a year$/);
  assert.equal(trendText(0.001), "roughly flat");
  const fy = ["2019", "2020", "2021", "2022", "2023", "2024"].map((y, i) => row(`${y}-12-31`, { operating_income: [270, 280, 300, 310, 320, 300][i] }));
  const n = moatNumbers({ fy, rates: { wacc: 0.08, reasons: {} }, ticker: "X" });
  const facts = headlineFacts(n);
  assert.equal(facts.length, 3);
  assert.equal(facts[1], "Steady profits: 27% to 32% of each dollar of sales was left as profit after running costs, every year for 6 years");
  assert.equal(facts[2], "When costs jumped in 2021 to 2023, its gross margin held steady, so it passed the costs on in its prices");
  for (const f of facts) assert.equal(hasForbiddenWords(f), false, f);
});

test("pricing power: gross margin through 2021–2023, relative to its level; operating margin when gross isn't reported", () => {
  const fy = (g) => [2021, 2022, 2023].map((y, i) => row(`${y}-12-31`, { gross_profit: g[i] * 1000 }));
  assert.equal(pricingPower(fy([0.603, 0.581, 0.595])).result, "slipped");
  assert.equal(pricingPower(fy([0.6, 0.595, 0.6])).result, "held");
  assert.equal(pricingPower(fy([0.554, 0.426, 0.4])).result, "fell");
  assert.equal(pricingPower(fy([0.5, 0.52, 0.53])).result, "rose");
  // A small margin: 3.7% to 2.3% is a big relative drop.
  const op = [2021, 2022, 2023].map((y, i) => row(`${y}-12-31`, { gross_profit: null, operating_income: [37, 23, 46][i] }));
  const p = pricingPower(op);
  assert.equal(p.usedOperating, true);
  assert.equal(p.result, "slipped");
  assert.match(p.text, /Gross profit isn't reported, so operating margin is used/);
  assert.equal(pricingPower([row("2023-12-31")]).available, false);
});

test("extra figures from company facts: full years, latest filing, lease parts summed", () => {
  const f = (val, end, start, filed = "2025-02-01", form = "10-K") => ({ val, end, start, filed, form, accn: filed });
  const cf = { facts: { "us-gaap": {
    ResearchAndDevelopmentExpense: { units: { USD: [f(10, "2024-12-31", "2024-01-01"), f(12, "2024-12-31", "2024-01-01", "2026-02-01"), f(3, "2024-12-31", "2024-10-01")] } },
    OperatingLeaseLiabilityCurrent: { units: { USD: [f(5, "2024-12-31")] } },
    OperatingLeaseLiabilityNoncurrent: { units: { USD: [f(20, "2024-12-31")] } },
  } } };
  const x = moatExtras(cf);
  assert.equal(x.rnd["2024-12-31"], 12);
  assert.equal(x.leases["2024-12-31"], 25);
});

test("10-K sections: headings on their own line, not the table of contents or references", () => {
  const filler = (w) => `${w} sentence about the business and its customers. `.repeat(1200);
  const doc = [
    "Item 1. Business 2", "Item 1A. Risk Factors 12",
    "ITEM 1. BUSINESS", filler("Business"), "For more, see “Item 1A. Risk Factors” in this report.", filler("More business"),
    "ITEM 1A. RISK FACTORS", filler("Risk"), "ITEM 1B. UNRESOLVED STAFF COMMENTS", "None.",
  ].join("\n");
  const s = tenKSections(doc);
  assert.ok(s.business.includes("More business sentence"));
  assert.ok(!s.business.includes("Risk sentence"));
  assert.ok(s.risk.startsWith("ITEM 1A. RISK FACTORS"));
  assert.ok(!s.risk.includes("UNRESOLVED"));
  // An unusual layout: the whole filing.
  assert.ok(tenKSections("Risk Factors\nOur business is subject to competition.").filing);
  assert.ok(MIN_SECTIONS_CHARS > 20000);
});

test("candidate sentences: moat topics only, older filings skip what the latest already says", () => {
  const sec = { business: "Our member renewal rate was 92.3% in the U.S. and Canada at year end. The board met nine times during the year to discuss governance matters." };
  const all = candidateSentences(sec);
  assert.equal(all.length, 1);
  const inLatest = textIndex("Our member renewal rate was 91.9% in the U.S. and Canada at year end.");
  assert.equal(candidateSentences(sec, { skip: inLatest }).length, 0);
});

test("evidence quotes are checked word for word; points with verdicts are dropped", () => {
  const sentences = [{ ref: "S1", section: "business", text: "Our member renewal rate was 92.3% in the U.S. and Canada and 89.8% worldwide at the end of 2026." }];
  const items = validItems({ items: [
    { ref: "S1", quote: "Our member renewal rate was 92.3% in the U.S. and Canada", type: "switching", side: "for", point: "92% of members renew", specific: true },
    { ref: "S1", quote: "Our renewal rate was 92.3% in the U.S. and Canada", type: "switching", side: "for", point: "x", specific: true },
    { ref: "S1", quote: "member renewal rate was 92.3%", type: "switching", side: "for", point: "x", specific: true },
    { ref: "S1", quote: "89.8% worldwide at the end of 2026 and the U.S.", type: "switching", side: "for", point: "x", specific: true },
    { ref: "S2", quote: "Our member renewal rate was 92.3% in the U.S. and Canada", type: "switching", side: "for", point: "x", specific: true },
    { ref: "S1", quote: "Our member renewal rate was 92.3% in the U.S. and Canada and 89.8% worldwide", type: "scale", side: "for", point: ["A wide", "moat"].join(" "), specific: true },
  ] }, sentences);
  assert.equal(items.length, 2);
  assert.equal(items[0].point, "92% of members renew");
  assert.equal(items[1].point, null);
});

test("combining filings: new, repeated (numbers may change) and dropped", () => {
  const f = (accession, filed, fiscalYear, items) => ({ accession, filed, fiscalYear, url: `u/${accession}`, items });
  const it = (quote, type = "switching", side = "for", specific = true) => ({ quote, type, side, specific, point: null, section: "business" });
  const latestText = "Our member renewal rate was 92.3% at the end of 2026. We opened 30 new warehouses.";
  const priorText = "Our member renewal rate was 92.1% at the end of 2025. Key patents expire in 2027 and generics may follow.";
  const items = combineEvidence([
    f("a3", "2026-10-07", 2026, [it("Our member renewal rate was 92.3% at the end of 2026"), it("We opened 30 new warehouses", "scale")]),
    f("a2", "2025-10-08", 2025, [it("Our member renewal rate was 92.1% at the end of 2025"), it("Key patents expire in 2027 and generics may follow", "intangible", "against")]),
  ], { inFiling: [textIndex(latestText), textIndex(priorText)] });
  assert.deepEqual(items.map((x) => [x.change, x.sinceYear ?? null, x.fiscalYear]), [["repeated", 2025, 2026], ["new", null, 2026], ["dropped", null, 2025]]);
  const g = byType(items);
  assert.equal(g.switching.for.length, 1);
  assert.equal(g.intangible.against[0].url, "u/a2");
});

test("the user's own view: cleaned, and flagged when a newer 10-K is out", () => {
  const v = cleanMoatView({ types: { network: "wide", switching: "bogus", other: "narrow" }, overall: "narrow", note: "x".repeat(5000), tenKFiled: "2026-02-20" });
  assert.deepEqual(v.types, { network: "wide" });
  assert.equal(v.overall, "narrow");
  assert.equal(v.note.length, 4000);
  assert.equal(viewOutdated({ updatedAt: "2026-03-01", tenKFiled: "2026-02-20" }, "2027-02-19"), true);
  assert.equal(viewOutdated({ updatedAt: "2026-03-01", tenKFiled: "2026-02-20" }, "2026-02-20"), false);
  assert.equal(viewOutdated({ updatedAt: null }, "2027-02-19"), false);
});

test("FinModel never states a moat verdict; only the user's own view uses those words", () => {
  const W = (a) => [a, "moat"].join(" ");
  for (const bad of [W("wide"), W("narrow"), W("no"), `${W("Wide")}s`, ["narrow", "moat"].join("-")]) assert.equal(hasForbiddenWords(bad), true, bad);
  for (const fine of ["moat", "narrowing margins", "a wide network", "no moats of water around castles".replace("moats", "walls")]) assert.equal(hasForbiddenWords(fine), false, fine);
  const texts = [MOAT_NOTE, FINANCIAL_NOTE, FILTER_SYSTEM, EXTRACT_SYSTEM, ...MOAT_TYPES.flatMap((t) => [t.name, t.plain, t.example, t.numbers, t.forLooks, t.againstLooks])];
  assert.deepEqual(texts.filter(hasForbiddenWords), []);
  // Every valuation source file, except where the user records their own view.
  const files = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(f.name) && !f.name.endsWith(".test.js")) files.push(p);
    }
  };
  for (const d of ["app/valuation", "lib/valuation", "app/api/valuation"]) walk(path.resolve(d));
  const own = new Set([path.resolve("lib/valuation/moatViews.js")]);
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    assert.equal(text.replace(ALLOWED_PHRASES, " ").match(FORBIDDEN_WORDS), null, f);
    if (!own.has(f)) assert.equal(text.match(MOAT_VERDICT_WORDS), null, `${f} contains "${text.match(MOAT_VERDICT_WORDS)?.[0]}"`);
  }
});

test("lease interest: start-of-year lease liabilities × pre-tax cost of debt added back before tax", () => {
  const fy = [row("2023-12-31"), row("2024-12-31")];
  const [y] = returnsByYear(fy, { leases: { "2023-12-31": 1000, "2024-12-31": 1100 }, pretax: { "2024-12-31": 190 } }, { debtCost: 0.05 });
  close(y.leaseInterest, 50);
  close(y.nopat, (200 + 50) * (1 - 40 / 190));
  const [none] = returnsByYear(fy, {}, { debtCost: 0.05 });
  assert.equal(none.leaseInterest, 0);
  const n = moatNumbers({ fy, extras: { leases: { "2023-12-31": 1000 } }, rates: { wacc: 0.08, debtCostPreTax: 0.06, reasons: {} } });
  close(n.returns.years[0].leaseInterest, 60);
});

test("gross margin: one cost-of-sales tag every year, so a year tagged differently doesn't stand out", () => {
  const fy = ["2018", "2019", "2020"].map((y) => row(`${y}-12-31`, { revenue: 1000, gross_profit: y === "2019" ? 108 : 130 }));
  const extras = { costByTag: { CostOfGoodsAndServicesSold: { "2018-12-31": 870, "2019-12-31": 870, "2020-12-31": 870 }, CostOfRevenue: { "2019-12-31": 892 } } };
  const g = consistentGross(fy, extras);
  assert.equal(g.tag, "CostOfGoodsAndServicesSold");
  assert.deepEqual(g.rows.map((r) => r.gross_profit), [130, 130, 130]);
  assert.equal(g.fixes.length, 1);
  assert.equal(g.fixes[0].fiscalYear, 2019);
  close(g.fixes[0].stored, 0.108);
  assert.equal(consistentGross(fy, {}).tag, null);
});

test("peer margin medians: companies over $1B revenue, not the company itself, listed", () => {
  const rows = [
    { ticker: "MSFT", revenue_ttm: 3e11, operating_margin: 0.47 },
    { ticker: "A", revenue_ttm: 5e9, operating_margin: 0.2 },
    { ticker: "B", revenue_ttm: 2e9, operating_margin: 0.1 },
    { ticker: "C", revenue_ttm: 5e8, operating_margin: -0.9 },
    { ticker: "D", revenue_ttm: -1, operating_margin: -2 },
    { ticker: "E", revenue_ttm: 3e9, operating_margin: null },
    { ticker: "F", revenue_ttm: 4e9, operating_margin: 0.3 },
  ];
  const m = marginPeers(rows, "MSFT", "operating_margin");
  assert.equal(m.n, 3);
  close(m.median, 0.2);
  assert.deepEqual(m.peers.map((p) => p.ticker), ["A", "B", "F"]);
  assert.equal(marginPeers([], "X", "gross_margin"), null);
});

test("table rows are not evidence", () => {
  for (const t of ["Merchant processing volume (in billions)(b) $ 2,408 $ 2,158 $ 1,887", "Total payments transaction volume (in trillions)(c) 7.0 6.4 5.9", "Average deposits down 1%; client investment assets up 17%", "Net revenue 45,120 41,200 39,870 9 % 3 %"]) assert.equal(isTableRow(t), true, t);
  for (const t of ["Our member renewal rate was 92.3% in the U.S. and Canada and 89.8% worldwide at the end of 2026.", "We have 32,889 route miles, connecting Pacific Coast and Gulf Coast ports with the Midwest and Eastern U.S. gateways"]) assert.equal(isTableRow(t), false, t);
});

test("the quote check drops what it rejects and keeps what it doesn't answer for", () => {
  const items = [{ quote: "a" }, { quote: "b" }, { quote: "c" }];
  assert.deepEqual(applyVerify(items, { results: [{ id: "E2", keep: false }, { id: "E1", keep: true }] }).map((x) => x.quote), ["a", "c"]);
  assert.equal(applyVerify(items, null).length, 3);
  assert.match(verifyInput([{ type: "intangible", side: "for", quote: "q" }]), /^E1 \[Intangible assets: brands, patents, licenses, for\]: q$/);
  assert.match(VERIFY_SYSTEM, /only reports results or growth/);
});

test("annual report exhibit: found by its official type in the filing's index headers", () => {
  const h = "&lt;DOCUMENT&gt;\n&lt;TYPE&gt;10-K\n&lt;FILENAME&gt;wfc-10k.htm\n&lt;DOCUMENT&gt;\n&lt;TYPE&gt;EX-13\n&lt;SEQUENCE&gt;6\n&lt;FILENAME&gt;wfc-20251231.htm\n";
  assert.equal(exhibit13Name(h), "wfc-20251231.htm");
  assert.equal(exhibit13Name("<DOCUMENT>\n<TYPE>EX-21\n<FILENAME>x.htm"), null);
});

test("the moat page's peer minimum of 3 doesn't touch valuation multiples, which still need 5", async () => {
  const { MIN_MARGIN_PEERS } = await import("./moat.js");
  const { MIN_CUSTOM_PEERS, customBenchmark, NO_PEERS_REASON } = await import("./peers.js");
  assert.equal(MIN_MARGIN_PEERS, 3);
  assert.equal(MIN_CUSTOM_PEERS, 5);
  const rows = ["A", "B", "C", "D"].map((t, i) => ({ ticker: t, name: t, pe: 15 + i }));
  assert.equal(customBenchmark({ kind: "manual", name: "x", reason: "y", rows }, "pe", "Z"), null, "4 peers: doesn't fit");
  assert.ok(NO_PEERS_REASON.length > 0);
  const src = (await import("node:fs")).readFileSync(new URL("./peers.js", import.meta.url), "utf8") + (await import("node:fs")).readFileSync(new URL("./data.js", import.meta.url), "utf8");
  assert.equal(/MIN_MARGIN_PEERS/.test(src), false);
});

test("hand-picked groups: BJ with COST, software without internet media, games, IT services or payments", async () => {
  const { manualGroupFor } = await import("./peers.js");
  assert.ok(manualGroupFor({ ticker: "COST" }).tickers.includes("BJ"));
  const sw = manualGroupFor({ ticker: "MSFT" });
  assert.equal(sw.id, "software");
  for (const t of ["FLUT", "PINS", "SNAP", "MTCH", "TRIP", "TTWO", "RBLX", "ACN", "CTSH", "XYZ", "ADP", "TTD"]) assert.equal(sw.tickers.includes(t), false, t);
  assert.equal(manualGroupFor({ ticker: "UNP" }).id, "railroads");
});

test("no peer gross margin when the company doesn't report gross profit", () => {
  const peer = { gross: { median: 0.47, n: 7, peers: [] }, operating: { median: 0.16, n: 14, peers: [] }, group: { level: "group", name: "x" } };
  assert.equal(withPeers({ margins: { gross: null } }, peer).peers.gross, null);
  assert.equal(withPeers({ margins: { gross: { n: 10 } } }, peer).peers.gross.median, 0.47);
  assert.equal(withPeers({ margins: { gross: null } }, peer).peers.operating.median, 0.16);
});

test("subscriber or volume growth alone is not evidence; with retention, renewal, contracts or switching it is", () => {
  for (const q of ["Microsoft 365 Consumer subscriber growth of 8% to 89.0 million, as well as growth in revenue per user", "Office 365 Commercial revenue grew 16% with seat growth of 7%", "Card income increased in CIB and CB, reflecting growth in merchant processing volume and Commercial Card transactions"]) assert.equal(growthOnly(q), true, q);
  for (const q of ["Subscribers grew to 82.5 million and renewal rates were above 90%.", "A well-established ecosystem creates beneficial network effects among users, application developers, and the platform provider that can accelerate growth.", "Beverages bearing trademarks owned by or licensed to us account for 2.2 billion of the estimated 65 billion servings"]) assert.equal(growthOnly(q), false, q);
  const items = [{ type: "switching", side: "for", quote: "Microsoft 365 Consumer subscribers grew to 82.5 million.", specific: 3 }, { type: "switching", side: "for", quote: "Customers sign multi-year contracts that renew automatically.", specific: 2 }];
  assert.deepEqual(byType(items).switching.for.map((x) => x.specific), [2]);
  assert.equal(combineEvidence([{ accession: "a", items }]).length, 1);
});

test("return without goodwill: goodwill and acquired intangibles leave capital, amortization returns to profit", () => {
  const fy = [row("2023-12-31"), row("2024-12-31")];
  const extras = { pretax: { "2024-12-31": 190 }, goodwill: { "2023-12-31": 400, "2024-12-31": 400 }, intangibles: { "2023-12-31": 100, "2024-12-31": 100 }, amortization: { "2024-12-31": 20 } };
  const [y] = returnsByYear(fy, extras);
  // Invested capital 800 + 300 − (100 − 20 operating cash) = 1020; without 500 of acquired assets: 520.
  close(y.investedCapital, 1020);
  close(y.investedCapitalExGoodwill, 520);
  close(y.nopatExGoodwill, y.nopat + 20 * (1 - y.taxRate));
  close(y.roicExGoodwill, y.nopatExGoodwill / 520);
  const huge = returnsByYear(fy, { goodwill: { "2023-12-31": 1200, "2024-12-31": 1200 } })[0];
  assert.equal(huge.roicExGoodwill, undefined);
  assert.match(huge.exUnreliable, /larger than all the capital/);
  const s = returnsSummary([y], 0.08, { exGoodwill: true });
  assert.equal(s.key, "roicExGoodwill");
  assert.equal(s.usable, 1);
});

test("debt: unsecured debt tags fill in a missing total; reported totals stay", () => {
  const ex = { unsecuredDebt: { "2024-12-31": 3400 }, unsecuredDebtCurrent: { "2024-12-31": 750 } };
  assert.equal(debtAt({ period_end: "2024-12-31", total_debt: null }, ex), 4150);
  assert.equal(debtAt({ period_end: "2024-12-31", total_debt: 10 }, ex), 10);
  assert.equal(debtAt({ period_end: "2024-12-31", total_debt: null }, {}), null);
});

test("clearing money: members' cash is never the company's own cash, and is noted when it dwarfs it", () => {
  const fy = [row("2024-12-31", { cash: 4.4e9 })];
  const c = clearingMoney(fy, { marginDeposits: { "2024-12-31": 159.7e9 } });
  assert.equal(c.held, 159.7e9);
  assert.equal(c.own, 4.4e9);
  assert.equal(clearingMoney(fy, { cashWithRestricted: { "2024-12-31": 5e9 } }), null);
  // Invested capital subtracts only the company's own cash.
  const [y] = returnsByYear([row("2023-12-31", { cash: 4.4e9 }), fy[0]], { marginDeposits: { "2024-12-31": 159.7e9 } });
  assert.equal(y.icParts.cash, 4.4e9);
});

test("headline facts mention both returns only when they differ a lot", () => {
  const n = (a, b, over = 0) => ({ returns: { summary: { usable: 10, avg: a, beat: 10, hurdle: 0.08, hurdleLabel: "cost of capital" }, summaryExGoodwill: { usable: 10, avg: b, overCap: over } } });
  assert.equal(goodwillGap(n(0.15, 0.17)), null);
  assert.deepEqual([goodwillGap(n(0.09, 0.19)).with, goodwillGap(n(0.09, 0.19)).without], [0.09, 0.19]);
  assert.equal(goodwillGap(n(0.08, 4, 8)).overCap, true);
  assert.equal(capPct(4), "over 100%");
  assert.equal(capPct(null), "—");
});

test("without goodwill: over 100% or not measurable in most years gives the not-meaningful sentence", async () => {
  const { headlineFacts: facts, exMeaningless, NOT_MEANINGFUL } = await import("./moat.js");
  assert.ok(exMeaningless({ roicExGoodwill: 3 }, "roicExGoodwill"));
  assert.ok(exMeaningless({ roicExGoodwill: null, exUnreliable: "larger" }, "roicExGoodwill"));
  assert.ok(!exMeaningless({ roicExGoodwill: 0.25 }, "roicExGoodwill"));
  const years = [2023, 2024, 2025].map((y, i) => ({ fiscalYear: y, roic: 0.08, roicExGoodwill: i === 0 ? null : 5, exUnreliable: i === 0 ? "larger" : null }));
  const n = {
    isFinancial: false,
    returns: { years, summary: { usable: 3, avg: 0.08, beat: 1, hurdle: 0.08 }, summaryExGoodwill: { usable: 2, avg: 5, overCap: 2 } },
    margins: {}, pricing: { available: false, why: "no data" },
  };
  const f = facts(n);
  assert.equal(f[1], "Counting what it paid for companies it bought (goodwill), it earned 8% a year on average. Without goodwill: the business needs almost no physical capital, so this number isn't meaningful");
  assert.ok(NOT_MEANINGFUL.endsWith("isn't meaningful."));
});

test("MD&A starts at its own Item 7 heading, not at a mention in the risk factors", () => {
  const filler = (w) => `${w} sentence about the business and its customers. `.repeat(1200);
  const doc = [
    "ITEM 1. BUSINESS", filler("Business"),
    "ITEM 1A. RISK FACTORS", "See Management’s Discussion and Analysis for more.", filler("Risk"), "ITEM 1B. UNRESOLVED STAFF COMMENTS",
    "Item 7. Management’s Discussion and Analysis of Financial Condition and Results of Operations", filler("Discussion"),
    "S&P Global Ratings is a credit rating agency that is registered with the SEC as a Nationally Recognized Statistical Rating Organization (“NRSRO”).",
    "Item 7A. Quantitative and Qualitative Disclosures About Market Risk", "Rates.",
  ].join("\n");
  const s = tenKSections(doc);
  assert.ok(s.mdna.startsWith("Item 7."));
  assert.ok(s.mdna.includes("NRSRO"));
  assert.ok(!s.mdna.includes("Risk sentence"));
});

test("brands, indexes and rating agency registration pass the keyword screen", () => {
  for (const t of [
    "S&P Global Ratings is a credit rating agency that is registered with the SEC as a Nationally Recognized Statistical Rating Organization (“NRSRO”).",
    "More than 150 ETPs worldwide track the Nasdaq-100 Index.",
    "Our brand is globally recognized and is a key asset of our business.",
  ]) assert.ok(MOAT_TOPIC.test(t), t);
});

test("accounting entries are not evidence: balance sheet amounts and contract liabilities", () => {
  for (const q of [
    "Exchange registrations, licenses and contracts with indefinite lives 6,209 — $ 6,209 6,223 — 6,223",
    "we had short-term and long-term liabilities recorded on the consolidated balance sheet related to client incentive contracts of $12.2 billion and $0.2 billion, respectively.",
    "The carrying value of our trademarks was $1.2 billion at year end.",
  ]) assert.equal(accountingEntry(q), true, q);
  for (const q of [
    "Our license for the S&P 500 Index will be exclusive for futures and options until one year prior to the termination of the S&P License Agreement",
    "Our brand is globally recognized and is a key asset of our business.",
  ]) assert.equal(accountingEntry(q), false, q);
  const it = (quote) => ({ type: "intangible", side: "for", quote, specific: true });
  const out = combineEvidence([{ accession: "a", filed: "2026-02-01", fiscalYear: 2025, items: [it("Exchange registrations, licenses and contracts with indefinite lives 6,209 — $ 6,209 6,223 — 6,223"), it("We own the Visa brand, which stands for acceptance, security and reliability.")] }]);
  assert.deepEqual(out.map((x) => x.quote), ["We own the Visa brand, which stands for acceptance, security and reliability."]);
});

test("the prompts rule out borrowed advantages and volume shares as switching costs, and name brands, indexes and few licensed firms", () => {
  for (const p of [EXTRACT_SYSTEM, VERIFY_SYSTEM]) {
    assert.match(p, /OCC is the sole clearing provider/);
    assert.match(p, /85% of volume comes from members/);
    assert.match(p, /NRSRO/);
    assert.match(p, /balance sheet/);
  }
  assert.match(FILTER_SYSTEM, /only when the sentence says how few firms serve the market/);
});

test("segment search: its quotes are tagged with the segment and merged without duplicates", () => {
  const a = { type: "switching", side: "for", quote: "Our origination network acts as a system of record for mortgage transactions." };
  const b = { type: "network", side: "for", quote: "We have customer connectivity to thousands of participants across the mortgage ecosystem." };
  const out = mergeSegmentItems([a], { "Mortgage Technology": [{ ...a }, b] });
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((x) => x.segments), [["Mortgage Technology"], ["Mortgage Technology"]]);
  assert.equal(a.segments, undefined); // inputs untouched
  const p = segmentFilterSystem("Mortgage Technology", ["Exchanges", "Mortgage Technology"]);
  assert.match(p, /Look only for the Mortgage Technology segment/);
  assert.match(p, /Threats count/);
});

test("a registration alone is not efficient scale; a count of firms or a physical network is", () => {
  const nrsro = "S&P Global Ratings is a credit rating agency that is registered with the SEC as a Nationally Recognized Statistical Rating Organization (“NRSRO”).";
  assert.equal(scaleWithoutCount({ type: "scale", side: "for", quote: nrsro }), true);
  assert.equal(scaleWithoutCount({ type: "intangible", side: "for", quote: nrsro }), false);
  assert.equal(scaleWithoutCount({ type: "scale", side: "for", quote: "Only three credit rating agencies registered with the SEC rate most corporate bonds." }), false);
  assert.equal(scaleWithoutCount({ type: "scale", side: "for", quote: "We have 32,889 route miles connecting Pacific Coast ports with the Midwest." }), false);
  const out = combineEvidence([{ accession: "a", filed: "2026-02-01", fiscalYear: 2025, items: [{ type: "scale", side: "for", quote: nrsro }, { type: "intangible", side: "for", quote: nrsro }] }]);
  assert.deepEqual(out.map((x) => x.type), ["intangible"]);
});
