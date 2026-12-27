import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStatement, statedColumns, isSpendingLine, needsStatement, readStatedSpending, withStatedSpending } from "./statedSpending.js";
import { extractFinancials } from "./xbrl.js";

const td = (v) => `<td class="${v < 0 ? "num" : "nump"}">${v === null ? "&#160;" : v < 0 ? `(${(-v).toLocaleString("en-US")})` : `$ ${v.toLocaleString("en-US")}`}<span></span>\n</td>`;
const row = ([tag, label, ...v]) => `<tr class="ro"><td class="pl"><a class="a" href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_${tag}', window );">${label}</a></td>${v.map(td).join("")}</tr>`;
const page = (rows, { unit = "Thousands", spans = [[12, 2]], dates = ["Dec. 31, 2025", "Dec. 31, 2024"] } = {}) => `<table class="report"><tr><th class="tl"><strong>CASH FLOWS - USD ($)<br> $ in ${unit}</strong></th>${spans.map(([m, n]) => `<th class="th" colspan="${n}">${m} Months Ended</th>`).join("")}</tr><tr>${dates.map((d) => `<th class="th"><div>${d}</div></th>`).join("")}</tr>${rows.map(row).join("\n")}</table>`;
const TANGER = [
  ["us-gaap_NetCashProvidedByUsedInOperatingActivities", "Net cash provided by operating activities", 295369, 260678],
  ["us-gaap_PaymentsToDevelopRealEstateAssets", "Additions to rental property", -90200, -100400],
  ["us-gaap_PaymentsToAcquireRealEstate", "Acquisition of real estate assets", -183000, -76100],
  ["us-gaap_PaymentsToAcquireOtherProductiveAssets", "Additions to non-real estate assets", -5900, -7600],
  ["skt_AdditionsToDeferredLeaseCosts", "Additions to deferred lease costs", -5000, -2800],
  ["us-gaap_PaymentsToAcquireInterestInJointVenture", "Additions to investments in unconsolidated joint ventures", -9000, null],
  ["us-gaap_ProceedsFromSaleOfRealEstate", "Net proceeds from sale of real estate assets", 1000, 500],
  ["us-gaap_NetCashProvidedByUsedInInvestingActivities", "Net cash used in investing activities", -292100, -186400],
  ["us-gaap_PaymentsForCapitalImprovements", "Costs relating to construction included in accounts payable", -20000, -10000],
];

test("a property company's spending is every line for property in the investing section, once (Tanger)", () => {
  const [y25, y24] = statedColumns(parseStatement(page(TANGER)));
  assert.equal(y25.end, "2025-12-31");
  assert.equal(y25.total, 284100e3);
  assert.equal(y24.total, 186900e3);
  assert.equal(y25.lines.length, 4, "no joint venture, proceeds or note below the section");
});

test("deposits, loans, companies bought and software aren't counted; purchases with deposits are", () => {
  const is = (tag, label) => isSpendingLine({ tag, label });
  assert.equal(is("us-gaap_PaymentsForDepositsOnRealEstateAcquisitions", "Real estate acquisitions and deposits"), true);
  assert.equal(is("us-gaap_PaymentsForDepositsOnRealEstateAcquisitions", "Purchase deposit"), false);
  assert.equal(is("us-gaap_PaymentsForDepositsOnRealEstateAcquisitions", "Deposits for acquisition of hotel properties"), false);
  assert.equal(is("glpi_PaymentsForOriginationOfRealEstateLoans", "Originations of real estate loans"), false);
  assert.equal(is("us-gaap_PaymentsToAcquireOtherProductiveAssets", "Acquisition of SmartStop, net of cash acquired"), false);
  assert.equal(is("us-gaap_PaymentsToAcquireSoftware", "Software purchases"), false);
  assert.equal(is("svc_PropertyManagersPurchasesWithRestrictedCash", "Hotel managers' purchases with restricted cash"), true);
  assert.equal(is("xhr_PaymentstoAcquireBusinessesGrossTangibleAssets", "Purchase of investment properties"), true);
});

test("outside property companies, assets bought in a deal aren't capital spending beside the ordinary line (Ryan Specialty)", () => {
  const p = parseStatement(page([
    ["us-gaap_PaymentsForCapitalImprovements", "Capital expenditures", -68, -47],
    ["us-gaap_PaymentsToAcquireProductiveAssets", "Asset acquisitions", -3, null],
    ["us-gaap_NetCashProvidedByUsedInInvestingActivities", "Total cash flows used in investing activities", -71, -47],
  ], { unit: "Millions" }));
  assert.equal(statedColumns(p, { property: false })[0].total, 68e6);
});

const nic = (end, start, val) => ({ start, end, val, form: "10-K", filed: "2026-02-20", accn: "a" });
const cfOf = (list) => ({ cik: 1, facts: { "us-gaap": { NetCashProvidedByUsedInInvestingActivities: { units: { USD: list } } } } });
const sub = { filings: { recent: { form: ["10-K"], accessionNumber: ["0000000001-26-000001"], filingDate: ["2026-02-20"], reportDate: ["2025-12-31"], primaryDocument: ["x.htm"] } } };
const sec = (html) => ({ document: async (u) => (/FilingSummary/.test(u) ? "<Report><ShortName>CONSOLIDATED STATEMENTS OF CASH FLOWS</ShortName><HtmlFileName>R7.htm</HtmlFileName></Report>" : html) });

test("a column is used only when its net investing cash flow is the one in company facts; the sum becomes the capex figure", async () => {
  const cf = cfOf([nic("2025-12-31", "2025-01-01", -292100e3), nic("2024-12-31", "2024-01-01", -999e3)]);
  const stated = await readStatedSpending(sec(page(TANGER)), 1, sub, cf, { industry: "REITs" });
  assert.deepEqual(stated.periods.map((p) => p.end), ["2025-12-31"]);
  const { periods } = extractFinancials(withStatedSpending(cf, stated), { fiscalYearEnd: "1231", industry: "REITs" });
  const y = periods.find((p) => p.type === "FY" && p.end === "2025-12-31").values.capex;
  assert.equal(y.value, 284100e3);
  assert.equal(y.tag, "finmodel:CapitalSpending");
});

test("a lender's statement isn't used, and banks aren't read", async () => {
  const rows = TANGER.map((r) => (r[0].includes("JointVenture") ? ["us-gaap_PaymentsToAcquireNotesReceivable", "Originations of loans", -900000, -900000] : r));
  const stated = await readStatedSpending(sec(page(rows)), 1, sub, cfOf([nic("2025-12-31", "2025-01-01", -292100e3)]), { industry: "REITs" });
  assert.equal(stated.lender, true);
  assert.equal(withStatedSpending(cfOf([]), stated).facts.finmodel, undefined);
  assert.equal(needsStatement({ facts: { "us-gaap": { PaymentsForCapitalImprovements: {} } } }, { industry: "Banks" }), false);
});

test("a year split by a change of owner isn't read as a full year", () => {
  const p = parseStatement(page([
    ["us-gaap_PaymentsToAcquirePropertyPlantAndEquipment", "Capital expenditures", -16424, -167869],
    ["us-gaap_NetCashProvidedByUsedInInvestingActivities", "Net cash used in investing activities", -17697, 1737559],
  ], { spans: [[1, 1], [11, 1]], dates: ["Feb. 07, 2025", "Dec. 31, 2025"] }));
  assert.deepEqual(statedColumns(p, { property: false }), []);
});

test("lines given only by part of the company count when they are what the statement leaves out (Rayonier, DiamondRock); a partnership's repeat doesn't", () => {
  const member = (name) => ["ryn_InvestingActivitiesAxis", name, null, null];
  const heading = ["us-gaap_NetCashProvidedByUsedInInvestingActivitiesAbstract", "INVESTING ACTIVITIES", null, null];
  const main = [
    ["us-gaap_NetCashProvidedByUsedInOperatingActivities", "CASH PROVIDED BY OPERATING ACTIVITIES", 256700, 261600],
    ["us-gaap_PaymentsToAcquireTimberlands", "Purchase of timberlands", -22400, -48600],
    ["us-gaap_PaymentsForProceedsFromOtherInvestingActivities", "Other", 1900, -2400],
  ];
  const net = (a, b) => ["us-gaap_NetCashProvidedByUsedInInvestingActivities", "CASH USED FOR INVESTING ACTIVITIES", a, b];
  const parts = [
    member("Large dispositions"), heading, ["us-gaap_ProceedsFromSaleOfProductiveAssets", "Net proceeds from large dispositions", null, 484800],
    member("Continuing operations"), heading, ["us-gaap_PaymentsToAcquireOtherPropertyPlantAndEquipment", "Capital expenditures", -50000, -62100],
  ];
  const fits = statedColumns(parseStatement(page([...main, net(-70500, 371700), ...parts])));
  assert.deepEqual(fits.map((c) => c.total), [72400e3, 110700e3]);
  const whole = statedColumns(parseStatement(page([...main, net(-20500, -51000), ...parts])));
  assert.deepEqual(whole.map((c) => c.total), [22400e3, 48600e3]);
});

test("a blank beside other years' spending is a zero", () => {
  const p = (end, total, lines) => ({ start: `${end.slice(0, 4)}-01-01`, end, total, lines, reported: true, accn: "a", form: "10-K", filed: "2026-02-20" });
  const cf = withStatedSpending(cfOf([]), { periods: [p("2025-12-31", 0, []), p("2024-12-31", 5e6, [{ tag: "us-gaap_PaymentsToAcquireLand", label: "Land", value: 5e6 }])] });
  assert.deepEqual(cf.facts.finmodel.CapitalSpending.units.USD.map((f) => f.val), [0, 5e6]);
});

test("payments printed as positive are money out: every line (Crown Castle), or one (EPR); a refund stays a refund", () => {
  const op = ["us-gaap_NetCashProvidedByUsedInOperatingActivities", "Operating", 900, 900];
  const total = (rows) => statedColumns(parseStatement(page([op, ...rows], { unit: "Millions" })))[0].total;
  assert.equal(total([
    ["us-gaap_PaymentsToAcquireProductiveAssets", "Capital expenditures", 1310, 1229],
    ["us-gaap_PaymentsToAcquireBusinessesNetOfCashAcquired", "Payments for acquisitions, net of cash acquired", 35, 111],
    ["us-gaap_NetCashProvidedByUsedInInvestingActivities", "Net cash used for investing activities", -1345, -1340],
  ]), 1310e6);
  const epr = (net) => [
    ["us-gaap_PaymentsToAcquireProductiveAssets", "Acquisition of rental properties", 563, 24],
    ["us-gaap_PaymentsToDevelopRealEstateAssets", "Additions to properties under development", -61, -70],
    ["us-gaap_ProceedsFromSaleOfProductiveAssets", "Proceeds from sale of real estate", 69, 126],
    ["us-gaap_NetCashProvidedByUsedInInvestingActivities", "Net cash used by investing activities", net, 0],
  ];
  assert.equal(total(epr(-555)), 624e6);
  assert.equal(total(epr(571)), 61e6);
});

test("property with its lease intangibles and net purchase lines count; a stake as tenant in common doesn't", () => {
  const is = (tag, label) => isSpendingLine({ tag, label });
  assert.equal(is("cto_PaymentsToAcquireProductiveAssetsNet", "Acquisition of Property, Plant, and Equipment and Intangible Lease Assets and Liabilities"), true);
  assert.equal(is("us-gaap_PaymentsToAcquireProductiveAssets", "Purchase of land, buildings, other tangible and intangible assets"), true);
  assert.equal(is("reg_PaymentsForProceedsFromAcquisitionOfOperatingRealEstate", "Acquisition of operating real estate, net of cash acquired of $3,061"), true);
  assert.equal(is("us-gaap_PaymentsForTenantImprovements", "Investment in tenancy-in-common"), false);
  assert.equal(is("us-gaap_PaymentsForPurchaseOfOtherAssets1", "Improvements and Additions to Hotel Properties"), true);
  assert.equal(is("us-gaap_PaymentsForPurchaseOfOtherAssets1", "Other assets"), false);
  assert.equal(is("us-gaap_AllowanceForFundsUsedDuringConstructionInvestingActivities", "Allowance for equity funds used during construction"), false);
  assert.equal(is("us-gaap_PaymentsToAcquireRealEstateHeldForInvestment", "Investments in real estate ventures"), false);
});

test("a landlord's development costs tagged as research bought count (Mid-America); a drug maker's don't", () => {
  const tag = "us-gaap_PaymentsToAcquireInProcessResearchAndDevelopment";
  assert.equal(isSpendingLine({ tag, label: "Development costs" }), true);
  assert.equal(isSpendingLine({ tag, label: "Acquired in-process research and development" }), false);
});
