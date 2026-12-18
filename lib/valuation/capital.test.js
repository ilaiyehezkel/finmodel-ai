import test from "node:test";
import assert from "node:assert/strict";
import {
  annualFacts, splitFactors, capitalYears, shareSummary, savedRangeFor, buybackPriceLine,
  parseForm4, form4XmlName, insiderSummary, roleOf, WHY, CAPITAL_TAGS,
} from "./capital.js";
import { hasForbiddenWords } from "./wording.js";

// A fact as it appears in the SEC company facts JSON.
const fact = (end, val, accn, filed, start = null) => ({ start: start || `${Number(end.slice(0, 4)) - 1}${end.slice(4, 8)}${String(Number(end.slice(8)) + 1).padStart(2, "0")}`, end, val, accn, filed, form: "10-K", fy: Number(filed.slice(0, 4)), fp: "FY" });
const facts = (tags) => ({ facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([tag, [unit, rows]]) => [tag, { units: { [unit]: rows } }])) } });

// Each 10-K reports three fiscal years. A 10-for-1 split between the 2024 and
// 2025 10-Ks: the 2025 10-K restates 2023 and 2024 ×10.
const K21 = ["k21", "2021-03-01"], K22 = ["k22", "2022-03-01"], K23 = ["k23", "2023-03-01"], K24 = ["k24", "2024-03-01"], K25 = ["k25", "2025-03-01"], K26 = ["k26", "2026-03-01"];
const DILUTED = [
  ...[["2018-12-31", 300], ["2019-12-31", 290], ["2020-12-31", 280]].map(([e, v]) => fact(e, v * 1e6, ...K21)),
  ...[["2019-12-31", 290], ["2020-12-31", 280], ["2021-12-31", 270]].map(([e, v]) => fact(e, v * 1e6, ...K22)),
  ...[["2020-12-31", 280], ["2021-12-31", 270], ["2022-12-31", 260]].map(([e, v]) => fact(e, v * 1e6, ...K23)),
  ...[["2021-12-31", 270], ["2022-12-31", 260], ["2023-12-31", 250]].map(([e, v]) => fact(e, v * 1e6, ...K24)),
  ...[["2022-12-31", 2600], ["2023-12-31", 2500], ["2024-12-31", 2450]].map(([e, v]) => fact(e, v * 1e6, ...K25)),
  ...[["2023-12-31", 2500], ["2024-12-31", 2450], ["2025-12-31", 2400]].map(([e, v]) => fact(e, v * 1e6, ...K26)),
];

test("annual facts: full fiscal years from 10-K filings, newest filing first", () => {
  const f = facts({ WeightedAverageNumberOfDilutedSharesOutstanding: ["shares", [...DILUTED, { ...fact("2025-12-31", 1, "q", "2025-11-01"), form: "10-Q" }, { ...fact("2025-06-30", 5, "k26", "2026-03-01"), start: "2025-04-01" }]] });
  const by = annualFacts(f, CAPITAL_TAGS.dilutedShares);
  assert.equal(by.get("2023-12-31")[0].accn, "k26");
  assert.equal(by.get("2023-12-31").length, 3);
  assert.equal(by.has("2025-06-30"), false, "a quarter is not a fiscal year");
  assert.equal(by.get("2025-12-31").length, 1, "10-Q values are left out");
});

test("stock splits are found from restated years and put on today's basis", () => {
  const by = annualFacts(facts({ WeightedAverageNumberOfDilutedSharesOutstanding: ["shares", DILUTED] }), CAPITAL_TAGS.dilutedShares);
  const { factor, splits } = splitFactors(by);
  assert.equal(factor.get("k26"), 1);
  assert.equal(factor.get("k25"), 1);
  assert.equal(factor.get("k24"), 10);
  assert.equal(factor.get("k21"), 10);
  assert.equal(splits.length, 1);
  assert.equal(splits[0].ratio, 10);
});

test("capital years: split-adjusted counts, buybacks, stock-based pay and the average price from the same note", () => {
  const f = facts({
    WeightedAverageNumberOfDilutedSharesOutstanding: ["shares", DILUTED],
    PaymentsForRepurchaseOfCommonStock: ["USD", [fact("2025-12-31", 12e9, ...K26), fact("2024-12-31", 9e9, ...K26), fact("2021-12-31", 5e9, ...K24)]],
    StockRepurchasedAndRetiredDuringPeriodShares: ["shares", [fact("2025-12-31", 100e6, ...K26), fact("2021-12-31", 4e6, ...K24)]],
    StockRepurchasedAndRetiredDuringPeriodValue: ["USD", [fact("2025-12-31", 11e9, ...K26), fact("2021-12-31", 4.8e9, ...K24)]],
    StockRepurchasedDuringPeriodShares: ["shares", [fact("2024-12-31", 80e6, ...K26)]],
    ShareBasedCompensation: ["USD", [fact("2025-12-31", 2e9, ...K26), fact("2024-12-31", 1.5e9, ...K26)]],
  });
  const { rows, splits } = capitalYears(f);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].end, "2025-12-31");
  assert.equal(rows[5].end, "2020-12-31");
  assert.equal(rows[5].dilutedShares, 2800e6, "2020 count (k23) ×10");
  // Average price from the note's own dollar amount, not the cash paid.
  assert.equal(rows[0].avgPrice, 110);
  assert.equal(rows[0].buybackUsd, 12e9);
  // 2021: 4 million shares before the split = 40 million today; $4.8B ÷ 40M = $120.
  assert.equal(rows[4].buybackShares, 40e6);
  assert.equal(rows[4].avgPrice, 120);
  assert.equal(rows[4].splitAdjusted, true);
  // Shares without a dollar amount from the same note: no average price.
  assert.equal(rows[1].avgPrice, null);
  assert.match(buybackPriceLine(rows[1], null), /not the amount paid for those same shares/);
  assert.equal(splits.length, 1);
});

test("share summary: shrank, about the same, or grew, with buybacks and stock-based pay", () => {
  const rows = (counts, spent = 10e9, sbc = 2e9) => ({ rows: counts.map((c, i) => ({ end: `${2025 - i}-12-31`, label: `fiscal year ended Dec ${2025 - i}`, dilutedShares: c, buybackUsd: spent, sbcUsd: sbc, buybackShares: null })) });
  const down = shareSummary(rows([90, 92, 94, 96, 98, 100]));
  assert.ok(Math.abs(down.change + 0.1) < 1e-12);
  assert.equal(down.shrank, true);
  assert.equal(down.buybackUsd, 50e9, "five years of buybacks");
  assert.equal(down.sbcUsd, 10e9);
  assert.match(down.text, /fell 10\.0%.*\$50\.0B buying back its own shares.*\$10\.0B in shares \(stock-based compensation\).*bought back more shares than it handed out/);
  const flat = shareSummary(rows([99.5, 100, 100, 100, 100, 100]));
  assert.equal(flat.offset, true);
  assert.match(flat.text, /stayed about the same.*mostly offset the shares issued to employees/);
  const up = shareSummary(rows([110, 108, 106, 104, 102, 100], 0));
  assert.match(up.text, /rose 10\.0%.*made no buybacks/);
  assert.equal(shareSummary({ rows: [{ dilutedShares: 1 }] }), null);
});

test("buyback prices are compared with a FinModel estimate saved during that fiscal year", () => {
  const row = { end: "2026-09-26", avgPrice: 250, buybackUsd: 9e10, splitAdjusted: false };
  const saved = [
    { date: "2026-12-10", low: 100, high: 200, methodName: "DCF" },          // after the year ended
    { date: "2026-03-01", low: 200, high: 300, methodName: "DCF" },
    { date: "2026-06-01", low: 260, high: 320, methodName: "Total payout" }, // the latest in the year
    { date: "2025-06-01", low: 100, high: 150, methodName: "DCF" },          // the year before
  ];
  const r = savedRangeFor(row, saved);
  assert.equal(r.methodName, "Total payout");
  assert.equal(buybackPriceLine(row, r), "Bought back shares at an average of $250.00, below the estimated range at the time (Total payout, $260.00–$320.00, saved Jun 1, 2026).");
  assert.match(buybackPriceLine(row, { ...r, low: 200 }), /, within the estimated range at the time/);
  assert.match(buybackPriceLine(row, { ...r, low: 100, high: 200 }), /, above the estimated range at the time/);
  assert.equal(buybackPriceLine(row, null), "Bought back shares at an average of $250.00. No FinModel estimate was saved during that year to compare with.");
  assert.equal(savedRangeFor(row, []), null);
});

// ── Form 4 ──

const form4 = ({ owners, trades, footnotes = "", plan = null }) => `<?xml version="1.0"?>
<ownershipDocument>
  ${plan == null ? "" : `<aff10b5One>${plan}</aff10b5One>`}
  ${owners.map((o) => `<reportingOwner><reportingOwnerId><rptOwnerCik>1</rptOwnerCik><rptOwnerName>${o.name}</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship>${o.director ? "<isDirector>1</isDirector>" : ""}${o.officer ? `<isOfficer>true</isOfficer><officerTitle>${o.title}</officerTitle>` : ""}${o.owner ? "<isTenPercentOwner>1</isTenPercentOwner>" : ""}</reportingOwnerRelationship></reportingOwner>`).join("")}
  <nonDerivativeTable>${trades.map((t) => `<nonDerivativeTransaction>
    <securityTitle><value>Common Stock</value></securityTitle>
    <transactionDate><value>${t.date}</value></transactionDate>
    <transactionCoding><transactionFormType>4</transactionFormType><transactionCode>${t.code}</transactionCode>${t.fn ? `<footnoteId id="${t.fn}"/>` : ""}</transactionCoding>
    <transactionAmounts><transactionShares><value>${t.shares}</value></transactionShares><transactionPricePerShare><value>${t.price}</value></transactionPricePerShare><transactionAcquiredDisposedCode><value>${t.code === "P" ? "A" : "D"}</value></transactionAcquiredDisposedCode></transactionAmounts>
  </nonDerivativeTransaction>`).join("")}</nonDerivativeTable>
  <footnotes>${footnotes}</footnotes>
</ownershipDocument>`;

test("Form 4: officers and directors, purchases, sales and withheld shares, 10b5-1 plans and taxes", () => {
  assert.equal(form4XmlName("xslF345X05/wk-form4_1700000000.xml"), "wk-form4_1700000000.xml");
  const ceo = parseForm4(form4({
    owners: [{ name: "COOK TIMOTHY D", officer: true, title: "CEO", director: true }],
    trades: [
      { date: "2026-10-02", code: "S", shares: 1000, price: 250, fn: "F1" },
      { date: "2026-10-02", code: "S", shares: 200, price: 251, fn: "F2" },
      { date: "2026-10-01", code: "F", shares: 500, price: 249 },
      { date: "2026-10-01", code: "M", shares: 900, price: 0 },
      { date: "2026-10-01", code: "A", shares: 9000, price: 0 },
    ],
    footnotes: `<footnote id="F1">The sales reported were effected pursuant to a Rule 10b5-1 trading plan adopted by the reporting person on May 1, 2026.</footnote><footnote id="F2">Shares sold to satisfy tax withholding obligations upon vesting of restricted stock units.</footnote>`,
  }));
  assert.equal(ceo.insiders[0].name, "Cook Timothy D");
  assert.equal(roleOf(ceo.insiders[0]), "CEO, Director");
  assert.deepEqual(ceo.trades.map((t) => t.code), ["S", "S", "F"], "grants and option exercises are not listed");
  assert.equal(ceo.trades[0].plan, true);
  assert.equal(ceo.trades[0].value, 250000);
  // A sale with its own footnote (taxes) isn't marked by another sale's plan footnote.
  assert.equal(ceo.trades[1].tax, true);
  assert.equal(ceo.trades[1].plan, false);
  assert.equal(ceo.trades[2].tax, true);
  assert.equal(ceo.trades[2].kind, "withheld");
  // The checkbox on newer forms marks a 10b5-1 plan too.
  const box = parseForm4(form4({ plan: 1, owners: [{ name: "DOE JANE", director: true }], trades: [{ date: "2026-09-01", code: "S", shares: 10, price: 100 }] }));
  assert.equal(box.trades[0].plan, true);
  const noPlan = parseForm4(form4({ plan: 0, owners: [{ name: "DOE JANE", director: true }], trades: [{ date: "2026-09-01", code: "S", shares: 10, price: 100 }] }));
  assert.equal(noPlan.trades[0].plan, false);
  // A 10% owner who is neither an officer nor a director is not an insider here.
  const fund = parseForm4(form4({ owners: [{ name: "BIG FUND LP", owner: true }], trades: [{ date: "2026-09-01", code: "P", shares: 10, price: 100 }] }));
  assert.equal(fund.insiders.length, 0);
});

test("insider summary: last 12 months, net purchases minus sales, withheld shares listed but not netted", () => {
  const f = (date, owner, trades, plan = 0) => ({ parsed: parseForm4(form4({ plan, owners: [owner], trades: trades.map((t) => ({ date, ...t })) })), filed: date, accession: `a-${date}`, url: `u/${date}` });
  const cfo = { name: "SMITH ANN", officer: true, title: "CFO" };
  const dir = { name: "LEE BO", director: true };
  const s = insiderSummary([
    f("2026-11-01", cfo, [{ code: "S", shares: 1000, price: 100 }], 1),
    f("2026-06-01", dir, [{ code: "P", shares: 500, price: 80 }]),
    f("2026-05-01", cfo, [{ code: "F", shares: 100, price: 90 }]),
    f("2025-11-01", dir, [{ code: "P", shares: 9999, price: 10 }]),   // more than 12 months ago
    { parsed: null, filed: "2026-10-01", accession: "x", url: "u" },  // couldn't be read
  ], { asOf: "2026-12-13" });
  assert.equal(s.rows.length, 3);
  assert.deepEqual(s.rows.map((r) => r.date), ["2026-11-01", "2026-06-01", "2026-05-01"]);
  assert.equal(s.purchases, 40000);
  assert.equal(s.sales, 100000);
  assert.equal(s.planned, 100000);
  assert.equal(s.withheld, 9000);
  assert.equal(s.net, -60000);
  assert.equal(s.rows[0].role, "CFO");
  assert.match(s.text, /^Net insider sales of \$60,000 in the last 12 months\. 2 officers and directors bought \$40,000 and sold \$100,000\. \$100,000 of the sales were planned in advance \(10b5-1 plans\)\. The company also kept back \$9,000 of shares/);
  const none = insiderSummary([], { asOf: "2026-12-13" });
  assert.match(none.text, /^No purchases, sales or shares withheld/);
});

test("capital and insider text states facts without recommendations", () => {
  const texts = [
    ...Object.values(WHY),
    shareSummary({ rows: [{ label: "a", dilutedShares: 90, buybackUsd: 1e9, sbcUsd: 1e8 }, { label: "b", dilutedShares: 100, buybackUsd: 1e9, sbcUsd: 1e8 }] }).text,
    buybackPriceLine({ end: "2026-01-01", avgPrice: 10, buybackUsd: 1 }, { date: "2025-06-01", low: 5, high: 8, methodName: "DCF" }),
  ];
  for (const t of texts) {
    assert.equal(hasForbiddenWords(t), false, t);
    assert.doesNotMatch(t, /\b(good|bad|great|poor|worrying|red flag|bullish|bearish)\b/i, t);
  }
});
