import test from "node:test";
import assert from "node:assert/strict";
import { dealEffect, dealName, oneRowPerQuarter } from "../market/deals.js";
import { activeDeal, dealGap, dealSales, dealGrowth } from "./deals.js";
import { revenueGrowthPath, workingCapitalRate, profitGrowth, fundedGrowth } from "./assumptions.js";
import { runDcf, dcfBase, methodAvailability, isCycleCompany, ownedStock, ownedStockSentence, makeResult } from "./compute.js";
import { adjustFit } from "./fitAdjust.js";
import { defaultsFor } from "./assumptions.js";
import { insurerCash } from "./data.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const DEAL = [["BusinessAcquisitionAxis", "BigCoIncMember"]];
const PF = "BusinessAcquisitionsProFormaRevenue";
const fact = (tag, start, end, val, dims = DEAL, unit = "USD") => ({ tag, start, end, val, dims, unit });
const price = (date, val, dims = DEAL) => fact("BusinessCombinationConsiderationTransferred1", date, date, val, dims);
const Q = (period_end, revenue) => ({ period_type: "Q", period_end, revenue });
// A calendar-year company with 100 a quarter that bought BigCo (70 a quarter) on 2026-04-01.
const rows = [
  { period_type: "FY", period_end: "2024-12-31", revenue: 380 }, { period_type: "FY", period_end: "2025-12-31", revenue: 400 },
  ...["2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31"].map((d) => Q(d, 100)), Q("2026-06-30", 175), Q("2026-09-30", 175),
];
const facts = [price("2026-04-01", 500), fact(PF, "2025-01-01", "2025-12-31", 680), fact(PF, "2025-01-01", "2025-09-30", 510), fact(PF, "2026-01-01", "2026-09-30", 525)];
const run = (over = {}) => dealEffect({ facts, rows, ttm: { end: "2026-09-30", revenue: 550 }, today: "2026-12-21", ...over });

test("a deal: size, like-for-like growth and twelve months of combined sales from the filing", () => {
  const d = run();
  assert.equal(d.name, "Big Co");
  close(d.added, 0.7, 1e-9);
  close(d.growth.rate, 525 / 510 - 1);
  assert.ok(d.partial);
  close(d.proFormaSales.value, 525 + 680 - 510);
});

test("a deal: small ones, old ones and figures in another currency don't count", () => {
  assert.equal(run({ facts: [price("2026-04-01", 50), fact(PF, "2025-01-01", "2025-12-31", 440)] }), null);
  assert.equal(run({ facts: facts.map((f) => ({ ...f, unit: "CAD" })) }), null);
  // Pro forma sales that include a deal from before the two years.
  const old = [["BusinessAcquisitionAxis", "OlderIncMember"]];
  assert.equal(run({ facts: [price("2026-09-01", 20), price("2024-07-05", 900, old), fact(PF, "2024-01-01", "2024-12-31", 900, [])] }), null);
  // A signed agreement isn't a closed deal.
  assert.equal(run({ facts: facts.map((f) => ({ ...f, dims: [["BusinessAcquisitionAxis", "MergerAgreementBigCoMember"]] })) })?.name ?? null, null);
});

test("a deal: sales tagged a thousand times too large are read at the right scale", () => {
  const big = rows.map((r) => ({ ...r, revenue: r.revenue * 1e6 }));
  const f = facts.map((x) => ({ ...x, val: x.val * 1e6 * (x.end === "2025-12-31" ? 1000 : 1) }));
  close(run({ facts: f, rows: big, ttm: { end: "2026-09-30", revenue: 550e6 } }).added, 0.7);
});

test("the same quarter under two end dates counts once (Waters)", () => {
  assert.deepEqual(oneRowPerQuarter([Q("2025-09-30", 800), Q("2025-09-27", 800), Q("2025-06-28", 771)]).map((r) => r.period_end), ["2025-06-28", "2025-09-27"]);
  assert.equal(dealName("BerryGlobalGroupIncMember"), "Berry Global Group");
});

const company = (over = {}) => ({
  cik: 1, ticker: "TEST", name: "Test Co", sector: "Technology", industry: "Software", is_financial: false, price: 50, priceDate: "2026-12-18",
  m: { revenue_ttm: 1e9, ebitda_ttm: 2e8, operating_income_ttm: 1.6e8, operating_margin: 0.16, net_income_ttm: 1.2e8, cash: 1e8, total_debt: 2e8, market_cap: 5e9, revenue_growth: 0.6, roic: 0.18 },
  ttm: { period_end: "2026-09-30", revenue: 1e9, income_tax: 3e7, d_and_a: 4e7, capex: 6e7, interest_expense: 1e7 },
  fy: [2019, 2020, 2021, 2022, 2023, 2024, 2025].map((y, i) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 4e8 * 1.05 ** i, operating_income: 6e7 * 1.05 ** i, d_and_a: 2e7 * 1.05 ** i, capex: 2.4e7 * 1.05 ** i })),
  recentGrowth: { rate: 0.6, from: "2025-10-01", to: "2026-09-30", priorTo: "2025-09-30" },
  stats: [{ level: "industry", group_name: "Software", metric: "revenue_growth", p25: 0, median: 0.03, p75: 0.1, n: 30 }],
  traits: {}, ...over,
});
const deal = { name: "Big Co", date: "2026-04-01", added: 0.7, partial: true, growth: null, proFormaSales: null };

test("growth never includes bought sales: like-for-like from the filing, else before the deal, held to the industry median", () => {
  close(revenueGrowthPath(company()).growth[0], 0.3);
  close(revenueGrowthPath(company({ traits: { deal: { ...deal, growth: { rate: 0.04, start: "a", end: "b" } } } })).growth[0], 0.04);
  const before = revenueGrowthPath(company({ traits: { deal } }));
  close(before.growth[0], 0.03);
  assert.match(before.reason, /the last year before Big Co was bought, held to its industry's median/);
  assert.ok(dealGrowth(company(), { ...deal, growth: { rate: 0.5, mixed: true } }, 0.03).capped);
  // Two years later the deal no longer matters.
  assert.equal(activeDeal(company({ priceDate: "2028-04-10", traits: { deal } })), null);
});

test("part of a year of bought sales: pro forma sales are the base, else the projections aren't shown", () => {
  const without = company({ traits: { deal } });
  assert.match(dealGap(without), /^Its purchase of Big Co closed in April 2026\./);
  for (const id of ["dcf", "reverse-dcf", "forward-pe"]) assert.equal(methodAvailability(without, id).ok, false);
  const withPf = company({ traits: { deal: { ...deal, proFormaSales: { value: 1.4e9, reported: 1e9, end: "2026-09-30" } } } });
  assert.equal(dcfBase(withPf).baseRevenue, 1.4e9);
  assert.ok(dealSales(withPf).proForma);
  const r = runDcf(withPf, { ...defaultsFor("dcf", withPf), source: "history" });
  assert.match(r.inputs[0].label, /with the acquired business in all of them/);
  const fit = adjustFit(withPf, { dcf: { label: "best" } });
  assert.equal(fit.dcf.label, "caution");
  assert.match(fit.dcf.reason, /Big Co closed in April 2026 and added about 70% to its sales/);
});

test("partnerships: the general partner's part, outside owners and preferred units come out of the value", () => {
  const c = company({ traits: { owners: { partnership: true, unitShare: 0.8, how: "profit per unit × units", year: "2025-12-31", minority: 3e7, preferred: 2e7 } } });
  const plain = dcfBase(company()), b = dcfBase(c);
  close(b.sharesOutstanding, plain.sharesOutstanding / 0.8, 1e-3);
  close(b.netDebt, plain.netDebt + 5e7);
  const r = runDcf(c, { ...defaultsFor("dcf", c), source: "history" });
  assert.ok(r.inputs.some((i) => /general partner's share/.test(i.label)) && r.inputs.some((i) => i.label === "Preferred units"));
});

test("midstream: growth from profit, never more than its spending supports, and no sales cycle", () => {
  const c = company({ sic: 4610, sector: "Energy", industry: "Oil & Gas Midstream" });
  assert.equal(isCycleCompany(c), false);
  close(profitGrowth(c).rate, 0.05);
  const f = fundedGrowth(c, 0.025);
  assert.ok(f.rate > 0.025);
  // Spending below D&A supports only long-term growth.
  const idle = company({ sic: 4610, sector: "Energy", industry: "Oil & Gas Midstream", ttm: { ...c.ttm, capex: 1e7 }, fy: c.fy.map((r) => ({ ...r, capex: 1e6 })) });
  close(revenueGrowthPath(idle).growth[0], 0.025);
});

test("memory chips follow the cycle rule; with under 7 years there is no DCF", () => {
  const c = company({ cik: 2023554, fy: company().fy.slice(-4) });
  assert.ok(isCycleCompany(c));
  assert.match(methodAvailability(c, "dcf").reason, /It makes memory chips/);
});

test("working capital above 20% counts only when sales at least doubled over the years measured", () => {
  const hist = (end) => [2021, 2022, 2023, 2024].map((y, i) => ({ end: `${y}-12-31`, revenue: 100 + ((end - 100) * i) / 3, nwc: 0.35 * (100 + ((end - 100) * i) / 3) }));
  close(workingCapitalRate({ traits: { workingCapital: hist(150) } }).rate, 0.2);
  close(workingCapitalRate({ traits: { workingCapital: hist(400) } }).rate, 0.35);
});

test("a DCF over 5 times the price is hidden and logged, never changed; low results stay", () => {
  const c = company({ price: 2, m: { ...company().m, market_cap: 2e8 } });
  const r = runDcf(c, { ...defaultsFor("dcf", c), source: "history" });
  assert.ok(r.unavailable && r.base === null);
  assert.deepEqual(r.flags.map((f) => [f.code, f.severity]), [["dcf_far_above_price", "hide"]]);
  assert.ok(r.flags[0].details.ratio > 5);
  const low = company({ price: 900, m: { ...company().m, market_cap: 9e10 } });
  assert.ok(runDcf(low, { ...defaultsFor("dcf", low), source: "history" }).base > 0);
});

test("a result with a flag is never Best fit", () => {
  const c = company({ fit: { pe: { label: "best", labelText: "Best fit", reason: "x" } } });
  assert.equal(makeResult(c, "pe", { low: 40, base: 50, high: 60 }).fit.label, "best");
  assert.equal(makeResult(c, "pe", { low: 400, base: 500, high: 600 }).fit.label, "caution");
});

test("stock in other companies: one line, outside the value", () => {
  const c = company({ traits: { ownedStock: { value: 7e8, date: "2026-09-30" } } });
  assert.equal(ownedStockSentence(ownedStock(c)), "Not counted: about $7.00 per share of stock it owns in other companies.");
  assert.equal(ownedStock(company({ traits: { ownedStock: { value: 1e6 } } })), null);
  close(dcfBase(c).netDebt, dcfBase(company()).netDebt);
});

test("health insurers: long-term bonds never count, whoever the insurer is", () => {
  const m = { cash: 10, short_term_investments: 5, long_term_marketable_securities: 40, cash_and_investments: 55 };
  assert.equal(insurerCash({ industry: "Managed Health Care" }, m).cash_and_investments, 15);
  assert.equal(insurerCash({ cik: 64803, industry: "Food & Drug Retail" }, m).cash_and_investments, 15);
  assert.equal(insurerCash({ industry: "Software" }, m).cash_and_investments, 55);
});
