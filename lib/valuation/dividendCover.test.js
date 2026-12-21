import { test } from "node:test";
import assert from "node:assert/strict";
import { companyTraits, dividendsVsProfit3, waivedDividends, sharesOf, ttmProfit, payoutDivisor } from "./traits.js";
import { methodFit, profitMeasureText } from "./fit.js";

// TFS Financial (SEC 10-K figures, fiscal years to September): its parent,
// Third Federal Savings MHC, owns about 80% of the shares and waives its
// dividends, so cash paid ($61.7M) is a fifth of $1.17 × 280M shares.
const TFSL = [
  [2022, 74.565e6, 1.13, 58.297e6, 277.37e6], [2023, 75.25e6, 1.13, 58.294e6, 277.44e6], [2024, 79.588e6, 1.13, 58.953e6, 278.18e6],
  [2025, 90.959e6, 1.13, 59.533e6, 278.72e6], [2026, 100.716e6, 1.17, 61.697e6, 278.85e6],
];
const rows = (years) => years.map(([fy, ni, dps, paid, sh]) => ({
  fiscal_year: fy, period_end: `${fy}-09-30`, revenue: null, net_income: ni, dividends_per_share: dps, dividends_paid: paid, shares_basic: sh, total_equity: 1.9e9,
}));
const tfslTtm = { net_income: 100.716e6, dividends_per_share: 1.17, dividends_paid: 61.697e6 };

test("waived dividends: TFS Financial's DDM isn't Best fit, and the reason says why", () => {
  const before = companyTraits({ fy: rows(TFSL), ttm: tfslTtm, isFinancial: true });
  assert.equal(before.waivedDividends, null, "without the public float it isn't assumed");
  const t = companyTraits({ fy: rows(TFSL), ttm: tfslTtm, isFinancial: true, publicFloatShare: 0.18 });
  assert.ok(t.waivedDividends);
  assert.ok(Math.abs(t.waivedDividends.paidShare - 61.697 / (1.17 * 278.85)) < 1e-9);
  assert.equal(t.dividendsExceedProfit3y, false, "cash actually paid is below profit");
  const f = methodFit(t);
  assert.equal(f.ddm.label, "caution");
  assert.match(f.ddm.reason, /^Its dividend per share \(\$1\.17\) is three times its profit per share \(\$0\.36\)\. Only about a fifth of its shares received it/);
  assert.doesNotMatch(f.ddm.reason, /—/);
});

test("waived dividends: a widely held company with a low dividends-paid figure isn't a waiver (Annaly)", () => {
  // 88% of the shares are public: the gap is in the dividends-paid figure.
  const t = companyTraits({ fy: rows(TFSL), ttm: tfslTtm, isFinancial: true, publicFloatShare: 0.88 });
  assert.equal(t.waivedDividends, null);
  // A per-share figure in the wrong units (100 times too big) isn't a waiver either.
  assert.equal(waivedDividends({ ttm: { net_income: 1e7, shares_basic: 3.5e6 }, rows: rows(TFSL), regularDpsTtm: 98, paidTtm: 3.7e6, publicFloatShare: 0.4 }), null);
});

test("dividends over three years: cash actually paid, per share × shares only where it's missing", () => {
  const r = [
    { fiscal_year: 2023, net_income: 900, dividends_paid: 700 },
    { fiscal_year: 2024, net_income: 800, dividends_paid: 750 },
    { fiscal_year: 2025, net_income: 700, dividends_per_share: 2, shares_basic: 400, dividends_paid: null },
  ];
  const { dividends, netIncome, source, exceeds, measure } = dividendsVsProfit3(r);
  assert.deepEqual({ dividends, netIncome, source, exceeds, measure }, { dividends: 2250, netIncome: 2400, source: "mixed", exceeds: false, measure: "net-income" });
  r[2].net_income = 500;
  assert.equal(dividendsVsProfit3(r).exceeds, true);
  // A year without net income: unknown.
  assert.equal(dividendsVsProfit3([r[0], r[1], { fiscal_year: 2025 }]).exceeds, false);
  // A share count filed in the wrong units isn't used (F&M Bank 2022: 3,449,343,000 for 3,449,343).
  assert.equal(sharesOf({ net_income: 8.318e6, eps_diluted: 2.41, shares_basic: 3449343000, shares_diluted: 3449343 }), 3449343);
});

test("dividends over three years above profit: DDM and total payout aren't Best fit", () => {
  // A steady payer whose dividends exceeded its profit over the last 3 years.
  const fy = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({
    fiscal_year: y, period_end: `${y}-12-31`, revenue: 10e9, operating_income: 1.6e9, net_income: y >= 2024 ? 0.8e9 : 1.2e9,
    dividends_per_share: 2 + i * 0.05, dividends_paid: 0.85e9, share_repurchases: 0.1e9, stock_issued: 0, total_equity: 8e9, shares_basic: 4e8,
  }));
  const t = companyTraits({ fy, ttm: { revenue: 10e9, operating_income: 1.6e9, net_income: 1.0e9, dividends_per_share: 2.45, dividends_paid: 0.86e9 } });
  assert.equal(t.dividendsExceedProfit3y, true);
  const f = methodFit(t);
  assert.equal(f.ddm.label, "caution");
  assert.equal(f.ddm.reason, "Over the last three years it paid $2.55B in dividends, more than it earned ($2.40B of profit), so today's dividend may not last.");
  assert.notEqual(f["total-payout"].label, "best");
});

// REITs and BDCs: dividends compared with funds from operations and net
// investment income (traits.profitMeasureFor).
const steadyPayer = (overrides) => [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({
  fiscal_year: y, period_end: `${y}-12-31`, revenue: 4e9, operating_income: 1.6e9, net_income: 1.0e9, d_and_a: 1.2e9,
  dividends_per_share: 2 + i * 0.05, dividends_paid: 1.1e9, share_repurchases: 0, stock_issued: 0, total_equity: 20e9, shares_basic: 5e8,
  ...(overrides?.(y) || {}),
}));
const reitTtm = { period_end: "2026-12-31", revenue: 4e9, operating_income: 1.6e9, net_income: 1.2e9, d_and_a: 1.2e9, dividends_per_share: 2.45, dividends_paid: 1.1e9 };
// Fiscal-year rows plus the 12 months to the last one (the TTM row).
const inputs = (years, f) => [...years.map((y) => ({ end: `${y}-12-31`, ...f(y) })), { end: `${years[years.length - 1]}-12-31`, ttm: true, ...f(years[years.length - 1]) }];

test("REIT: dividends above net income but below funds from operations stay Best fit, and the reason names the measure", () => {
  const fy = steadyPayer();
  const asOther = companyTraits({ fy, ttm: reitTtm });
  assert.equal(asOther.dividendsExceedProfit3y, true, "$3.3B paid against $3.0B of net income");
  const t = companyTraits({ fy, ttm: reitTtm, industry: "REITs", profitInputs: inputs([2024, 2025, 2026], () => ({ gains: 0.1e9, gainsTag: "GainLossOnSaleOfProperties" })) });
  assert.equal(t.profitMeasure3y, "ffo");
  assert.equal(t.netIncome3y, 3 * (1.0e9 + 1.2e9 - 0.1e9));
  assert.equal(t.dividendsExceedProfit3y, false);
  const f = methodFit(t);
  assert.equal(f.ddm.label, "best");
  assert.match(f.ddm.reason, /with 48% of its funds from operations paid out/, "12 months: $1.1B against $1.2B + $1.2B − $0.1B");
  assert.match(f.ddm.reason, /Its dividends are compared with funds from operations \(our estimate: net income plus real estate depreciation, amortization and write-downs, minus gains on property sales\), the usual profit measure for property companies: over the last three years it paid \$3\.30B against \$6\.30B\.$/);
});

test("REIT: still flagged when dividends exceed funds from operations (Alexander's)", () => {
  // Alexander's (ALX) 2023–2025: $277.1M paid; net income $174.1M + D&A $110.5M − $54.0M gain on a sale.
  const alx = [[2023, 102.413e6, 34.467e6, 92.1e6], [2024, 43.444e6, 37.897e6, 92.3e6], [2025, 28.224e6, 38.145e6, 92.7e6]];
  const fy = alx.map(([y, ni, da, paid]) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 220e6, net_income: ni, d_and_a: da, dividends_paid: paid, dividends_per_share: 18, shares_basic: 5.1e6 }));
  const r = dividendsVsProfit3(fy, { measure: "ffo", inputs: inputs([2023, 2024, 2025], (y) => ({ gains: y === 2023 ? 53.952e6 : 0 })).filter((x) => !x.ttm) });
  assert.equal(r.measure, "ffo");
  assert.ok(Math.abs(r.netIncome - 230.638e6) < 1);
  assert.equal(r.exceeds, true);
});

test("REIT: the company's own FFO for the years its 10-K tags it, the formula for the others (Farmland Partners)", () => {
  const fy = [[2023, 30.913e6, 7.499e6], [2024, 59.911e6, 5.588e6], [2025, 31.545e6, 4.168e6]].map(([y, ni, da]) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 50e6, net_income: ni, d_and_a: da, dividends_paid: 30e6 }));
  const inp = [
    { end: "2023-12-31", gains: 36.133e6 },
    { end: "2024-12-31", gains: 54.148e6, ffo: 13.68e6, ffoTag: "finmodel:FundsFromOperationsReported" },
    { end: "2025-12-31", gains: 35.864e6, ffo: 18.297e6, ffoTag: "finmodel:FundsFromOperationsReported" },
  ];
  const r = dividendsVsProfit3(fy, { measure: "ffo", inputs: inp });
  assert.ok(Math.abs(r.netIncome - (30.913e6 + 7.499e6 - 36.133e6 + 13.68e6 + 18.297e6)) < 1);
  assert.deepEqual(r.parts.map((p) => p.reported ?? null), [null, 13.68e6, 18.297e6]);
  assert.match(profitMeasureText({ profitMeasure3y: "ffo", profitParts3y: r.parts }), /^funds from operations \(the company's own figure for 2024 and 2025; our estimate for 2023: net income plus/);
});

test("REIT that owns little property (a mortgage REIT): compared with net income, and said so", () => {
  const fy = [2023, 2024, 2025].map((y) => ({ fiscal_year: y, period_end: `${y}-12-31`, net_income: 100e6, d_and_a: 1e6, dividends_paid: 120e6 }));
  const r = dividendsVsProfit3(fy, { measure: "ffo", inputs: [] });
  assert.equal(r.measure, "net-income");
  assert.equal(r.netIncome, 300e6);
  assert.equal(r.exceeds, true);
});

test("REIT or BDC without the pipeline's figures yet: no three-year check, rather than one against net income", () => {
  const t = companyTraits({ fy: steadyPayer(), ttm: reitTtm, industry: "REITs" });
  assert.equal(t.dividendsExceedProfit3y, false);
  assert.equal(t.dividendsPaid3y, null);
  assert.equal(methodFit(t).ddm.reason.includes("compared with"), false);
});

test("BDC: dividends compared with net investment income", () => {
  const fy = steadyPayer((y) => ({ net_income: 0.9e9 }));
  const nii = (v) => inputs([2024, 2025, 2026], () => ({ nii: v, niiTag: "NetInvestmentIncome" }));
  const ok = companyTraits({ fy, ttm: reitTtm, isFinancial: true, industry: "Business Development Companies", profitInputs: nii(1.2e9) });
  assert.equal(ok.profitMeasure3y, "nii");
  assert.equal(ok.dividendsExceedProfit3y, false, "$3.3B paid against $3.6B of net investment income, though net income was $2.7B");
  const f = methodFit(ok);
  assert.equal(f.ddm.label, "best");
  assert.match(f.ddm.reason, /^Business development companies must pay out most of their income/);
  assert.match(f.ddm.reason, /net investment income \(interest and dividends earned, less expenses\), the income business development companies pay their dividends from: over the last three years it paid \$3\.30B against \$3\.60B\.$/);
  // Three years below dividends, the last 12 months above them: the three-year rule decides.
  const low = companyTraits({ fy, ttm: reitTtm, isFinancial: true, industry: "Business Development Companies", profitInputs: [...nii(1.0e9).filter((x) => !x.ttm), { end: "2026-12-31", ttm: true, nii: 1.3e9 }] });
  assert.equal(low.dividendsExceedProfit3y, true);
  assert.match(methodFit(low).ddm.reason, /more than its \$3\.00B of net investment income, so today's dividend may not last\.$/);
  // A year without net investment income: not measured.
  assert.equal(companyTraits({ fy, ttm: reitTtm, isFinancial: true, industry: "Business Development Companies", profitInputs: nii(1.0e9).slice(1) }).dividendsPaid3y, null);
  // The last 12 months below dividends: Doesn't fit, with both figures.
  assert.match(methodFit(companyTraits({ fy, ttm: reitTtm, isFinancial: true, industry: "Business Development Companies", profitInputs: nii(1.0e9) })).ddm.reason, /Over the last 12 months it paid \$1\.10B in dividends, more than its \$1\.00B of net investment income/);
});

test("FFO adds back impairment write-downs of real estate (Nareit)", () => {
  const fy = [2023, 2024, 2025].map((y) => ({ fiscal_year: y, period_end: `${y}-12-31`, net_income: 40e6, d_and_a: 50e6, dividends_paid: 100e6 }));
  const without = dividendsVsProfit3(fy, { measure: "ffo", inputs: [] });
  assert.equal(without.netIncome, 270e6);
  assert.equal(without.exceeds, true);
  const withImp = dividendsVsProfit3(fy, { measure: "ffo", inputs: [{ end: "2024-12-31", impairments: 45e6, impairmentsTag: "ImpairmentOfRealEstate" }] });
  assert.equal(withImp.netIncome, 315e6);
  assert.equal(withImp.exceeds, false);
  assert.deepEqual(withImp.parts[1], { fiscal_year: 2024, value: 135e6, netIncome: 40e6, depreciation: 50e6, impairments: 45e6, gains: 0 });
});

test("12 months: REITs' and BDCs' payout ratio divides by the same measure, and the reason says so", () => {
  const ttm = { period_end: "2026-09-30", net_income: 50e6, d_and_a: 80e6 };
  const inp = [{ end: "2026-09-30", ttm: true, gains: 10e6, impairments: 5e6 }];
  assert.deepEqual(ttmProfit(ttm, { measure: "ffo", inputs: inp, dividends: 90e6 }).value, 125e6);
  assert.equal(ttmProfit(ttm, { measure: "ffo", inputs: null }).value, null, "not loaded yet: not measured");
  assert.equal(ttmProfit(ttm, { measure: "ffo", inputs: [], dividends: 90e6 }).value, 130e6, "loaded, nothing reported: no gains or impairments");
  assert.equal(ttmProfit({ ...ttm, d_and_a: 1e6 }, { measure: "ffo", inputs: [], dividends: 90e6 }).measure, "net-income", "little property");
  assert.equal(ttmProfit(ttm, { measure: "nii", inputs: [{ end: "2026-09-30", ttm: true, nii: 70e6 }] }).value, 70e6);
  // A REIT paying more than net income but less than FFO isn't "paying out more than it earns".
  const fy = steadyPayer((y) => ({ net_income: 0.8e9 }));
  const t = companyTraits({ fy, ttm: { ...reitTtm, net_income: 0.8e9 }, industry: "REITs", profitInputs: inputs([2024, 2025, 2026], () => ({})) });
  assert.equal(t.payoutMeasure, "ffo");
  assert.equal(t.dividendsExceedProfit, false);
  assert.ok(Math.abs(t.payoutRatio - 1.1 / 2.0) < 1e-12);
  const asOther = companyTraits({ fy, ttm: { ...reitTtm, net_income: 0.8e9 } });
  assert.equal(methodFit(asOther).ddm.label, "no");
  // One that pays more than FFO: the reason gives both figures.
  const short = companyTraits({ fy, ttm: { ...reitTtm, net_income: -0.5e9 }, industry: "REITs", profitInputs: inputs([2024, 2025, 2026], () => ({})) });
  assert.equal(methodFit(short).ddm.label, "no");
  assert.match(methodFit(short).ddm.reason, /^Its dividends are compared with funds from operations \(our estimate: net income plus real estate depreciation, amortization and write-downs, minus gains on property sales\), the usual profit measure for property companies\. Over the last 12 months it paid \$1\.10B in dividends, more than its \$700\.0M of funds from operations/);
});

test("BDC supplemental dividends: only the regular dividend is compared with net investment income (Main Street Capital)", () => {
  // MAIN, 12 months to 2026-09-30 (10-K 2025 + 10-Q): $397.2M paid, of
  // which $110.9M supplemental; net investment income $361.3M.
  const fy = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025].map((y, i) => ({
    fiscal_year: y, period_end: `${y}-12-31`, revenue: 500e6 + i * 30e6, operating_income: 300e6, net_income: 300e6 + i * 20e6,
    dividends_per_share: 2.5 + i * 0.2, dividends_paid: 200e6 + i * 20e6, total_equity: 2e9, shares_basic: 80e6,
  }));
  fy.push({ fiscal_year: 2025, period_end: "2025-12-31", revenue: 700e6, operating_income: 400e6, net_income: 400e6, dividends_per_share: 4.23, dividends_paid: 378.01e6, total_equity: 2.6e9, shares_basic: 89e6 });
  fy.splice(fy.length - 2, 1);
  const ttm = { period_end: "2026-09-30", revenue: 720e6, operating_income: 410e6, net_income: 420e6, dividends_per_share: 4.32, dividends_paid: 397.2e6, shares_basic: 90e6 };
  const base = [{ end: "2023-12-31", nii: 330e6 }, { end: "2024-12-31", nii: 360e6 }, { end: "2025-12-31", nii: 370e6 }];
  const whole = [...base, { end: "2026-09-30", ttm: true, nii: 361.3e6 }];
  const args = { fy, ttm, isFinancial: true, industry: "Business Development Companies" };
  const before = companyTraits({ ...args, profitInputs: whole });
  assert.equal(before.dividendsExceedProfit, true, "$397.2M against $361.3M");
  assert.equal(methodFit(before).ddm.label, "no");
  // Shares from the filings: 2025 $107.4M of $378.0M; the 12 months $110.9M of $397.2M.
  const split = whole.map((r) => (r.ttm ? { ...r, supplementalShare: 110.93e6 / 397.2e6 } : r.end === "2025-12-31" ? { ...r, supplementalShare: 107.353e6 / 378.01e6 } : r));
  const t = companyTraits({ ...args, profitInputs: split });
  assert.ok(Math.abs(t.dividendsTtm - 286.27e6) < 1e3);
  assert.ok(Math.abs(t.supplementalDividendsTtm - 110.93e6) < 1e3);
  assert.equal(t.dividendsExceedProfit, false);
  assert.ok(Math.abs(t.payoutRatio - 286.27 / 361.3) < 1e-4);
  assert.ok(Math.abs(t.regularDividendPerShareTtm - 4.32 * (1 - 110.93 / 397.2)) < 1e-9, "the DDM starts from the regular dividend");
  assert.ok(Math.abs(t.supplementalDividends3y - 107.353e6) < 1, "only 2025 is split; the other years are judged whole");
  const f = methodFit(t);
  assert.equal(f.ddm.label, "best");
  assert.match(f.ddm.reason, /Over the last 12 months it also paid \$110\.9M in supplemental or special dividends on top of its regular \$286\.3M\. They come from gains on its investments or income above the regular rate and change from year to year, so they're treated like special dividends: only the regular dividend is compared with net investment income and used as the starting dividend\.$/);
  assert.match(f.ddm.reason, /in regular dividends against/);
  // Everyone else's supplemental shares are ignored: the measure is net income.
  assert.equal(companyTraits({ ...args, industry: null, isFinancial: false, profitInputs: split }).supplementalDividendsTtm, null);
});

test("REIT: funds from operations far above operating cash flow, payout checks on cash flow (Americold)", () => {
  // COLD, 12 months to 2026-09-30: FFO $1.08B (a $683M gain it tags only
  // with its own tags) against $354.5M of operating cash flow.
  const fy = steadyPayer((y) => ({ operating_cash_flow: 2.0e9 }));
  const ttm = { ...reitTtm, net_income: 1.2e9 + 2.0e9, operating_cash_flow: 1.6e9 };
  const inp = inputs([2024, 2025, 2026], () => ({ gains: 0 }));
  const t = companyTraits({ fy, ttm, industry: "REITs", profitInputs: inp });
  assert.deepEqual(t.ffoAboveCashFlow, { ffoTtm: 4.4e9, cashFlowTtm: 1.6e9, ffo3y: 6.6e9, cashFlow3y: 6e9, over: "ttm" });
  assert.equal(t.payoutMeasure, "ocf");
  assert.equal(t.profitMeasure3y, "ocf", "either check switches both");
  assert.equal(t.netIncome3y, 6e9);
  assert.ok(Math.abs(t.payoutRatio - 1.1 / 1.6) < 1e-9);
  const f = methodFit(t);
  assert.match(f.ddm.reason, /with 69% of its operating cash flow paid out/);
  assert.match(f.ddm.reason, /compared with operating cash flow \(the cash its business brought in\), used instead of funds from operations because its funds from operations is more than 1\.5 times that cash/);
  // Dividends above cash flow: Doesn't fit, with both figures.
  const short = companyTraits({ fy, ttm: { ...ttm, operating_cash_flow: 0.9e9 }, industry: "REITs", profitInputs: inp });
  assert.equal(short.dividendsExceedProfit, true);
  assert.match(methodFit(short).ddm.reason, /Over the last 12 months it paid \$1\.10B in dividends, more than its \$900\.0M of operating cash flow/);
  // Within 1.5×: funds from operations as before; not a REIT: never.
  assert.equal(companyTraits({ fy, ttm: { ...reitTtm, operating_cash_flow: 1.7e9 }, industry: "REITs", profitInputs: inp }).ffoAboveCashFlow, null);
  assert.equal(companyTraits({ fy, ttm, profitInputs: inp }).ffoAboveCashFlow, null);
});

test("mortgage REITs and originators: net income, no cash flow check (Rithm, NexPoint Real Estate Finance)", () => {
  const fy = steadyPayer((y) => ({ operating_cash_flow: -5e9, total_assets: 50e9 }));
  const ttm = { ...reitTtm, operating_cash_flow: -1.4e9 };
  const base = inputs([2024, 2025, 2026], () => ({ gains: 0 }));
  const asReit = companyTraits({ fy, ttm, industry: "REITs", profitInputs: base });
  assert.equal(asReit.payoutMeasure, "ocf", "without the exemption: the cash flow check");
  // Rithm 2025: $63B of loans held for sale on $53B of assets.
  const orig = base.map((r) => (r.end === "2025-12-31" && !r.ttm ? { ...r, loansForSale: 63e9, totalAssets: 53e9 } : r));
  const t = companyTraits({ fy, ttm, industry: "REITs", profitInputs: orig });
  assert.equal(t.mortgageLender, "originator");
  assert.equal(t.ffoAboveCashFlow, null);
  assert.equal(t.payoutMeasure, "net-income");
  assert.equal(t.profitMeasure3y, "net-income");
  assert.equal(t.netIncome3y, 3e9);
  // Under 5% of assets (a property REIT with a small lending arm): not an originator.
  const small = base.map((r) => (r.end === "2025-12-31" && !r.ttm ? { ...r, loansForSale: 1e9, totalAssets: 53e9 } : r));
  assert.equal(companyTraits({ fy, ttm, industry: "REITs", profitInputs: small }).mortgageLender, null);
  // A lender on the list.
  assert.equal(companyTraits({ fy, ttm, industry: "REITs", profitInputs: base, mortgageReit: true }).mortgageLender, "listed");
  // Not a REIT: never.
  assert.equal(companyTraits({ fy, ttm, profitInputs: orig, mortgageReit: true }).mortgageLender, null);
});

test("REIT: a reported FFO for shares and units is cut to the common shares when only they were paid (Prologis), and left alone when units were paid too", () => {
  const year = (y, paid) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 8e9, net_income: 3e9, d_and_a: 2.5e9, dividends_per_share: 4, dividends_paid: paid, shares_basic: 900e6, operating_cash_flow: 5e9 });
  const inp = [2023, 2024, 2025].map((y) => ({ end: `${y}-12-31`, ffo: 5.5e9, ffoTag: "FFO", ffoUnits: 1.1 }));
  const common = dividendsVsProfit3([2023, 2024, 2025].map((y) => year(y, 3.6e9)), { measure: "ffo", inputs: inp });
  assert.ok(Math.abs(common.netIncome - 15e9) < 1);
  assert.match(profitMeasureText({ profitMeasure3y: "ffo", profitParts3y: common.parts }), /as the company reports it \(counting only the shares that received these dividends\)/);
  const both = dividendsVsProfit3([2023, 2024, 2025].map((y) => year(y, 3.96e9)), { measure: "ffo", inputs: inp });
  assert.equal(both.netIncome, 16.5e9);
  assert.match(profitMeasureText({ profitMeasure3y: "ffo", profitParts3y: both.parts }), /^funds from operations as the company reports it, the usual/);
});

test("REIT: whether dividends include partnership units is one answer per company, and the 12 months follow the years (Macerich)", () => {
  const year = (y, paid) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 8e9, net_income: 3e9, d_and_a: 2.5e9, dividends_per_share: 4, dividends_paid: paid, shares_basic: 900e6, operating_cash_flow: 5e9 });
  const inp = [2023, 2024, 2025].map((y) => ({ end: `${y}-12-31`, ffo: 5.5e9, ffoTag: "FFO", ffoUnits: 1.1 })).concat({ end: "2026-09-30", ttm: true, ffo: 5.5e9, ffoTag: "FFO", ffoUnits: 1.1 });
  const ttm = { period_end: "2026-09-30", net_income: 3e9, d_and_a: 2.5e9, dividends_paid: 3.96e9 };
  const units = companyTraits({ fy: [year(2023, 3.96e9), year(2024, 3.6e9), year(2025, 3.96e9)], ttm, industry: "REITs", profitInputs: inp });
  assert.equal(units.profitTtm, 5.5e9);
  assert.ok(units.profitParts3y.every((p) => p.value === 5.5e9));
  const common = companyTraits({ fy: [2023, 2024, 2025].map((y) => year(y, 3.6e9)), ttm: { ...ttm, dividends_paid: 3.6e9 }, industry: "REITs", profitInputs: inp });
  assert.ok(Math.abs(common.profitTtm - 5e9) < 1);
});

test("a low payout blames buybacks only when they are most of what shareholders received (Orion)", () => {
  const fy = [2023, 2024, 2025].map((y) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 5e9, net_income: 1e9, dividends_paid: 0.1e9, share_repurchases: 0 }));
  const t = companyTraits({ fy, ttm: { ...fy.at(-1) } });
  assert.doesNotMatch(methodFit({ ...t, dividendShareOfReturns3y: 1 }).ddm.reason, /buybacks/);
  assert.match(methodFit({ ...t, dividendShareOfReturns3y: 0.2 }).ddm.reason, /buybacks/);
});

test("REIT: the operating cash flow test is for our estimate only, and the payout line says which it is", () => {
  const fy = [2023, 2024, 2025].map((y) => ({ fiscal_year: y, period_end: `${y}-12-31`, revenue: 5e9, net_income: 2.9e9, d_and_a: 0.5e9, dividends_paid: 1.5e9, operating_cash_flow: 2e9 }));
  const ttm = { ...fy.at(-1) };
  const est = companyTraits({ fy, ttm, industry: "REITs", profitInputs: [] });
  assert.equal(est.payoutMeasure, "ocf");
  const inp = [2023, 2024, 2025].map((y) => ({ end: `${y}-12-31`, ffo: 3.4e9, ffoTag: "FFO" })).concat({ end: "2025-12-31", ttm: true, ffo: 3.4e9, ffoTag: "FFO" });
  const own = companyTraits({ fy, ttm, industry: "REITs", profitInputs: inp });
  assert.equal(own.ffoAboveCashFlow, null);
  assert.equal(own.payoutMeasure, "ffo");
  assert.equal(payoutDivisor(own), "funds from operations");
  assert.equal(payoutDivisor({ payoutMeasure: "ffo", profitPartsTtm: { value: 1 } }), "funds from operations, our estimate");
});
