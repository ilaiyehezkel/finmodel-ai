import { test } from "node:test";
import assert from "node:assert/strict";
import { segmentRevenue, parseLabels, memberLabel, segmentLines } from "./segments.js";

const ctx = (id, start, end, dims = []) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="x">1</xbrli:identifier>${dims.length ? `<xbrli:segment>${dims.map(([a, m]) => `<xbrldi:explicitMember dimension="${a}">${m}</xbrldi:explicitMember>`).join("")}</xbrli:segment>` : ""}</xbrli:entity><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate></xbrli:period></xbrli:context>`;
const fact = (name, c, v, scale = 6) => `<ix:nonFraction name="${name}" contextRef="${c}" unitRef="usd" scale="${scale}" decimals="-6">${v}</ix:nonFraction>`;
const R = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";
const SEG = "us-gaap:StatementBusinessSegmentsAxis";
const PROD = "srt:ProductOrServiceAxis";

const html = `<html><ix:header><ix:resources>
${ctx("t25", "2025-01-01", "2025-12-31")}
${ctx("t24", "2024-01-01", "2024-12-31")}
${ctx("ex25", "2025-01-01", "2025-12-31", [[SEG, "ice:ExchangesSegmentMember"]])}
${ctx("mt25", "2025-01-01", "2025-12-31", [[SEG, "ice:MortgageTechnologySegmentMember"]])}
${ctx("en25", "2025-01-01", "2025-12-31", [[PROD, "ice:EnergyFuturesAndOptionsMember"]])}
${ctx("q4", "2025-10-01", "2025-12-31", [[SEG, "ice:ExchangesSegmentMember"]])}
${ctx("two", "2025-01-01", "2025-12-31", [[SEG, "ice:ExchangesSegmentMember"], [PROD, "ice:EnergyFuturesAndOptionsMember"]])}
${ctx("ex24", "2024-01-01", "2024-12-31", [[SEG, "ice:ExchangesSegmentMember"]])}
</ix:resources></ix:header><body>
${fact(R, "t25", "10,000")} ${fact(R, "t24", "9,000")}
${fact(R, "ex25", "6,400")} ${fact(R, "mt25", "1,700")} ${fact(R, "en25", "1,700")}
${fact(R, "q4", "1,600")} ${fact(R, "two", "1,700")} ${fact(R, "ex24", "5,000")}
${fact("us-gaap:OperatingIncomeLoss", "t25", "4,000")}
</body></html>`;

test("segment revenue: latest full year, one dimension at a time, shares of the total", () => {
  const r = segmentRevenue(html);
  assert.equal(r.fiscalYearEnd, "2025-12-31");
  assert.equal(r.total, 10_000e6);
  assert.deepEqual(r.segments.map((s) => [s.name, s.share]), [["Exchanges", 0.64], ["Mortgage technology", 0.17]]);
  assert.deepEqual(r.products.map((s) => [s.name, s.share]), [["Energy futures and options", 0.17]]);
  assert.deepEqual(segmentLines(r), ["Segment: Exchanges: 64% of revenue", "Segment: Mortgage technology: 17% of revenue", "Product line: Energy futures and options: 17% of revenue"]);
  assert.equal(segmentRevenue("<html>no tags</html>"), null);
});

test("segment names come from the filing's label file when there is one", () => {
  const lab = `<link:labelLink>
    <link:loc xlink:type="locator" xlink:href="ice-20251231.xsd#ice_MortgageTechnologySegmentMember" xlink:label="loc_mt"/>
    <link:label xlink:type="resource" xlink:label="lab_mt" xlink:role="http://www.xbrl.org/2003/role/label">Mortgage Technology [Member]</link:label>
    <link:labelArc xlink:type="arc" xlink:from="loc_mt" xlink:to="lab_mt"/>
  </link:labelLink>`;
  const labels = parseLabels(lab);
  assert.equal(labels.get("ice:MortgageTechnologySegmentMember"), "Mortgage Technology");
  assert.equal(segmentRevenue(html, labels).segments[1].name, "Mortgage Technology");
  assert.equal(memberLabel("cme:ClearingAndTransactionFeesMember"), "Clearing and transaction fees");
});

test("segment revenue: the operating-segments marker is ignored; eliminations and legal entities are left out", () => {
  const CON = "srt:ConsolidationItemsAxis";
  const h = `<html><ix:header>
${ctx("t", "2025-01-01", "2025-12-31")}
${ctx("r", "2025-01-01", "2025-12-31", [[CON, "us-gaap:OperatingSegmentsMember"], [SEG, "spgi:RatingsSegmentMember"]])}
${ctx("rl", "2025-01-01", "2025-12-31", [[CON, "srt:ReportableLegalEntitiesMember"], [SEG, "spgi:RatingsSegmentMember"]])}
${ctx("i", "2025-01-01", "2025-12-31", [[CON, "us-gaap:OperatingSegmentsMember"], [SEG, "spgi:IndicesSegmentMember"]])}
${ctx("el", "2025-01-01", "2025-12-31", [[CON, "us-gaap:IntersegmentEliminationMember"], [SEG, "spgi:RatingsSegmentMember"]])}
</ix:header>${fact(R, "t", "15,336")} ${fact(R, "r", "4,549")} ${fact(R, "rl", "4,724")} ${fact(R, "i", "1,839")} ${fact(R, "el", "175")}</html>`;
  const r = segmentRevenue(h);
  assert.deepEqual(r.segments.map((s) => [s.name, s.usd]), [["Ratings", 4549e6], ["Indices", 1839e6]]);
  assert.equal(r.basis, "gross");
});

test("segment revenue: an exchange that passes rebates through is measured on revenue less those costs (NDAQ)", () => {
  const CON = "srt:ConsolidationItemsAxis";
  const OPS = [CON, "us-gaap:OperatingSegmentsMember"];
  const SUB = "srt:SubsegmentsAxis";
  const h = `<html><ix:header>
${ctx("t", "2025-01-01", "2025-12-31")}
${ctx("ms", "2025-01-01", "2025-12-31", [OPS, [SEG, "ndaq:MarketServicesMember"]])}
${ctx("cap", "2025-01-01", "2025-12-31", [OPS, [SEG, "ndaq:CapitalAccessPlatformsMember"]])}
${ctx("idx", "2025-01-01", "2025-12-31", [OPS, [SUB, "ndaq:IndexMember"], [SEG, "ndaq:CapitalAccessPlatformsMember"]])}
${ctx("dls", "2025-01-01", "2025-12-31", [OPS, [SUB, "ndaq:DataListingServicesMember"], [SEG, "ndaq:CapitalAccessPlatformsMember"]])}
${ctx("reb", "2025-01-01", "2025-12-31", [[PROD, "ndaq:TransactionRebatesMember"]])}
</ix:header>
${fact(R, "t", "8,000")} ${fact(R, "ms", "4,200")} ${fact(R, "cap", "1,600")}
${fact("us-gaap:CostOfGoodsAndServicesSold", "reb", "3,000")}
${fact("us-gaap:GrossProfit", "t", "5,000")} ${fact("us-gaap:GrossProfit", "ms", "1,200")}
${fact("us-gaap:GrossProfit", "idx", "800")} ${fact("us-gaap:GrossProfit", "dls", "900")}</html>`;
  const r = segmentRevenue(h);
  assert.equal(r.basis, "net");
  assert.equal(r.total, 5000e6);
  // Capital access platforms: the sum of its subsegments.
  assert.deepEqual(r.segments.map((s) => [s.name, s.share]), [["Capital access platforms", 0.34], ["Market services", 0.24]]);
  assert.deepEqual(r.products.map((s) => s.name), ["Data listing services", "Index"]);
  // Without the rebates, gross revenue is used.
  const r2 = segmentRevenue(h.replace("TransactionRebatesMember", "TechnologyMember"));
  assert.equal(r2.basis, "gross");
  assert.equal(r2.total, 8000e6);
});

test("segment revenue: a product line split by asset class counts the asset classes as product lines (CME)", () => {
  const h = `<html><ix:header>
${ctx("t", "2025-01-01", "2025-12-31")}
${ctx("c", "2025-01-01", "2025-12-31", [[PROD, "cme:ClearingandtransactionfeesMember"]])}
${ctx("eq", "2025-01-01", "2025-12-31", [[PROD, "cme:ClearingandtransactionfeesMember"], ["us-gaap:DerivativeInstrumentRiskAxis", "cme:EquitiesMember"]])}
${ctx("geo", "2025-01-01", "2025-12-31", [[PROD, "cme:ClearingandtransactionfeesMember"], ["srt:StatementGeographicalAxis", "country:US"]])}
</ix:header>${fact(R, "t", "6,500")} ${fact(R, "c", "5,300")} ${fact(R, "eq", "1,170")} ${fact(R, "geo", "4,000")}</html>`;
  assert.deepEqual(segmentRevenue(h).products.map((s) => s.name), ["Clearingandtransactionfees", "Equities"]);
});
