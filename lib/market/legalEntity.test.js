import { test } from "node:test";
import assert from "node:assert/strict";
import { filingsWithGaps, registrants, parentEntityFacts, mergeLegalEntity, legalEntityFacts } from "./legalEntity.js";
import { extractFinancials } from "./xbrl.js";

const ctx = (id, dims, when) => `<context id="${id}"><entity><identifier scheme="x">1</identifier>${dims.length ? `<segment>${dims.map(([a, m]) => `<xbrldi:explicitMember dimension="${a}">${m}</xbrldi:explicitMember>`).join("")}</segment>` : ""}</entity><period>${when.length === 2 ? `<startDate>${when[0]}</startDate><endDate>${when[1]}</endDate>` : `<instant>${when[0]}</instant>`}</period></context>`;
const Y = ["2025-01-01", "2025-12-31"], E = ["2025-12-31"];
const TOTALS = { NetIncomeLoss: 100, NetCashProvidedByUsedInOperatingActivities: 300, Assets: 5000, StockholdersEquity: 900 };
// entities: { key: { dims, facts } }; names: { key: registrant name }.
function filing(entities, names) {
  let c = "", f = "";
  for (const [k, { dims, facts }] of Object.entries(entities)) {
    c += ctx(`${k}-y`, dims, Y) + ctx(`${k}-e`, dims, E);
    for (const [tag, v] of Object.entries(facts)) f += `<us-gaap:${tag} contextRef="${k}-${/^(Net|Interest|Revenue)/.test(tag) ? "y" : "e"}" unitRef="usd" decimals="-3">${v}</us-gaap:${tag}>`;
    if (names[k]) f += `<dei:EntityRegistrantName contextRef="${k}-y">${names[k]}</dei:EntityRegistrantName>`;
  }
  return `<xbrl xmlns:us-gaap="http://fasb.org/us-gaap/2025" xmlns:dei="http://xbrl.sec.gov/dei/2025"><unit id="usd"><measure>iso4217:USD</measure></unit>${c}${f}</xbrl>`;
}
const K = { accession: "a-1", form: "10-K", filed: "2026-02-20" };
const legal = (m) => [["dei:LegalEntityAxis", m]];
const at = (r, tag) => r.facts["us-gaap"]?.[tag]?.units.USD[0].val;

test("the company's own legal entity is read by its name, never its partnership's (Tanger)", () => {
  const r = parentEntityFacts(filing({
    own: { dims: [], facts: {} },
    a: { dims: legal("skt:TangerIncMember"), facts: TOTALS },
    b: { dims: legal("skt:TangerPropertiesLimitedPartnershipMember"), facts: { ...TOTALS, NetIncomeLoss: 105 } },
  }, { own: "TANGER INC", b: "TANGER PROPERTIES LIMITED PARTNERSHIP" }), K);
  assert.equal(r.member, "LegalEntityAxis=TangerIncMember");
  assert.equal(at(r, "NetIncomeLoss"), 100);
});

test("an entity named differently is read when nearly all its figures equal the undimensioned ones (Cinemark)", () => {
  const more = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`InterestLine${i}`, 10 + i]));
  const build = (names, own = more) => filing({
    own: { dims: [], facts: own },
    a: { dims: legal("cnk:CnkMember"), facts: { ...TOTALS, ...more } },
    b: { dims: legal("cnk:CusaMember"), facts: TOTALS },
  }, names);
  assert.equal(parentEntityFacts(build({ own: "Cinemark Holdings, Inc.", b: "Cinemark USA, Inc." }), K).member, "LegalEntityAxis=CnkMember");
  const off = Object.fromEntries(Object.entries(more).map(([k, v]) => [k, v * 2]));
  assert.equal(parentEntityFacts(build({ own: "Cinemark Holdings, Inc.", b: "Cinemark USA, Inc." }, off), K).member, null);
});

test("a predecessor's figures and a parent-only schedule are never read", () => {
  // A newly listed company whose report covers the business before the IPO.
  assert.equal(parentEntityFacts(filing({ own: { dims: [], facts: {} }, a: { dims: legal("x:OperatingLLCMember"), facts: TOTALS } }, { own: "New Corp" }), K).member, null);
  // Parent-only schedule beside consolidated totals, with a co-registrant.
  const parentOnly = [["srt:ConsolidatedEntitiesAxis", "srt:ParentCompanyMember"]];
  const names = { own: "Parent Inc", b: "Parent LP" };
  const b = { dims: legal("x:ParentLPMember"), facts: {} };
  assert.equal(parentEntityFacts(filing({ own: { dims: [], facts: { Assets: 9000 } }, a: { dims: parentOnly, facts: TOTALS }, b }, names), K).member, null);
  // Mid-America: no consolidated total without a dimension, so it's the company.
  assert.equal(parentEntityFacts(filing({ own: { dims: [], facts: {} }, a: { dims: parentOnly, facts: TOTALS }, b }, names), K).member, "ConsolidatedEntitiesAxis=ParentCompanyMember");
});

test("registrants come from the cover page; amendments and full reports aren't gaps", () => {
  assert.deepEqual(registrants(filing({ own: { dims: [], facts: {} }, b: { dims: legal("x:SubMember"), facts: {} } }, { own: "A", b: "B" })), [{ name: "A", member: null }, { name: "B", member: "SubMember" }]);
  const fact = (tag, accn, form) => ({ [tag]: { units: { USD: [{ end: "2025-12-31", val: 1, accn, form, filed: "2026-02-20" }] } } });
  const full = Object.assign({}, ...Object.keys(TOTALS).map((t) => fact(t, "full", "10-K")));
  assert.deepEqual(filingsWithGaps({ facts: { "us-gaap": full } }), []);
  assert.deepEqual(filingsWithGaps({ facts: { "us-gaap": fact("Goodwill", "am", "10-K/A") } }), []);
  assert.deepEqual(filingsWithGaps({ facts: { "us-gaap": fact("Assets", "g", "10-K") } })[0].missing, ["income", "equity", "cashFlow"]);
});

test("the entity's figures replace the same filing's parent-only ones", () => {
  const cf = { cik: 7, facts: { "us-gaap": { Assets: { units: { USD: [{ end: "2025-12-31", val: 0, accn: "a-1", form: "10-K", filed: "2026-02-20" }, { end: "2024-12-31", val: 8, accn: "a-0", form: "10-K", filed: "2025-02-20" }] } } } } };
  const add = { "us-gaap": { Assets: { units: { USD: [{ end: "2025-12-31", val: 5000, accn: "a-1", form: "10-K", filed: "2026-02-20" }] } } } };
  assert.deepEqual(mergeLegalEntity(cf, [add]).facts["us-gaap"].Assets.units.USD.map((f) => f.val), [8, 5000]);
  assert.equal(mergeLegalEntity(cf, []), cf);
});

test("a company without the problem costs two filings at most", async () => {
  let n = 0;
  const sec = { document: async () => { n++; return filing({ own: { dims: [], facts: {} } }, { own: "A" }); } };
  const USD = [1, 2, 3, 4].map((i) => ({ end: "2025-12-31", val: i, accn: `000-${i}`, form: "10-Q", filed: `2025-0${i}-01` }));
  const sub = { filings: { recent: { accessionNumber: USD.map((f) => f.accn), primaryDocument: USD.map(() => "a.htm") } } };
  const r = await legalEntityFacts(sec, 7, sub, { facts: { "us-gaap": { Goodwill: { units: { USD } } } } });
  assert.deepEqual([r.add.length, n], [0, 2]);
});

test("a 10-Q that repeats an old fiscal year doesn't empty it (Elevance 2020)", () => {
  const y = { start: "2020-01-01", end: "2020-12-31", val: 4572 };
  const USD = [{ ...y, accn: "k", form: "10-K", filed: "2023-02-15" }, { ...y, accn: "q", form: "10-Q", filed: "2023-10-18" }];
  const p = extractFinancials({ facts: { "us-gaap": { NetIncomeLoss: { units: { USD } } } } }, { fiscalYearEnd: "1231" }).periods.find((x) => x.type === "FY");
  assert.equal(p.values.net_income.value, 4572);
});

test("secured debt inside notes payable isn't added again (Mid-America 2017)", () => {
  const at = (val) => ({ units: { USD: [{ end: "2017-12-31", val, accn: "k", form: "10-K", filed: "2018-02-23" }] } });
  const debt = (unsecured) => extractFinancials({ facts: { "us-gaap": { NotesPayable: at(4502), SecuredDebt: at(976), UnsecuredDebt: at(unsecured), Assets: at(11000), NetIncomeLoss: { units: { USD: [{ start: "2017-01-01", end: "2017-12-31", val: 328, accn: "k", form: "10-K", filed: "2018-02-23" }] } } } } }, { fiscalYearEnd: "1231" }).periods.find((x) => x.type === "FY").values.total_debt.value;
  assert.equal(debt(3526), 4502);
  assert.equal(debt(100), 5478);
});
