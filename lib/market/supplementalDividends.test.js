import { test } from "node:test";
import assert from "node:assert/strict";
import { supplementalFromInstance, supplementalShares, withSupplementalShares } from "./supplementalDividends.js";

const ctx = (id, start, end, dims = []) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="http://www.sec.gov/CIK">1396440</xbrli:identifier>${dims.length ? `<xbrli:segment>${dims.map(([a, m]) => `<xbrldi:explicitMember dimension="${a}">${m}</xbrldi:explicitMember>`).join("")}</xbrli:segment>` : ""}</xbrli:entity><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate></xbrli:period></xbrli:context>`;
const doc = (body, ctxs) => `<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:us-gaap="http://fasb.org/us-gaap/2025" xmlns:main="http://www.mainstcapital.com/20251231" xmlns:bbdc="http://www.barings.com/20251231" xmlns:xbrldi="http://xbrl.org/2006/xbrldi">${ctxs}<xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit><xbrli:unit id="ps"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unitNumerator><xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>${body}</xbrli:xbrl>`;
const pay = (c, v) => `<us-gaap:PaymentsOfDividendsCommonStock contextRef="${c}" unitRef="usd" decimals="-3">${v}</us-gaap:PaymentsOfDividendsCommonStock>`;
const D = "us-gaap:DividendsAxis";

test("Main Street Capital: dividends paid by type in the 10-K and 10-Q give the 12 months' supplemental part", () => {
  const tenK = doc(pay("fy", 378010000) + pay("fyR", 270657000) + pay("fyS", 107353000)
    // Declared after the year end: not paid in it.
    + `<us-gaap:CommonStockDividendsPerShareDeclared contextRef="next" unitRef="ps">0.3</us-gaap:CommonStockDividendsPerShareDeclared>`,
    ctx("fy", "2025-01-01", "2025-12-31") + ctx("fyR", "2025-01-01", "2025-12-31", [[D, "main:O2025ARegularDividendsMember"]])
    + ctx("fyS", "2025-01-01", "2025-12-31", [[D, "main:O2025ASupplementalDividendsMember"]])
    + ctx("next", "2026-01-01", "2026-03-31", [[D, "main:O2026Q1SupplementalDividendsMember"], ["us-gaap:SubsequentEventTypeAxis", "us-gaap:SubsequentEventMember"]]));
  const tenQ = doc(pay("y", 301522000) + pay("yS", 83940000) + pay("p", 282323000) + pay("pS", 80364000),
    ctx("y", "2026-01-01", "2026-09-30") + ctx("yS", "2026-01-01", "2026-09-30", [[D, "main:O2026A3SupplementalDividendsMember"]])
    + ctx("p", "2025-01-01", "2025-09-30") + ctx("pS", "2025-01-01", "2025-09-30", [[D, "main:O2025A3SupplementalDividendsMember"]]));
  const periods = supplementalFromInstance(tenK, tenQ);
  assert.equal(periods.some((p) => p.start === "2026-01-01" && p.end === "2026-03-31"), false);
  const s = supplementalShares(periods, ["2025-12-31"], "2026-09-30");
  assert.deepEqual(s.map((x) => [x.end, !!x.ttm, x.supplemental, x.total]), [
    ["2025-12-31", false, 107353000, 378010000],
    ["2026-09-30", true, 107353000 + 83940000 - 80364000, 378010000 + 301522000 - 282323000],
  ]);
  const rows = withSupplementalShares([{ end: "2024-12-31", nii: 1 }, { end: "2025-12-31", nii: 2 }, { end: "2026-09-30", ttm: true, nii: 3 }], periods);
  assert.equal(rows[0].supplementalShare, undefined, "a year the filings don't split stays whole");
  assert.ok(Math.abs(rows[2].supplementalShare - 110929000 / 397209000) < 1e-12);
});

test("a company's own special-dividend tags: declared and paid are the same dividend once (Barings BDC)", () => {
  const ps = (tag, c, v) => `<${tag} contextRef="${c}" unitRef="ps">${v}</${tag}>`;
  const xml = doc(ps("us-gaap:CommonStockDividendsPerShareCashPaid", "fy", 1.19) + ps("bbdc:CommonStockDividendsPerShareDeclaredSpecial", "fy", 0.15) + ps("bbdc:CommonStockDividendsPerSharePaidSpecial", "fy", 0.15),
    ctx("fy", "2025-01-01", "2025-12-31"));
  const [x] = supplementalShares(supplementalFromInstance(xml), ["2025-12-31"]);
  assert.ok(Math.abs(x.share - 0.15 / 1.19) < 1e-12);
});

test("without a split in the filings, nothing is assumed", () => {
  const xml = doc(pay("fy", 100), ctx("fy", "2025-01-01", "2025-12-31"));
  assert.deepEqual(supplementalFromInstance(xml), []);
  const rows = [{ end: "2025-12-31", nii: 1 }];
  assert.equal(withSupplementalShares(rows, []), rows);
});
