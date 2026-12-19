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
