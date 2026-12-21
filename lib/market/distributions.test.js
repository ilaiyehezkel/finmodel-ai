import { test } from "node:test";
import assert from "node:assert/strict";
import { withDistributions, checkDistributions, isPartnership } from "./distributions.js";
import { extractFinancials, profitInputs, toDay } from "./xbrl.js";
import { LISTED_EXCHANGES } from "./universe.js";

const fy = (y, val) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, accn: `k-${y}`, form: "10-K", filed: `${y + 1}-02-20`, fy: y, fp: "FY" });
const usd = (...v) => ({ units: { USD: v } });
const cf = (entityName, g) => ({ entityName, facts: { "us-gaap": { PartnersCapital: usd(), ...g } } });
const paid = (c) => withDistributions(c).facts.finmodel?.PartnershipDistributions?.units.USD.map((f) => f.val) ?? null;

test("partnership distributions: cash paid to limited partners (Enterprise Products); corporations never", () => {
  const g = { DistributionMadeToLimitedPartnerCashDistributionsPaid: usd(fy(2025, 4678e6)) };
  assert.deepEqual(paid(cf("ENTERPRISE PRODUCTS PARTNERS L.P.", g)), [4678e6]);
  assert.equal(isPartnership(cf("Targa Resources Corp.", g)), false);
  assert.equal(paid(cf("GEN Restaurant Group, Inc.", g)), null);
});

test("partnership distributions: preferred and minority payments come off the partners' capital figure (Plains)", () => {
  const g = { PartnersCapitalAccountDistributions: usd(fy(2025, 1733e6)), PaymentsOfDividendsMinorityInterest: usd(fy(2025, 447e6)) };
  assert.deepEqual(paid(cf("PLAINS ALL AMERICAN PIPELINE LP", g)), [1286e6]);
  // Unless per unit × units says they weren't in it.
  const own = { ...g, DistributionsPerLimitedPartnershipUnitOutstanding: { units: { "USD/shares": [fy(2025, 4)] } }, WeightedAverageLimitedPartnershipUnitsOutstanding: { units: { shares: [fy(2025, 433e6)] } } };
  assert.deepEqual(paid(cf("X LP", own)), [1733e6]);
});

test("partnership distributions: an uncorroborated cash flow line isn't used (XPLR)", () => {
  assert.equal(paid(cf("XPLR Infrastructure, LP", { PaymentsOfCapitalDistribution: usd(fy(2025, 421e6)) })), null);
  assert.deepEqual(paid(cf("GLOBAL PARTNERS LP", { PaymentsOfCapitalDistribution: usd(fy(2025, 127e6)), PartnersCapitalAccountDistributions: usd(fy(2025, 127e6)) })), [127e6]);
});

test("distributions check: a quarter's per-unit figure is dropped, a missing total is worked out, units paid in kind aren't", () => {
  const per = (value) => ({ value, tag: "finmodel:DistributionsPerUnit" });
  const total = (value) => ({ value, tag: "finmodel:PartnershipDistributions" });
  const sph = { dividends_paid: total(86e6), dividends_per_share: per(0.325) };
  checkDistributions(sph, 66e6);
  assert.equal(sph.dividends_per_share, null);
  const bsm = { dividends_paid: null, dividends_per_share: per(1.35) };
  checkDistributions(bsm, 211.7e6);
  assert.equal(Math.round(bsm.dividends_paid.value / 1e6), 286);
  const seen = {};
  const iep = { dividends_paid: total(288e6), dividends_per_share: per(2) };
  checkDistributions(iep, 562e6, seen);
  assert.equal(iep.dividends_paid, null);
  const next = { dividends_paid: null, dividends_per_share: per(2) };
  checkDistributions(next, 675e6, seen);
  assert.equal(next.dividends_paid, null);
});

test("revenue: a zero in one tag never beats another tag's figure (Summit Midstream 2020, Flowserve); a real zero stays", () => {
  const rev = (g) => extractFinancials({ facts: { "us-gaap": { NetIncomeLoss: usd(fy(2020, 1e6)), ...g } } }).periods.find((p) => p.type === "FY").values.revenue?.value;
  assert.equal(rev({ Revenues: usd(fy(2020, 0)), RevenueFromContractWithCustomerExcludingAssessedTax: usd(fy(2020, 383473000)) }), 383473000);
  assert.equal(rev({ Revenues: usd(fy(2020, 0)) }), 0);
  assert.equal(rev({ Revenues: usd(fy(2020, 5e6)), RevenueFromContractWithCustomerExcludingAssessedTax: usd(fy(2020, 4e6)) }), 5e6);
});

test("REIT gains: a net line replaces gains and impairments; control gains add; 12 months fill missing pieces with zero", () => {
  const net = { facts: { "us-gaap": { GainLossOnSaleOfProperties: usd(fy(2025, 5)), ImpairmentOfRealEstate: usd(fy(2025, 7)) }, finmodel: { GainsNetOfImpairments: usd(fy(2025, 40)) } } };
  const [a] = profitInputs(net, [toDay("2025-12-31")]);
  assert.equal(a.gains, 40);
  assert.equal(a.impairments, undefined);
  const control = { facts: { "us-gaap": { GainLossOnSaleOfProperties: usd(fy(2025, 5)) }, finmodel: { ControlGains: usd(fy(2025, 30)) } } };
  assert.equal(profitInputs(control, [toDay("2025-12-31")])[0].gains, 35);
  const ytd = { start: "2026-01-01", end: "2026-09-30", val: 125, accn: "q", form: "10-Q", filed: "2026-10-30" };
  const part = { facts: { "us-gaap": { GainLossOnSaleOfProperties: usd(fy(2025, 27), ytd) } } };
  assert.equal(profitInputs(part, [toDay("2025-12-31")], toDay("2026-09-30")).find((r) => r.ttm).gains, 152);
});

test("the Texas Stock Exchange counts as a listing (Energy Transfer)", () => assert.ok(LISTED_EXCHANGES.has("TXSE")));
