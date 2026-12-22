import { test } from "node:test";
import assert from "node:assert/strict";
import { withCapitalSpending, hasOwnPropertyLines } from "./capitalSpending.js";
import { extractFinancials } from "./xbrl.js";

const year = (y, val) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, form: "10-K", filed: `${y + 1}-02-10`, accn: `a-${y}` });
const facts = (tags) => ({ facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([t, list]) => [t, { units: { USD: list.map(([y, v]) => year(y, v)) } }])) } });
const spending = (cf, opts) => Object.fromEntries((withCapitalSpending(cf, opts).facts.finmodel?.CapitalSpending?.units.USD || []).map((f) => [f.end.slice(0, 4), f.val]));
const IMP = "PaymentsForCapitalImprovements";

test("capital improvements as the only line are the whole capital spending (Corning), and reach the capex figure", () => {
  const cf = facts({ [IMP]: [[2024, 965e6], [2025, 1282e6]], NetCashProvidedByUsedInOperatingActivities: [[2024, 1.9e9], [2025, 2.7e9]] });
  assert.deepEqual(spending(cf, { industry: "Metals & Mining" }), { 2024: 965e6, 2025: 1282e6 });
  const p = extractFinancials(cf, { fiscalYearEnd: "1231", industry: "Metals & Mining" }).periods.find((x) => x.type === "FY" && x.end === "2025-12-31");
  assert.equal(p.values.capex.value, 1282e6);
  assert.equal(p.values.capex.tag, "finmodel:CapitalSpending");
});

test("beside a property and equipment line it's only a part (Churchill Downs)", () => {
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 70e6]], PaymentsToAcquireOtherPropertyPlantAndEquipment: [[2025, 205e6]] }), { industry: "Hotels & Leisure" }), {});
});

test("banks: never (work on foreclosed property)", () => {
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 1e5]] }), { industry: "Banks" }), {});
});

test("property companies: improvements + building + property bought, one amount under two names counted once", () => {
  const cf = facts({
    [IMP]: [[2025, 100e6]], PaymentsToDevelopRealEstateAssets: [[2025, 40e6]], PaymentsForConstructionInProcess: [[2025, 40e6]],
    PaymentsToAcquireOtherRealEstate: [[2025, 300e6]], PaymentsToAcquireRealEstateHeldForInvestment: [[2025, 300e6]],
  });
  assert.deepEqual(spending(cf, { industry: "REITs" }), { 2025: 440e6 });
  assert.deepEqual(spending(cf, { industry: "REITs", ownPropertyLines: true }), {}, "more spending under its own tags: the sum would be short");
  // The ordinary sums in concepts.js already cover this one.
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 100e6]], PaymentsToAcquireRealEstate: [[2025, 300e6]] }), { industry: "REITs" }), {});
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 133e6]], PaymentsToAcquireProductiveAssets: [[2025, 142e6]] }), { industry: "REITs" }), {}, "CoreCivic's total is its productive assets line");
});

test("beside productive assets: the total when larger, or when the company has reported it alone; else a part", () => {
  const P = "PaymentsToAcquireProductiveAssets", other = { industry: "Insurance" };
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 68e6]], [P]: [[2025, 3e6]] }), other), { 2025: 68e6 });
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 102e6]], [P]: [[2025, 730e6]] }), other), {});
  assert.deepEqual(spending(facts({ [IMP]: [[2024, 36e6], [2025, 36e6]], [P]: [[2025, 81e6]] }), other), { 2024: 36e6, 2025: 36e6 });
});

test("a negative amount isn't used", () => {
  assert.deepEqual(spending(facts({ [IMP]: [[2019, -51000]] }), { industry: "Business Services" }), {});
});

test("own property lines: development and purchases count, stakes, loans and deposits don't", () => {
  const f = (tag, o = {}) => ({ taxonomy: null, unit: "USD", dims: [], tag, val: 5, start: "2025-01-01", end: "2025-12-31", ...o });
  assert.equal(hasOwnPropertyLines([f("PaymentsForDevelopmentActivities")]), true);
  assert.equal(hasOwnPropertyLines([f("PaymentsToAcquireRealEstateAndOtherAssets")]), true);
  assert.equal(hasOwnPropertyLines([f("PaymentsForDepositsOnLandOptionContracts"), f("PaymentsToAcquireInterestInRealEstateJointVenture"), f("PaymentsForDevelopmentActivities", { val: 0 }), f("PaymentsToDevelopRealEstateAssets", { taxonomy: "us-gaap" })]), false);
});

test("a year beside a larger equipment line in the same filing shows it's a part, for the years before and the year after", () => {
  const PPE = "PaymentsToAcquirePropertyPlantAndEquipment", soft = { industry: "Software & IT Services" };
  assert.deepEqual(spending(facts({ [IMP]: [[2014, 16e6], [2016, 7e6], [2017, 8e6], [2021, 244e6]], [PPE]: [[2016, 62e6]] }), soft), { 2021: 244e6 });
  // A smaller line beside it (Corning's machinery) doesn't change the other years.
  assert.deepEqual(spending(facts({ [IMP]: [[2018, 2242e6], [2020, 1377e6]], PaymentsToAcquireMachineryAndEquipment: [[2018, 68e6]] }), soft), { 2020: 1377e6 });
  // An earlier filing can be another company's (before a merger).
  const cf = facts({ [IMP]: [[2022, 1e5], [2023, 2e5]], [PPE]: [[2022, 3e5]] });
  Object.assign(cf.facts["us-gaap"][PPE].units.USD[0], { accn: "other", filed: "2022-12-31" });
  assert.deepEqual(spending(cf, soft), { 2023: 2e5 });
});

test("mortgage lenders: never", () => {
  assert.deepEqual(spending({ cik: 1577670, ...facts({ [IMP]: [[2025, 8e6]] }) }, { industry: "REITs" }), {});
  // More put into loans than into property (Ellington Financial).
  assert.deepEqual(spending(facts({ [IMP]: [[2021, 2e6]], PaymentsToAcquireLoansReceivable: [[2021, 2018e6]] }), { industry: "Real Estate Services" }), {});
});

test("property companies: land and property under the other-equipment name are added unless they repeat a line", () => {
  const O = "PaymentsToAcquireOtherPropertyPlantAndEquipment", reit = { industry: "REITs" };
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 100e6]], [O]: [[2025, 30e6]], PaymentsToAcquireLand: [[2025, 5e6]] }), reit), { 2025: 135e6 });
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 40e6]], [O]: [[2025, 40e6]], PaymentsToAcquireOtherRealEstate: [[2025, 600e6]] }), reit), { 2025: 640e6 });
});

test("property companies: two different building lines, the larger; property bought and developed in one line (Realty Income)", () => {
  const reit = { industry: "REITs" };
  assert.deepEqual(spending(facts({ [IMP]: [[2018, 235e6]], PaymentsToDevelopRealEstateAssets: [[2018, 75e6]], PaymentsForConstructionInProcess: [[2018, 418e6]] }), reit), { 2018: 653e6 });
  assert.deepEqual(spending(facts({ [IMP]: [[2016, 13e6]], PaymentsToAcquireAndDevelopRealEstate: [[2016, 1799e6]] }), reit), { 2016: 1812e6 });
  assert.deepEqual(spending(facts({ [IMP]: [[2025, 253e6]], PaymentsToDevelopRealEstateAssets: [[2025, 44e6]], PaymentsToAcquireBuildings: [[2025, 147e6]], PaymentsToAcquireFurnitureAndFixtures: [[2025, 36e6]] }), reit), { 2025: 480e6 });
});

test("a year split by a change of owner: a larger equipment line for part of it shows improvements are a part (Bally's)", () => {
  const cf = facts({ [IMP]: [[2025, 161e6]], PaymentsToAcquirePropertyPlantAndEquipment: [] });
  cf.facts["us-gaap"].PaymentsToAcquirePropertyPlantAndEquipment.units.USD.push({ ...year(2025, 167.9e6), start: "2025-02-08" });
  assert.deepEqual(spending(cf, { industry: "Hotels & Leisure" }), {});
});

test("a larger net purchases line in the same filing shows improvements are a part (GEE Group)", () => {
  assert.deepEqual(spending(facts({ [IMP]: [[2024, 1e5]], PaymentsForProceedsFromProductiveAssets: [[2024, 1.9e5]] }), { industry: "Business Services" }), {});
});

test("a company that buys more notes than property is a lender (Safehold as iStar); a figure read from the statement is kept", () => {
  assert.deepEqual(spending(facts({ [IMP]: [[2016, 104e6]], PaymentsToAcquireNotesReceivable: [[2016, 400e6]] }), { industry: "REITs" }), {});
  const cf = facts({ [IMP]: [[2025, 100e6]] });
  const read = { ...cf, facts: { ...cf.facts, finmodel: { CapitalSpending: { units: { USD: [year(2025, 250e6)] } } } } };
  assert.equal(withCapitalSpending(read, { industry: "REITs" }), read);
});

test("years no statement was read for come from the tag rules, only when those give the statement's figure in the years both have", () => {
  const cf = facts({ [IMP]: [[2020, 90e6], [2021, 95e6], [2025, 100e6]] });
  const with25 = (v) => ({ ...cf, facts: { ...cf.facts, finmodel: { CapitalSpending: { units: { USD: [year(2025, v)] } } } } });
  assert.deepEqual(spending(with25(100e6), { industry: "Business Services" }), { 2020: 90e6, 2021: 95e6, 2025: 100e6 });
  assert.deepEqual(spending(with25(140e6), { industry: "Business Services" }), { 2025: 140e6 });
});
