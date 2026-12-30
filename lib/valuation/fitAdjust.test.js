// Fit rules that need more than the traits (fitAdjust.js), the two-way
// price-gap line, invested capital with operating cash only, and the
// comparison strip.

import test from "node:test";
import assert from "node:assert/strict";
import { adjustFit, peerOutlier, noValueReason, negativeCashReason, PEER_OUTLIER_MIN_GAP } from "./fitAdjust.js";
import { buildingCashDrain, methodAvailability, runDcf, priceGap, priceGapSentence, dcfBase } from "./compute.js";
import { historyDefaults } from "./assumptions.js";
import { validateAssumptions } from "../dcf.js";
import { methodComparison, DISAGREE_SENTENCE } from "./compare.js";
import { investedCapitalAt, roicFromMetrics, excessCash, OPERATING_CASH_SHARE } from "../market/investedCapital.js";
import { peerProfile } from "../market/sectors.js";
import { hasForbiddenWords } from "./wording.js";

const best = (reason = "ok") => ({ label: "best", labelText: "Best fit", reason });

function company(over = {}) {
  const FY = [2021, 2022, 2023, 2024, 2025].map((y, i) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 8e8 * 1.05 ** i, capex: 3e7 * 1.05 ** i }));
  return {
    cik: 1, ticker: "TEST", name: "Test Co", sector: "Technology", industry: "Software", is_financial: false, price: 120,
    m: { revenue_ttm: 1e9, ebitda_ttm: 2e8, operating_income_ttm: 1.6e8, net_income_ttm: 1.2e8, cash: 1e8, total_debt: 2e8, market_cap: 1.2e10, revenue_growth: 0.05, roic: 0.18, operating_margin: 0.16, shares_outstanding: 1e8 },
    ttm: { income_tax: 3e7, d_and_a: 4e7, capex: 4e7, operating_cash_flow: 1.5e8, interest_expense: 1e7 },
    fy: FY, stats: [], traits: {},
    ...over,
  };
}

test("invested capital keeps operating cash (2% of sales) and leaves out dividends owed", () => {
  // Costco at 2026-11-22: $23.2B of cash and investments, $13.3B a declared special dividend.
  const costco = { operatingIncome: 12.14e9, netIncome: 9.74e9, incomeTax: 3.01e9, totalDebt: 6.161e9, equity: 23.866e9, cashAndInvestments: 23.198e9, revenue: 311.61e9, dividendsPayable: 13.314e9 };
  const roic = roicFromMetrics(costco);
  assert.ok(roic > 0.3 && roic < 0.4, `roic ${roic}`);
  // Subtracting all cash, as before, gave 136%.
  const all = roicFromMetrics({ ...costco, revenue: 0, dividendsPayable: 0 });
  assert.ok(all > 1.3, `all-cash roic ${all}`);
  assert.equal(excessCash({ cashAndInvestments: 10, revenue: 100, owed: 3 }), 10 - 3 - OPERATING_CASH_SHARE * 100);
  assert.equal(excessCash({ cashAndInvestments: 1, revenue: 100 }), 0);
  // Capital of zero or less: no return, not a huge one.
  assert.equal(roicFromMetrics({ ...costco, equity: -40e9 }), null);
  assert.equal(investedCapitalAt({ equity: null, debt: 1, cashAndInvestments: 1, revenue: 1 }).value, null);
});

test("utilities and REITs building more than they bring in: DCF and reverse DCF don't fit, no number", () => {
  const util = company({ industry: "Utilities", ttm: { operating_cash_flow: 11.55e9, capex: 16.71e9, income_tax: 3e7, d_and_a: 4e7 } });
  const drain = buildingCashDrain(util);
  assert.equal(drain.kind, "utility");
  assert.match(drain.reason, /\$16\.71B of capital spending against \$11\.55B of cash from operations/);
  assert.equal(hasForbiddenWords(drain.reason), false);
  assert.equal(methodAvailability(util, "dcf").ok, false);
  assert.equal(methodAvailability(util, "reverse-dcf").ok, false);
  assert.equal(runDcf(util, historyDefaults(util)).unavailable, true);
  const fit = adjustFit(util, { dcf: best(), "reverse-dcf": best(), pe: best() });
  assert.equal(fit.dcf.label, "no");
  assert.equal(fit["reverse-dcf"].label, "no");
  assert.equal(fit.pe.label, "best");
  assert.equal(buildingCashDrain(company({ industry: "REITs", ttm: { operating_cash_flow: 4.15e9, capex: 7.31e9 } })).kind, "reit");
  // 80% of operating cash or less, no operating cash, or another industry: no change.
  for (const industry of ["Utilities", "REITs"]) {
    assert.equal(buildingCashDrain(company({ industry, ttm: { operating_cash_flow: 10e9, capex: 8e9 } })), null);
    assert.equal(buildingCashDrain(company({ industry, ttm: { operating_cash_flow: -1e8, capex: 5e8 } })), null);
  }
  assert.equal(buildingCashDrain(company({ industry: "Software", ttm: { operating_cash_flow: 51e9, capex: 94e9 } })), null);
});

test("utilities, REITs and pipelines spending over 80% of operating cash: doesn't fit, and never called negative free cash flow", () => {
  const ttm = { ...company().ttm, operating_cash_flow: 8.83e9, capex: 8.52e9 }; // Enbridge, 12 months to 2026-09-30
  for (const [over, kind] of [[{ industry: "Oil & Gas Midstream", sic: 4610 }, "midstream"], [{ industry: "Utilities", sic: 4922 }, "midstream"], [{ industry: "Utilities", sic: 4911 }, "utility"], [{ industry: "REITs", sic: 6798 }, "reit"]]) {
    const c = company({ ...over, ttm });
    const drain = buildingCashDrain(c);
    assert.equal(drain.kind, kind);
    assert.match(drain.reason, /more than 80% of the cash from its operations .*\(\$8\.52B of capital spending against \$8\.83B of cash from operations over the last 12 months\), so little free cash flow is left\./);
    assert.doesNotMatch(drain.reason, /negative|gap/);
    assert.equal(hasForbiddenWords(drain.reason), false);
    const fit = adjustFit(c, { dcf: best(), "reverse-dcf": best() });
    assert.deepEqual([fit.dcf.label, fit["reverse-dcf"].label], ["no", "no"]);
    assert.equal(runDcf(c, historyDefaults(c)).unavailable, true);
    // Above 100% free cash flow is negative, and the reason says so.
    const above = buildingCashDrain(company({ ...over, ttm: { ...ttm, capex: 9e9 } })).reason;
    assert.match(above, /so its free cash flow is negative/);
    assert.equal(hasForbiddenWords(above), false);
  }
  // Exactly 80% isn't more than 80%.
  assert.equal(buildingCashDrain(company({ sic: 4610, ttm: { operating_cash_flow: 10e9, capex: 8e9 } })), null);
});

test("negative free cash flow over the last 12 months: the DCF is at most Use with caution", () => {
  const amzn = { operating_cash_flow: 168.3e9, capex: 215.192e9 };
  const reason = negativeCashReason({ ttm: amzn });
  assert.equal(reason, "It spent $215.19B on equipment and facilities over the last 12 months, more than the $168.30B its operations brought in, so its free cash flow was −$46.89B. A DCF adds up future cash flow, so the result depends heavily on when, and how far, you assume that turns around.");
  assert.match(negativeCashReason({ ttm: { operating_cash_flow: -5e7, capex: 1e7 } }), /^Its operations used \$50\.0M of cash over the last 12 months, and it spent \$10\.0M on equipment and facilities, so its free cash flow was −\$60\.0M\./);
  assert.match(negativeCashReason({ ttm: { operating_cash_flow: -5e7, capex: null } }), /^Its operations used \$50\.0M of cash over the last 12 months, so its free cash flow was −\$50\.0M\./);
  for (const ttm of [{}, { operating_cash_flow: null, capex: 5 }, { operating_cash_flow: 10, capex: 10 }, { operating_cash_flow: 10, capex: null }]) assert.equal(negativeCashReason({ ttm }), null);
  assert.equal(hasForbiddenWords(reason), false);

  // A DCF that still gives a value, one year's spending above operating cash.
  const c = company({ ttm: { ...company().ttm, operating_cash_flow: 1.5e8, capex: 1.6e8 } });
  assert.ok(runDcf(c, historyDefaults(c)).base > 0);
  assert.deepEqual([adjustFit(c, { dcf: best() }).dcf.label, adjustFit(c, { dcf: best() }).dcf.reason], ["caution", negativeCashReason(c)]);
  // Another caution: both reasons. Doesn't fit stays as it is.
  assert.equal(adjustFit(c, { dcf: { label: "caution", reason: "Its margin moves." } }).dcf.reason, `Its margin moves. ${negativeCashReason(c)}`);
  assert.equal(adjustFit(c, { dcf: { label: "no", reason: "x" } }).dcf.reason, "x");
  // A reason that already gives the spending isn't repeated.
  const none = company({ m: { ...company().m, total_debt: 9e10 }, ttm: { ...company().ttm, capex: 9.4e8, operating_cash_flow: 5.1e8 } });
  assert.equal(adjustFit(none, { dcf: best() }).dcf.reason, noValueReason(none));
});

test("a DCF with no positive value is Use with caution, with the reason in plain words", () => {
  const c = company({ m: { ...company().m, total_debt: 9e10 }, ttm: { ...company().ttm, capex: 9.4e8, operating_cash_flow: 5.1e8 } });
  assert.equal(runDcf(c, historyDefaults(c)).unavailable, true);
  const fit = adjustFit(c, { dcf: best() });
  assert.equal(fit.dcf.label, "caution");
  assert.match(fit.dcf.reason, /^It spent \$940\.0M on equipment and facilities over the last 12 months, more than the \$510\.0M/);
  assert.match(noValueReason({ m: { operating_income_ttm: -3.43e9 }, ttm: {} }), /^It lost \$3\.43B from operations/);
});

test("peer multiples: Best fit becomes caution when margin or growth is far outside the peers", () => {
  const rows = [0.005, 0.046, 0.063, 0.068, 0.078, 0.082, 0.093, 0.11, 0.142, 0.149, 0.164, 0.17, 0.182, 0.253, 0.266, 0.439, 0.612].map((operating_margin) => ({ operating_margin, revenue_growth: 0.07 }));
  const profile = peerProfile(rows);
  const bench = { level: "custom", kind: "manual", group_name: "Payment networks", metric: "pe", p25: 11.5, median: 19.4, p75: 26.8, n: 17, profile };
  const ma = company({ m: { ...company().m, operating_margin: 0.586, revenue_growth: 0.164 }, peerGroups: { pe: bench } });
  const o = peerOutlier(ma, "pe");
  assert.equal(o.metric, "operating_margin");
  assert.match(o.reason, /^It keeps 59% of its revenue as operating profit, compared with an operating margin of 14% for the typical company its price is compared with, so a typical peer's P\/E is a poor match for it\.$/);
  const fit = adjustFit(ma, { pe: best(), "forward-pe": best(), "cycle-pe": best(), dcf: { label: "caution", reason: "x" } });
  assert.equal(fit.pe.label, "caution");
  assert.equal(fit["forward-pe"].label, "caution");
  assert.equal(fit["cycle-pe"].label, "caution");
  // Inside the peers: unchanged.
  assert.equal(peerOutlier(company({ m: { ...company().m, operating_margin: 0.15, revenue_growth: 0.07 }, peerGroups: { pe: bench } }), "pe"), null);
  // Past the 10th percentile but within 5 points of the median: unchanged.
  const small = { ...bench, profile: peerProfile([0.0423, 0.045, 0.05, 0.052, 0.06, 0.084].map((operating_margin) => ({ operating_margin }))) };
  assert.ok(0.039 < small.profile.operating_margin.p10 && small.profile.operating_margin.median - 0.039 < PEER_OUTLIER_MIN_GAP);
  assert.equal(peerOutlier(company({ m: { ...company().m, operating_margin: 0.039 }, peerGroups: { pe: small } }), "pe"), null);
  // A loss reads as a loss.
  assert.match(peerOutlier(company({ m: { ...company().m, operating_margin: -0.53 }, peerGroups: { pe: bench } }), "pe").reason, /^It loses 53% of its revenue at the operating level/);
});

test("the price-gap line shows when the DCF base is more than double the price too", () => {
  // Same shares (market cap ÷ price), a much lower price.
  const c = company({ price: 5, m: { ...company().m, market_cap: 5e8 } });
  const plan = historyDefaults(c);
  const r = runDcf(c, plan);
  assert.ok(r.base > 2 * c.price, `base ${r.base}`);
  const g = r.extra.priceGap;
  assert.equal(g.direction, "above");
  const line = priceGapSentence(g);
  assert.match(line, /^This DCF base is [\d.]+ times the closing price\. The current price assumes (sales shrinking about [\d.]+% a year|about [\d.]+% yearly sales growth) for 10 years/);
  assert.equal(hasForbiddenWords(line), false);
  const a = validateAssumptions({ ...plan.assumptions, ...dcfBase(c) });
  assert.equal(priceGap(c, a, 1.9 * c.price), null);
});

test("the comparison strip lists each method's base and says methods can disagree", () => {
  const c = company({ fit: { dcf: best(), pe: best(), "ev-sales": { label: "caution", reason: "x" } }, stats: [
    { level: "industry", group_name: "Software", metric: "pe", p25: 2, median: 3, p75: 4, n: 20 },
    { level: "industry", group_name: "Software", metric: "ev_sales", p25: 20, median: 30, p75: 40, n: 20 },
  ] });
  const x = methodComparison(c, null);
  const ids = x.rows.map((r) => r.id);
  assert.ok(ids.includes("dcf") && ids.includes("pe") && ids.includes("ev-sales"));
  assert.ok(!ids.includes("reverse-dcf"));
  assert.equal(x.disagree, true);
  assert.equal(x.sentence, DISAGREE_SENTENCE);
  assert.equal(hasForbiddenWords(DISAGREE_SENTENCE), false);
  assert.doesNotMatch(DISAGREE_SENTENCE, /right|correct|best|should/i);
});

test("P/E uses earnings without one-time items, for the company and every peer", async () => {
  const { coreEarnings, withCoreEarnings, ONE_TIME_SHARE } = await import("../market/coreEarnings.js");
  assert.equal(ONE_TIME_SHARE, 0.5);
  // FIS, 12 months to 2026-09-30: a gain on its Worldpay stake.
  const fis = coreEarnings({ netIncome: 3.464e9, operatingIncome: 2.119e9, interestExpense: 7.08e8, incomeTax: 3.46e8 });
  assert.equal(fis.adjusted, true);
  const rate = 3.46e8 / (3.464e9 + 3.46e8);
  assert.ok(Math.abs(fis.value - (2.119e9 - 7.08e8) * (1 - rate)) < 1);
  assert.ok(fis.oneTime > 2e9);
  // Ordinary differences (interest earned on cash, small items) keep net income.
  const ma = coreEarnings({ netIncome: 16.96e9, operatingIncome: 21.27e9, interestExpense: 0.81e9, incomeTax: 3.96e9 });
  assert.deepEqual([ma.adjusted, ma.value], [false, 16.96e9]);
  // No operating profit line (banks): not checked.
  assert.equal(coreEarnings({ netIncome: 6e10, operatingIncome: null, interestExpense: null, incomeTax: 2e10 }).checked, false);
  // No interest figure: only net income far above operating earnings is caught.
  assert.equal(coreEarnings({ netIncome: 7.05e9, operatingIncome: 4.09e9, interestExpense: null, incomeTax: 1.3e9 }).adjusted, true);
  assert.equal(coreEarnings({ netIncome: 11.8e9, operatingIncome: 14.25e9, interestExpense: null, incomeTax: 3.4e9 }).checked, false);
  // Operating earnings under 2% of sales: not checked (interest on cash can't be told apart).
  assert.equal(coreEarnings({ netIncome: 1.3e8, operatingIncome: 4e6, interestExpense: 0, incomeTax: -1e8, revenue: 6e8 }).checked, false);
  // A peer row: P/E then comes from market cap ÷ operating earnings.
  const { fund } = withCoreEarnings({ net_income_ttm: 3.464e9, eps_ttm: 6.69, operating_income_ttm: 2.119e9 }, { interest_expense: 7.08e8, income_tax: 3.46e8 });
  assert.equal(fund.eps_ttm, null);
  assert.equal(fund.reported_net_income_ttm, 3.464e9);
  assert.ok(fund.net_income_ttm < 1.5e9);
  const { priceMetrics } = await import("../market/metrics.js");
  const pm = priceMetrics(fund, { price: 24, sharesOutstanding: 5.2e8, isFinancial: false });
  assert.ok(Math.abs(pm.pe - (24 * 5.2e8) / fund.net_income_ttm) < 1e-9);
  assert.ok(pm.pe > 9, `P/E ${pm.pe}`);
  assert.ok(Math.abs(fund.one_time_ttm - fis.oneTime) < 1);

  // On the page, in plain words with the source.
  const { oneTimeHeadline, oneTimeNote, hasForbiddenWords } = await import("./wording.js");
  const core = { ...fis, periodEnd: "2026-09-30" };
  assert.equal(oneTimeHeadline(core), "Earnings exclude a one-time gain of $2.18B");
  assert.match(oneTimeNote(core), /^Earnings exclude a one-time gain of \$2\.18B\. Net income over the 12 months to 2026-09-30 was \$3\.46B; operating profit of \$2\.12B less \$708\.0M of interest, after 9\.1% tax, is \$1\.28B\. .*Source: the company's 10-K and 10-Q filings with the SEC\./);
  assert.equal(hasForbiddenWords(oneTimeNote(core)), false);
  assert.equal(oneTimeHeadline({ ...core, oneTime: -5e8 }), "Earnings exclude a one-time charge of $500.0M");
  assert.equal(oneTimeHeadline(ma), null);
  const { keyStats } = await import("./grades.js");
  const pe = keyStats({ m: { pe: 9.7, core_earnings: core }, stats: [] }).find((t) => t.id === "pe");
  assert.match(pe.detail, /Earnings exclude a one-time gain of \$2\.18B \(\$3\.46B of net income as reported in the 10-K and 10-Q filings\)/);
});

test("a DCF whose forecast years' cash flow is negative in total is Use with caution", async () => {
  const { afterForecastReason } = await import("./fitAdjust.js");
  const reason = afterForecastReason({ ttm: { capex: 94.45e9, operating_cash_flow: 51.28e9 } });
  assert.match(reason, /^It spent \$94\.45B on equipment and facilities over the last 12 months, more than the \$51\.28B its operations brought in, so with assumptions from its own figures the forecast years' cash flow is negative in total and all of the DCF value comes from the years after them\./);
  assert.match(afterForecastReason({ ttm: {} }), /^Its projected cash flow is negative through the forecast years, so all of the DCF value comes from the years after them\./);
});
