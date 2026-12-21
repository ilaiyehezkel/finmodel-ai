import { test } from "node:test";
import assert from "node:assert/strict";
import { reportedFfoFromInstance, ffoCompanyFacts } from "./ffo.js";
import { profitInputs, toDay, alignSigns } from "./xbrl.js";

const ctx = (id, start, end, member) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="http://www.sec.gov/CIK">1591670</xbrli:identifier>${member ? `<xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementBusinessSegmentsAxis">${member}</xbrldi:explicitMember></xbrli:segment>` : ""}</xbrli:entity><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate></xbrli:period></xbrli:context>`;
const doc = (body, ctxs) => `<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:us-gaap="http://fasb.org/us-gaap/2025" xmlns:fpi="http://www.farmlandpartners.com/20251231" xmlns:xbrldi="http://xbrl.org/2006/xbrldi">${ctxs}<xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit>${body}</xbrli:xbrl>`;

test("reported FFO: Farmland Partners tags it on its single segment; adjusted FFO isn't used", () => {
  const xml = doc(
    `<fpi:FundsFromOperations contextRef="s25" unitRef="usd" decimals="-3">18297000</fpi:FundsFromOperations>
     <fpi:FundsFromOperations contextRef="s24" unitRef="usd" decimals="-3">13680000</fpi:FundsFromOperations>
     <fpi:AdjustedFundsFromOperation contextRef="s25" unitRef="usd" decimals="-3">17872000</fpi:AdjustedFundsFromOperation>`,
    ctx("s25", "2025-01-01", "2025-12-31", "fpi:SingleReportableSegmentMember") + ctx("s24", "2024-01-01", "2024-12-31", "fpi:SingleReportableSegmentMember"));
  const list = reportedFfoFromInstance(xml);
  assert.deepEqual(list.map((f) => [f.end, f.val, f.tag]), [["2025-12-31", 18297000, "fpi:FundsFromOperations"], ["2024-12-31", 13680000, "fpi:FundsFromOperations"]]);
  const [{ cf }] = ffoCompanyFacts(1591670, { accession: "0001104659-26-017533", form: "10-K", filed: "2026-02-19" }, list);
  const inp = profitInputs(cf, ["2024-12-31", "2025-12-31"].map(toDay));
  assert.deepEqual(inp.map((r) => [r.end, r.ffo]), [["2024-12-31", 13680000], ["2025-12-31", 18297000]]);
});

test("reported FFO: one of several segments isn't the whole company", () => {
  const xml = doc(
    `<fpi:FundsFromOperations contextRef="a" unitRef="usd">5</fpi:FundsFromOperations><fpi:FundsFromOperations contextRef="b" unitRef="usd">7</fpi:FundsFromOperations>`,
    ctx("a", "2025-01-01", "2025-12-31", "fpi:OfficeMember") + ctx("b", "2025-01-01", "2025-12-31", "fpi:RetailMember"));
  assert.deepEqual(reportedFfoFromInstance(xml), []);
});

test("gains with the cash flow sign are flipped back when a filing's comparatives are the negatives of earlier ones (Camden)", () => {
  const f = (start, end, val, accn, form, filed) => ({ start, end, val, accn, form, filed });
  const cf = { facts: { "us-gaap": { GainLossOnDispositionOfAssets1: { units: { USD: [
    f("2025-01-01", "2025-09-30", 132938000, "q3-25", "10-Q", "2025-11-07"),
    f("2025-01-01", "2025-12-31", 260910000, "k-25", "10-K", "2026-02-12"),
    f("2026-01-01", "2026-06-30", 68100000, "q2-26", "10-Q", "2026-07-31"),
    f("2026-01-01", "2026-09-30", -1041608000, "q3-26", "10-Q", "2026-11-06"),
    f("2025-01-01", "2025-09-30", -132938000, "q3-26", "10-Q", "2026-11-06"),
  ] } } } } };
  const aligned = alignSigns(cf, ["GainLossOnDispositionOfAssets1"]).facts["us-gaap"].GainLossOnDispositionOfAssets1.units.USD;
  assert.deepEqual(aligned.filter((x) => x.accn === "q3-26").map((x) => x.val), [1041608000, 132938000]);
  assert.equal(aligned.find((x) => x.accn === "k-25").val, 260910000);
  const [ttm] = profitInputs(cf, [], toDay("2026-09-30"));
  assert.equal(ttm.gains, 260910000 + 1041608000 - 132938000);
});
