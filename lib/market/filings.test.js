// Reading figures from a filing's own XBRL: filings missing from the SEC
// company facts API, debt tagged only by business, extension tags, the
// T-Mobile double count, and working capital history.

import test from "node:test";
import assert from "node:assert/strict";
import { parseInstance, instanceFacts } from "./xbrlInstance.js";
import { missingPeriodicFilings, ownPeriodicFilings, lateFilingFacts } from "./lateFilings.js";
import { debtFromFiling, financeLeaseLocation, leasesInsideDebt, removeAddedFinanceLeases } from "./filingDebt.js";
import { extensionFactsFromInstance } from "./extensionFacts.js";
import { extractFinancials, debtAt } from "./xbrl.js";
import { mergeCompanyFacts } from "./successors.js";

// A small XBRL instance: contexts, units and facts.
function instance({ contexts, facts, ext = "abc" }) {
  const ctx = contexts.map(({ id, instant, start, end, dims = [] }) => `
    <xbrli:context id="${id}">
      <xbrli:entity><xbrli:identifier scheme="http://www.sec.gov/CIK">0000000001</xbrli:identifier>${dims.length ? `<xbrli:segment>${dims.map(([a, m]) => `<xbrldi:explicitMember dimension="us-gaap:${a}">us-gaap:${m}</xbrldi:explicitMember>`).join("")}</xbrli:segment>` : ""}</xbrli:entity>
      <xbrli:period>${instant ? `<xbrli:instant>${instant}</xbrli:instant>` : `<xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate>`}</xbrli:period>
    </xbrli:context>`).join("");
  const body = facts.map(([name, ctxId, val, unit = "usd"]) => `<${name} contextRef="${ctxId}" unitRef="${unit}" decimals="-6">${val}</${name}>`).join("\n");
  return `<?xml version="1.0"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:us-gaap="http://fasb.org/us-gaap/2025" xmlns:dei="http://xbrl.sec.gov/dei/2025" xmlns:${ext}="http://www.example.com/20260930" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:iso4217="http://www.xbrl.org/2003/iso4217">
  ${ctx}
  <xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit>
  <xbrli:unit id="shares"><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unit>
  <xbrli:unit id="usdPerShare"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unitNumerator><xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>
  ${body}
</xbrli:xbrl>`;
}

const FILING = { accession: "0000000001-26-000010", form: "10-Q", filed: "2026-11-01" };

test("instance: whole-company facts only, in the company facts shape, with the filing's accession", () => {
  const xml = instance({
    contexts: [
      { id: "q", start: "2026-07-01", end: "2026-09-30" },
      { id: "bs", instant: "2026-09-30" },
      { id: "seg", instant: "2026-09-30", dims: [["StatementBusinessSegmentsAxis", "UtilityMember"]] },
    ],
    facts: [
      ["us-gaap:Revenues", "q", "1000"],
      ["us-gaap:Assets", "bs", "5000"],
      ["us-gaap:Assets", "seg", "3000"], // a segment: left out
      ["us-gaap:EarningsPerShareDiluted", "q", "1.25", "usdPerShare"],
      ["abc:CustomLine", "bs", "7"], // extension tag: not in company facts
    ],
  });
  const cf = parseInstance(xml, FILING);
  assert.deepEqual(cf.facts["us-gaap"].Revenues.units.USD, [{ start: "2026-07-01", end: "2026-09-30", val: 1000, accn: FILING.accession, form: "10-Q", filed: "2026-11-01" }]);
  assert.deepEqual(cf.facts["us-gaap"].Assets.units.USD.map((f) => f.val), [5000]);
  assert.equal(cf.facts["us-gaap"].EarningsPerShareDiluted.units["USD/shares"][0].val, 1.25);
  assert.equal(cf.facts.abc, undefined);
  // The full list keeps dimensions and extension tags for the debt reader.
  const all = instanceFacts(xml);
  assert.deepEqual(all.find((f) => f.tag === "Assets" && f.dims.length).dims, [["StatementBusinessSegmentsAxis", "UtilityMember"]]);
  assert.equal(all.find((f) => f.tag === "CustomLine").taxonomy, null);
});

const sub = (rows) => ({
  filings: { recent: {
    form: rows.map((r) => r[0]), accessionNumber: rows.map((r) => r[1]), filingDate: rows.map((r) => r[2]),
    reportDate: rows.map((r) => r[3]), primaryDocument: rows.map((r) => r[4] ?? "x-20260930.htm"),
  } },
});

test("late filings: 10-Ks and 10-Qs newer than the newest one in company facts (NextEra, Q2 and Q3 2026)", () => {
  const s = sub([
    ["10-Q", "A-3", "2026-10-21", "2026-09-30"],
    ["8-K", "A-8", "2026-08-01", "2026-08-01"],
    ["10-Q", "A-2", "2026-07-24", "2026-06-30"],
    ["10-Q", "A-1", "2026-04-23", "2026-03-31"],
    ["10-K", "A-0", "2026-02-13", "2025-12-31"],
  ]);
  const cf = { facts: { "us-gaap": { Revenues: { units: { USD: [{ end: "2026-03-31", start: "2026-01-01", val: 1, accn: "A-1", form: "10-Q", filed: "2026-04-23" }] } } } } };
  const have = (accn, end) => cf.facts["us-gaap"].Revenues.units.USD.push({ end, val: 1, accn, form: "10-Q", filed: "2026-07-24" });
  assert.deepEqual(ownPeriodicFilings(s).map((f) => f.accession), ["A-3", "A-2", "A-1", "A-0"]);
  have("A-0", "2025-12-31");
  assert.deepEqual(missingPeriodicFilings(s, cf).map((f) => f.accession), ["A-3", "A-2"]);
  // Up to date, or no facts at all: nothing to read.
  cf.facts["us-gaap"].Revenues.units.USD.push({ end: "2026-09-30", val: 1, accn: "A-3", form: "10-Q", filed: "2026-10-21" });
  // One left out in between is read too (Clorox's June 2026 10-K).
  assert.deepEqual(missingPeriodicFilings(s, cf).map((f) => f.accession), ["A-2"]);
  have("A-2", "2026-06-30");
  assert.deepEqual(missingPeriodicFilings(s, cf), []);
  assert.deepEqual(missingPeriodicFilings(s, { facts: {} }), []);
});

test("late filings: each missing filing's own XBRL is read and merged, so the figures reach the latest quarter", async () => {
  const s = sub([["10-Q", "A-3", "2026-10-21", "2026-09-30", "nee-20260930.htm"], ["10-K", "A-0", "2026-02-13", "2025-12-31"]]);
  const cf = { cik: 1, facts: { "us-gaap": { Assets: { units: { USD: [{ end: "2025-12-31", val: 100, accn: "A-0", form: "10-K", filed: "2026-02-13" }] } } } } };
  const xml = instance({ contexts: [{ id: "bs", instant: "2026-09-30" }], facts: [["us-gaap:Assets", "bs", "120"]] });
  const urls = [];
  const sec = { document: async (url) => { urls.push(url); return xml; } };
  const late = await lateFilingFacts(sec, 1, s, cf);
  assert.deepEqual(urls, ["https://www.sec.gov/Archives/edgar/data/1/A3/nee-20260930_htm.xml"]);
  assert.deepEqual(late.read, ["A-3"]);
  const merged = mergeCompanyFacts(cf, late.add);
  assert.deepEqual(merged.facts["us-gaap"].Assets.units.USD.map((f) => [f.end, f.val, f.accn]), [["2025-12-31", 100, "A-0"], ["2026-09-30", 120, "A-3"]]);
});

// Caterpillar's 10-Q: every debt line split between machinery (ME&T) and
// Financial Products, never a whole-company figure.
const catXml = (fyFinancial = 21000) => instance({
  contexts: [
    ["now", "2026-09-30"], ["fy", "2025-12-31"],
  ].flatMap(([p, d]) => [
    { id: `${p}-met`, instant: d, dims: [["ProductOrServiceAxis", "MachineryPowerEnergyMember"]] },
    { id: `${p}-fp`, instant: d, dims: [["ProductOrServiceAxis", "FinancialProductsMember"]] },
    { id: `${p}-vie`, instant: d, dims: [["ConsolidatedEntitiesAxis", "VariableInterestEntityPrimaryBeneficiaryMember"]] },
  ]),
  facts: [
    ["us-gaap:LongTermDebtAndCapitalLeaseObligations", "now-met", "10614"],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligations", "now-fp", "21552"],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent", "now-met", "36"],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent", "now-fp", "8144"],
    ["us-gaap:ShortTermBorrowings", "now-fp", "4855"],
    // a partial dimension (smaller) is never taken for the whole
    ["us-gaap:LongTermDebtAndCapitalLeaseObligations", "now-vie", "500"],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligations", "fy-met", "10000"],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligations", "fy-fp", String(fyFinancial)],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent", "fy-met", "100"],
    ["us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent", "fy-fp", "7000"],
    ["us-gaap:ShortTermBorrowings", "fy-fp", "5230"],
  ],
});

test("debt from the filing: lines split by business are added up and checked against the 10-K year end (Caterpillar)", () => {
  const r = debtFromFiling(catXml(), { filing: FILING, balanceSheetDate: "2026-09-30", fyEnd: "2025-12-31", fyDebt: 43330 });
  assert.equal(r.value, 10614 + 21552 + 36 + 8144 + 4855);
  assert.equal(r.check, 0);
  assert.match(r.how, /ProductOrServiceAxis: MachineryPowerEnergyMember \+ FinancialProductsMember/);
  // The same reading misses the 10-K figure by more than 1%: nothing is used.
  const off = debtFromFiling(catXml(25000), { filing: FILING, balanceSheetDate: "2026-09-30", fyEnd: "2025-12-31", fyDebt: 43330 });
  assert.equal(off.value, null);
  assert.match(off.reason, /in the 10-K/);
  // No year-end debt to check against: nothing is used.
  assert.equal(debtFromFiling(catXml(), { filing: FILING, balanceSheetDate: "2026-09-30", fyEnd: "2025-12-31", fyDebt: null }).value, null);
});

test("debt from the filing: the company's own extension tags, when listed (CoreWeave)", () => {
  const xml = instance({
    ext: "crwv",
    contexts: [{ id: "now", instant: "2026-09-30" }, { id: "fy", instant: "2025-12-31" }],
    facts: [
      ["crwv:RecourseDebtCurrent", "now", "9183"], ["crwv:RecourseDebtNonCurrent", "now", "32417"],
      ["crwv:NonRecourseDebtCurrent", "now", "1389"], ["crwv:NonRecourseDebtNonCurrent", "now", "3884"],
      ["crwv:RecourseDebtCurrent", "fy", "5000"], ["crwv:RecourseDebtNonCurrent", "fy", "16370"],
    ],
  });
  const tags = ["crwv:RecourseDebtCurrent", "crwv:RecourseDebtNonCurrent", "crwv:NonRecourseDebtCurrent", "crwv:NonRecourseDebtNonCurrent"];
  const r = debtFromFiling(xml, { filing: FILING, balanceSheetDate: "2026-09-30", fyEnd: "2025-12-31", fyDebt: 21370, extensionTags: tags });
  assert.equal(r.value, 46873);
  // Not listed: extension tags are never guessed.
  assert.equal(debtFromFiling(xml, { filing: FILING, balanceSheetDate: "2026-09-30", fyEnd: "2025-12-31", fyDebt: 21370 }).value, null);
});

test("debt: a short-term line equal to long-term debt minus its noncurrent part is already inside it (T-Mobile 2025)", () => {
  const f = (val) => ({ end: "2025-12-31", val, accn: "T-0", form: "10-K", filed: "2026-02-01" });
  const cf = { facts: { "us-gaap": {
    LongTermDebt: { units: { USD: [f(86282)] } },
    LongTermDebtNoncurrent: { units: { USD: [f(81147)] } },
    ShortTermBorrowings: { units: { USD: [f(5135)] } },
  } } };
  assert.equal(debtAt(cf, "2025-12-31").value, 86282);
  // Real short-term borrowings on top of long-term debt still count.
  cf.facts["us-gaap"].ShortTermBorrowings.units.USD = [f(2000)];
  assert.equal(debtAt(cf, "2025-12-31").value, 88282);
});

test("extension tags: NextEra's capex line, three years from the 10-K, filed as a standard capex tag", () => {
  const xml = instance({
    ext: "nee",
    contexts: [
      { id: "y25", start: "2025-01-01", end: "2025-12-31" }, { id: "y24", start: "2024-01-01", end: "2024-12-31" },
      { id: "seg", start: "2025-01-01", end: "2025-12-31", dims: [["StatementBusinessSegmentsAxis", "NEERSegmentMember"]] },
    ],
    facts: [
      ["nee:CapitalExpendituresIndependentPowerInvestmentsAndNuclearFuelPurchases", "y25", "24606"],
      ["nee:CapitalExpendituresIndependentPowerInvestmentsAndNuclearFuelPurchases", "y24", "24000"],
      ["nee:CapitalExpendituresIndependentPowerInvestmentsAndNuclearFuelPurchases", "seg", "15669"],
    ],
  });
  const cf = extensionFactsFromInstance(xml, { accession: "N-0", form: "10-K", filed: "2026-02-13" }, ["nee:CapitalExpendituresIndependentPowerInvestmentsAndNuclearFuelPurchases"], "PaymentsToAcquireProductiveAssets");
  assert.deepEqual(cf.facts["us-gaap"].PaymentsToAcquireProductiveAssets.units.USD.map((f) => [f.end, f.val]), [["2025-12-31", 24606], ["2024-12-31", 24000]]);
  const rev = (y, v) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val: v, accn: "N-0", form: "10-K", filed: "2026-02-13" });
  const ex = extractFinancials(mergeCompanyFacts({ facts: { "us-gaap": { Revenues: { units: { USD: [rev(2024, 24000), rev(2025, 27400)] } } } } }, [{ cik: 1, cf }]), { fiscalYearEnd: "1231" });
  assert.equal(ex.periods.find((p) => p.type === "FY" && p.end === "2025-12-31").values.capex.value, 24606);
});

test("capex: real estate companies' spending on property (Prologis, Realty Income)", () => {
  const y = (val, accn = "P-0") => ({ start: "2025-01-01", end: "2025-12-31", val, accn, form: "10-K", filed: "2026-02-13" });
  const base = { Revenues: { units: { USD: [y(8800)] } } };
  const pld = extractFinancials({ facts: { "us-gaap": { ...base,
    PaymentsToDevelopRealEstateAssets: { units: { USD: [y(2781)] } },
    PaymentsToAcquireRealEstate: { units: { USD: [y(1801)] } },
    PaymentsForLeasingCostsCommissionsAndTenantImprovements: { units: { USD: [y(562)] } },
  } } }, { fiscalYearEnd: "1231" });
  assert.equal(pld.periods.find((p) => p.type === "FY").values.capex.value, 2781 + 1801 + 562);
  const o = extractFinancials({ facts: { "us-gaap": { ...base,
    PaymentsToAcquireCommercialRealEstate: { units: { USD: [y(4648)] } },
    PaymentsForCapitalImprovements: { units: { USD: [y(132)] } },
    PaymentsToAcquireLoansReceivable: { units: { USD: [y(1613)] } }, // a loan, not capex
  } } }, { fiscalYearEnd: "1231" });
  assert.equal(o.periods.find((p) => p.type === "FY").values.capex.value, 4648 + 132);
});

test("working capital history: current assets less cash, minus current liabilities less debt and dividends owed", () => {
  const i = (end, val) => ({ end, val, accn: `C-${end}`, form: "10-K", filed: `${end.slice(0, 4)}-10-15` });
  const d = (end, val) => ({ start: `${Number(end.slice(0, 4)) - 1}-09-01`, end, val, accn: `C-${end}`, form: "10-K", filed: `${end.slice(0, 4)}-10-15` });
  const cf = { facts: { "us-gaap": {
    Revenues: { units: { USD: [d("2025-08-31", 1000), d("2026-08-30", 1100)] } },
    AssetsCurrent: { units: { USD: [i("2025-08-31", 400), i("2026-08-30", 430)] } },
    CashAndCashEquivalentsAtCarryingValue: { units: { USD: [i("2025-08-31", 150), i("2026-08-30", 160)] } },
    ShortTermInvestments: { units: { USD: [i("2025-08-31", 10), i("2026-08-30", 10)] } },
    LiabilitiesCurrent: { units: { USD: [i("2025-08-31", 380), i("2026-08-30", 420)] } },
    LongTermDebtCurrent: { units: { USD: [i("2025-08-31", 20), i("2026-08-30", 5)] } },
    DividendsPayableCurrent: { units: { USD: [i("2026-08-30", 15)] } },
  } } };
  const wc = extractFinancials(cf, { fiscalYearEnd: "0831" }).workingCapital;
  // 2025: (400 − 150 − 10) − (380 − 20) = −120. 2026: (430 − 160 − 10) − (420 − 5 − 15) = −140.
  assert.deepEqual(wc.map((w) => [w.end, w.revenue, w.nwc]), [["2025-08-31", 1000, -120], ["2026-08-30", 1100, -140]]);
});

test("finance leases: added to debt when the debt lines leave them out, never when lease-inclusive lines exist", () => {
  const f = (val) => ({ end: "2025-12-31", val, accn: "F-0", form: "10-K", filed: "2026-02-01" });
  const cf = (extra) => ({ facts: { "us-gaap": {
    LongTermDebtNoncurrent: { units: { USD: [f(44000)] } }, LongTermDebtCurrent: { units: { USD: [f(762)] } },
    FinanceLeaseLiabilityCurrent: { units: { USD: [f(800)] } }, FinanceLeaseLiabilityNoncurrent: { units: { USD: [f(5961)] } },
    ...extra,
  } } });
  // Walmart-like: finance leases on their own balance-sheet lines.
  const wmt = debtAt(cf({}), "2025-12-31");
  assert.equal(wmt.value, 44762 + 6761);
  assert.equal(wmt.financeLeases, 6761);
  assert.match(wmt.tag, /\+FinanceLeaseLiabilityCurrent\+FinanceLeaseLiabilityNoncurrent$/);
  // Verizon-like: a combined figure equal to lease-inclusive lines already holds them.
  const vz = debtAt({ facts: { "us-gaap": {
    DebtLongtermAndShorttermCombinedAmount: { units: { USD: [f(158150)] } },
    LongTermDebtAndCapitalLeaseObligations: { units: { USD: [f(139532)] } },
    LongTermDebtAndCapitalLeaseObligationsCurrent: { units: { USD: [f(18177)] } },
    ShortTermBorrowings: { units: { USD: [f(441)] } },
    FinanceLeaseLiability: { units: { USD: [f(2511)] } },
  } } }, "2025-12-31");
  assert.equal(vz.value, 158150);
  assert.equal(vz.financeLeases, undefined);
});

test("finance leases: the 10-K's own location statement takes them back out when they sit in debt lines (Duke Energy)", () => {
  const xml = `<xbrl><us-gaap:FinanceLeaseLiabilityCurrentStatementOfFinancialPositionExtensibleList contextRef="c">http://fasb.org/us-gaap/2025#LongTermDebtCurrent</us-gaap:FinanceLeaseLiabilityCurrentStatementOfFinancialPositionExtensibleList>
    <us-gaap:FinanceLeaseLiabilityNoncurrentStatementOfFinancialPositionExtensibleList contextRef="c">http://fasb.org/us-gaap/2025#LongTermDebtNoncurrent</us-gaap:FinanceLeaseLiabilityNoncurrentStatementOfFinancialPositionExtensibleList></xbrl>`;
  const lines = financeLeaseLocation(xml);
  assert.deepEqual(lines, ["LongTermDebtCurrent", "LongTermDebtNoncurrent"]);
  assert.equal(leasesInsideDebt(lines), true);
  assert.equal(leasesInsideDebt(["OtherLiabilitiesCurrent", "OtherLiabilitiesNoncurrent"]), false); // Costco
  assert.equal(leasesInsideDebt(["OperatingLeaseLiabilityNoncurrent"]), false); // McDonald's
  const entry = { value: 90412, tag: "LongTermDebtNoncurrent+LongTermDebtCurrent+FinanceLeaseLiability", derived: "sum of debt lines + finance leases", financeLeases: 576 };
  const ex = { periods: [{ type: "FY", end: "2025-12-31", values: { total_debt: { ...entry } } }], balanceSheet: { date: "2025-12-31", total_debt: { ...entry } } };
  removeAddedFinanceLeases(ex);
  assert.deepEqual(ex.balanceSheet.total_debt, { value: 89836, tag: "LongTermDebtNoncurrent+LongTermDebtCurrent", derived: "sum of debt lines" });
  assert.equal(ex.periods[0].values.total_debt.value, 89836);
});

test("TTM: last year's YTD on the same basis as the full year, not a later restatement (Honeywell 2026)", () => {
  const f = (start, end, val, accn, form, filed) => ({ start, end, val, accn, form, filed });
  const ocf = [
    f("2025-01-01", "2025-09-30", 4000, "Q3-25", "10-Q", "2025-10-24"),   // as first reported, with Aerospace
    f("2025-01-01", "2025-12-31", 6000, "K-25", "10-K", "2026-02-13"),    // full year, with Aerospace
    f("2025-01-01", "2025-09-30", 2600, "Q3-26", "10-Q", "2026-10-23"),   // restated in the 2026 10-Q, without it
    f("2026-01-01", "2026-09-30", 2900, "Q3-26", "10-Q", "2026-10-23"),
  ];
  const rev = [f("2025-01-01", "2025-12-31", 40000, "K-25", "10-K", "2026-02-13"), f("2026-01-01", "2026-09-30", 30000, "Q3-26", "10-Q", "2026-10-23"), f("2025-01-01", "2025-09-30", 29000, "Q3-25", "10-Q", "2025-10-24")];
  const ex = extractFinancials({ facts: { "us-gaap": { Revenues: { units: { USD: rev } }, NetCashProvidedByUsedInOperatingActivities: { units: { USD: ocf } } } } }, { fiscalYearEnd: "1231" });
  const ttm = ex.periods.find((p) => p.type === "TTM");
  // 6000 + 2900 − 4000 (first reported), not − 2600 (restated).
  assert.equal(ttm.values.operating_cash_flow.value, 4900);
});
