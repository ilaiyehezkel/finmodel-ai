// Default discount rates from Damodaran's industry data (lib/valuation/discountRates.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DAMODARAN, INDUSTRY_MAP, OPERATING_DEBT_GROUPS, MIN_GROUP_FIRMS, RATE_BOUNDS, EXCHANGES, EXCHANGE_GROUP,
  damodaranGroup, companyDebtShare, discountRates,
} from "./discountRates.js";

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} ≠ ${b}`);
const BEV = "Beverage (Soft)";
const bev = DAMODARAN.industries[BEV];

// A company whose estimated debt share is `share` in an industry with EV/EBITDA `ev`
// (no cash, EBITDA 1): debt ÷ (debt + ev − debt) = debt ÷ ev.
const withDebtShare = (share, ev) => ({ ebitda_ttm: 1, total_debt: share * ev, cash_and_investments: 0 });

test("the stored table is Damodaran's US cost of capital table, January 2026, with its source and usage rules", () => {
  assert.equal(DAMODARAN.source.author, "Aswath Damodaran");
  assert.equal(DAMODARAN.source.label, "January 2026");
  assert.match(DAMODARAN.source.page, /^https:\/\/pages\.stern\.nyu\.edu\/~adamodar\/.*wacc\.html$/);
  assert.match(DAMODARAN.source.usageRules, /datahistory\.html#rules$/);
  assert.ok(Object.keys(DAMODARAN.industries).length >= 90);
  // His inputs reproduce his own numbers: cost of equity = risk-free + beta × premium,
  // cost of capital = weighted cost of equity and after-tax (25%) cost of debt.
  for (const row of Object.values(DAMODARAN.industries)) {
    close(DAMODARAN.riskFree + row.beta * DAMODARAN.equityRiskPremium, row.costOfEquity, 1e-6);
    close(row.costOfEquity * row.equityWeight + row.costOfDebt * (1 - DAMODARAN.marginalTax) * row.debtWeight, row.costOfCapital, 1e-6);
  }
});

test("every one of our industries maps to one of Damodaran's", () => {
  const src = readFileSync(new URL("../market/sectors.js", import.meta.url), "utf8");
  const ours = new Set([...src.matchAll(/\[\d+, \d+, "([^"]+)", "[^"]+"\]/g)].map((m) => m[1]));
  const overrides = JSON.parse(readFileSync(new URL("../../pipeline/sector-overrides.json", import.meta.url), "utf8")).overrides;
  for (const o of overrides) ours.add(o.industry);
  ours.delete("Other");
  assert.ok(ours.size > 50);
  for (const ind of ours) {
    assert.ok(INDUSTRY_MAP[ind], `no Damodaran industry for "${ind}"`);
    assert.ok(DAMODARAN.industries[INDUSTRY_MAP[ind]], `"${INDUSTRY_MAP[ind]}" isn't in the table`);
  }
  for (const g of OPERATING_DEBT_GROUPS) assert.ok(DAMODARAN.industries[g], g);
});

test("the group: the industry Damodaran lists the ticker in, else our mapping, else his market average when the group is small", () => {
  const tickers = { KO: BEV, XOM: "Oil/Gas (Integrated)" };
  assert.deepEqual(pick(damodaranGroup({ ticker: "KO", industry: "Food Products" }, DAMODARAN, tickers)), { name: BEV, matchedBy: "ticker" });
  assert.deepEqual(pick(damodaranGroup({ ticker: "NEW", industry: "Beverages" }, DAMODARAN, tickers)), { name: BEV, matchedBy: "industry" });
  assert.ok(DAMODARAN.industries["Oil/Gas (Integrated)"].firms < MIN_GROUP_FIRMS);
  const small = damodaranGroup({ ticker: "XOM", industry: "Integrated Oil & Gas" }, DAMODARAN, tickers);
  assert.equal(small.name, "Total Market (without financials)");
  assert.equal(small.matchedBy, "market");
  assert.deepEqual(small.tooSmall, { name: "Oil/Gas (Integrated)", firms: DAMODARAN.industries["Oil/Gas (Integrated)"].firms });
  assert.equal(damodaranGroup({ ticker: "B", industry: "Other", is_financial: true }, DAMODARAN, {}).name, "Total Market");
  const d = discountRates({ ticker: "XOM", industry: "Integrated Oil & Gas", m: {} }, DAMODARAN, tickers);
  assert.match(d.reasons.wacc, /US market average cost of capital \(Damodaran, January 2026\), because his Oil\/Gas \(Integrated\) group has only \d companies/);
});
const pick = ({ name, matchedBy }) => ({ name, matchedBy });

test("at the industry's own debt share the rates are exactly Damodaran's; less debt gives a lower cost of equity", () => {
  const at = (share) => discountRates({ ticker: "NEW", industry: "Beverages", m: withDebtShare(share, bev.evEbitda) }, DAMODARAN, {});
  const same = at(bev.debtWeight);
  close(same.debtShare, bev.debtWeight);
  close(same.costOfEquity, bev.costOfEquity);
  close(same.wacc, bev.costOfCapital);
  const low = at(0.02);
  assert.ok(low.costOfEquity < bev.costOfEquity && low.beta < bev.beta);
  const high = at(0.5);
  assert.ok(high.costOfEquity > bev.costOfEquity);
  // Hamada with the 25% marginal rate: beta_L = beta_U × (1 + 0.75 × D/E).
  const unlevered = bev.beta / (1 + 0.75 * (bev.debtWeight / (1 - bev.debtWeight)));
  close(high.beta, unlevered * (1 + 0.75 * 1));
  close(high.wacc, 0.5 * high.costOfEquity + 0.5 * bev.costOfDebt * 0.75);
  assert.equal(same.reasons.wacc,
    `${(bev.costOfCapital * 100).toFixed(1)}%, based on the Beverage (Soft) industry average cost of capital (Damodaran, January 2026), adjusted for NEW's debt: about ${Math.round(bev.debtWeight * 100)}% of its estimated value, against ${Math.round(bev.debtWeight * 100)}% for the industry.`);
});

test("debt share uses SEC debt, cash and EBITDA with the industry's EV/EBITDA; no positive EBITDA means no adjustment", () => {
  // value ≈ 10 × 100 = 1000; equity ≈ 1000 − 200 + 50 = 850; debt share = 200 ÷ 1050.
  close(companyDebtShare({ ebitda_ttm: 100, total_debt: 200, cash_and_investments: 50 }, 10), 200 / 1050);
  assert.equal(companyDebtShare({ ebitda_ttm: 100, total_debt: 2000, cash_and_investments: 0 }, 10), 0.8); // capped
  assert.equal(companyDebtShare({ ebitda_ttm: -5, total_debt: 200 }, 10), null);
  assert.equal(companyDebtShare({ ebitda_ttm: 100 }, 10), null);
  const d = discountRates({ ticker: "BIO", industry: "Beverages", m: { ebitda_ttm: -1, total_debt: 5 } }, DAMODARAN, {});
  close(d.costOfEquity, bev.costOfEquity);
  close(d.wacc, bev.costOfCapital);
  assert.match(d.reasons.costOfEquity, /Not adjusted for the company's debt, because its debt share can't be estimated \(its debt or EBITDA isn't reported, or EBITDA isn't positive\)/);
});

test("no market prices: market cap, price and EV fields don't change the rates", () => {
  const m = withDebtShare(0.1, bev.evEbitda);
  const a = discountRates({ ticker: "NEW", industry: "Beverages", m }, DAMODARAN, {});
  const b = discountRates({ ticker: "NEW", industry: "Beverages", price: 999, m: { ...m, market_cap: 1e12, price: 999, ev_ebitda: 3, pe: 40 } }, DAMODARAN, {});
  assert.deepEqual(a, b);
  const src = readFileSync(new URL("./discountRates.js", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /market_cap|\.price\b|finnhub|ev_ebitda/i);
});

test("lenders and insurers: Damodaran's cost of equity as is; a non-lender in a lending group gets its own debt weighting", () => {
  const FIN = "Financial Svcs. (Non-bank & Insurance)";
  const fin = DAMODARAN.industries[FIN];
  const bank = discountRates({ ticker: "JPM", industry: "Banks", is_financial: true, m: withDebtShare(0.1, 10) }, DAMODARAN, { JPM: "Bank (Money Center)" });
  close(bank.costOfEquity, DAMODARAN.industries["Bank (Money Center)"].costOfEquity);
  assert.match(bank.reasons.costOfEquity, /Not adjusted for debt, because borrowing is part of how banks and insurers do business/);
  const ma = discountRates({ ticker: "MA", industry: "Transaction & Payment Processing", m: withDebtShare(0.02, fin.evEbitda) }, DAMODARAN, { MA: FIN });
  close(ma.costOfEquity, fin.costOfEquity);
  close(ma.wacc, 0.98 * fin.costOfEquity + 0.02 * fin.costOfDebt * 0.75);
  assert.ok(ma.wacc > fin.costOfCapital + 0.02); // not the lenders' 5% average
  assert.match(ma.reasons.wacc, /industry average cost of equity .* combined with its after-tax cost of debt in MA's own proportions/);
});

test("rates stay between 5% and 16%, and the explanation says when the bound applied", () => {
  const util = Object.entries(DAMODARAN.industries).find(([n, r]) => r.costOfCapital < RATE_BOUNDS[0] && !OPERATING_DEBT_GROUPS.has(n) && r.firms >= MIN_GROUP_FIRMS);
  assert.ok(util, "some industry has a cost of capital under 5%");
  const [name, row] = util;
  const ind = Object.keys(INDUSTRY_MAP).find((k) => INDUSTRY_MAP[k] === name) || "X";
  const d = discountRates({ ticker: "U", industry: ind, m: {} }, DAMODARAN, { U: name });
  assert.equal(d.wacc, RATE_BOUNDS[0]);
  assert.equal(d.clamped.wacc, true);
  const one = (row.costOfCapital * 100).toFixed(1);
  const shown = one === "5.0" ? (row.costOfCapital * 100).toFixed(2) : one; // 4.98% rather than a second "5.0%"
  assert.ok(d.reasons.wacc.endsWith(`The calculation gives ${shown}%; FinModel keeps rates between 5% and 16%.`), d.reasons.wacc);
});

test("a non-lender in a lending group with unknown debt gets the group's cost of equity, not the lenders' 5% average", () => {
  const FIN = "Financial Svcs. (Non-bank & Insurance)";
  const fin = DAMODARAN.industries[FIN];
  // CME: no debt or EBITDA figure stored.
  const cme = discountRates({ ticker: "CME", industry: "Capital Markets", m: {} }, DAMODARAN, { CME: FIN });
  close(cme.wacc, fin.costOfEquity);
  assert.equal(cme.lenderAverage, true);
  assert.match(cme.reasons.wacc, /pulled down by money its lenders borrow to lend out, so the cost of equity is used/);
  // A lender in the same group keeps the group's cost of capital.
  const lender = discountRates({ ticker: "SLM", industry: "Consumer Finance & Lending", is_financial: true, m: {} }, DAMODARAN, { SLM: FIN });
  close(lender.wacc, Math.max(fin.costOfCapital, RATE_BOUNDS[0]));
});

test("exchange operators share one group, even when Damodaran doesn't list the ticker", () => {
  for (const t of EXCHANGES) {
    const g = discountRates({ ticker: t, industry: "Capital Markets", m: {} }, DAMODARAN, {});
    assert.equal(g.group, EXCHANGE_GROUP, t);
  }
  const cboe = discountRates({ ticker: "CBOE", industry: "Capital Markets", m: {} }, DAMODARAN, {});
  assert.match(cboe.reasons.wacc, /the industry he places the other exchange operators in/);
  // A broker with the same industry keeps the usual mapping.
  assert.equal(discountRates({ ticker: "XYZB", industry: "Capital Markets", m: {} }, DAMODARAN, {}).group, INDUSTRY_MAP["Capital Markets"]);
});

test("pipelines use the oil and gas distribution group, not Utilities (Enterprise Products)", () => {
  const g = damodaranGroup({ ticker: "EPD", industry: "Utilities", cik: 1061219, sic: 4922 });
  assert.equal(g.name, "Oil/Gas Distribution");
  assert.equal(damodaranGroup({ ticker: "NEWU", industry: "Utilities", cik: 1, sic: 4911 }).name, "Utility (General)");
});
