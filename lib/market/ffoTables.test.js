import { test } from "node:test";
import assert from "node:assert/strict";
import { ffoFromTables } from "./ffoTables.js";
import { ffoTtm, reportedFfo, flowFactsFromInstance, withReportedFfo } from "./ffo.js";

const Y = (y) => ({ start: `${y}-01-01`, end: `${y}-12-31` });
const row = (label, ...v) => `<tr><td>${label}</td>${v.map((x) => `<td>$</td><td>${x}</td>`).join("")}</tr>`;
const table = (...rows) => `<table>${rows.join("")}</table>`;
const facts = [
  { tag: "NetIncomeLoss", ...Y(2025), val: 1234567000 }, { tag: "NetIncomeLoss", ...Y(2024), val: 987654000 },
  { tag: "WeightedAverageNumberOfSharesOutstandingBasic", ...Y(2025), val: 100e6 }, { tag: "WeightedAverageNumberOfSharesOutstandingBasic", ...Y(2024), val: 98e6 },
];

test("reported FFO from a table: Nareit's figure, not core, adjusted or per share; period and thousands proved by net income", () => {
  const html = table(row("Net income", "1,234,567", "987,654"), row("Real estate depreciation", "500,000", "480,000"),
    row("Nareit FFO attributable to common stockholders", "1,734,567", "1,467,654"), row("Core FFO attributable to common stockholders", "1,900,000", "1,600,000"),
    row("Nareit FFO per share", "17.35", "14.98"), row("AFFO", "1,800,000", "1,500,000"));
  const r = ffoFromTables(html, facts).sort((a, b) => (a.end < b.end ? 1 : -1));
  assert.deepEqual(r.map((x) => [x.end, x.val, x.scale]), [["2025-12-31", 1734567000, 1000], ["2024-12-31", 1467654000, 1000]]);
  assert.ok(Math.abs(r[0].ratio - 1) < 0.01);
});

test("reported FFO: figures in millions, and nothing when no column can be proved", () => {
  const inMillions = table(row("Net income", "1,234.6", "987.7"), row("FFO", "1,734.6", "1,467.7"));
  assert.equal(ffoFromTables(inMillions, facts).find((x) => x.end === "2025-12-31").val, 1734.6 * 1e6);
  assert.deepEqual(ffoFromTables(table(row("Net income", "1,111,111"), row("FFO", "1,500,000")), facts), []);
});

test("reported FFO: rows with different numbers of cells are never lined up by position (Outfront's missing percentage)", () => {
  const html = `<table><tr><td>Net income</td><td>1,234,567</td><td>987,654</td><td>*</td></tr><tr><td>FFO</td><td>1,734,567</td><td>1,467,654</td><td>18</td></tr></table>`;
  assert.deepEqual(ffoFromTables(html, facts), []);
});

test("reported FFO for shares and units: the count behind it from FFO per share, never net income per share", () => {
  const html = table(row("Net income", "1,234,567", "987,654"), row("FFO attributable to common stockholders and unitholders", "1,734,567", "1,467,654"),
    row("Net income per share", "12.35", "10.08"), row("FFO per share and unit", "15.77", "13.61"));
  const r = ffoFromTables(html, facts).find((x) => x.end === "2025-12-31");
  assert.equal(r.units, true);
  assert.ok(Math.abs(r.ratio - 1.1) < 0.001);
});

test("12 months: year plus year to date less last year's; never common-only figures with ones that include units", () => {
  const p = [{ ...Y(2025), val: 100 }, { start: "2026-01-01", end: "2026-09-30", val: 90 }, { start: "2025-01-01", end: "2025-09-30", val: 72 }].map((x) => ({ units: false, ratio: null, ...x }));
  assert.equal(ffoTtm(p, "2026-09-30").val, 118);
  assert.equal(ffoTtm([p[0], { ...p[1], units: true }, { ...p[2], units: true }], "2026-09-30"), null);
  const close = [{ ...p[0], ratio: 1.003 }, { ...p[1], units: true, ratio: 1.016 }, { ...p[2], units: true, ratio: 1.004 }];
  assert.equal(ffoTtm(close, "2026-09-30").val, 118, "Public Storage: the same shares under another name");
});

test("reportedFfo reads the 10-K and puts the figure, its filing and share basis on the profitInputs rows", async () => {
  const sub = { filings: { recent: { form: ["10-K"], accessionNumber: ["0000000001-26-000001"], filingDate: ["2026-02-10"], reportDate: ["2025-12-31"], primaryDocument: ["a.htm"], items: [""] } } };
  const html = table(row("Net income", "1,234,567", "987,654"), row("FFO available to common stockholders", "1,734,567", "1,467,654"));
  const read = await reportedFfo({ document: async () => html }, 1, sub, { facts: {} }, { facts });
  assert.deepEqual(read.years.map((y) => y.val), [1734567000, 1467654000]);
  const rows = withReportedFfo([{ end: "2025-12-31", gains: 5 }, { end: "2025-12-31", ttm: true }], read);
  assert.deepEqual(rows[0], { end: "2025-12-31", gains: 5, ffo: 1734567000, ffoTag: "FFO available to common stockholders", ffoUnits: null, ffoShares: read.years[0].common ?? null, ffoSource: { form: "10-K", accession: "0000000001-26-000001", filed: "2026-02-10" } });
  assert.equal(rows[1].ffo, 1734567000);
  assert.equal(rows[2].end, "2024-12-31");
});

test("a filing that gives every figure by legal entity still proves its table (Tanger)", () => {
  const xml = `<xbrl xmlns:us-gaap="http://fasb.org/us-gaap/2025" xmlns:dei="http://xbrl.sec.gov/dei/2025"><context id="c"><entity><segment><xbrldi:explicitMember dimension="dei:LegalEntityAxis">x:A</xbrldi:explicitMember></segment></entity><period><startDate>2025-01-01</startDate><endDate>2025-12-31</endDate></period></context><unit id="u"><measure>iso4217:USD</measure></unit><us-gaap:ProfitLoss contextRef="c" unitRef="u">5000</us-gaap:ProfitLoss></xbrl>`;
  assert.deepEqual(flowFactsFromInstance(xml), [{ tag: "ProfitLoss", start: "2025-01-01", end: "2025-12-31", val: 5000 }]);
});
