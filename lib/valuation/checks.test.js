import test from "node:test";
import assert from "node:assert/strict";
import { inputChecks, shareChecks, secondSourceChecks, dataChecks, resultChecks, flagsFor, hidingFlag, relDiff } from "./checks.js";
import { cashOwed, cashForValuation, dividendsAfterBalanceSheet } from "./basics.js";
import { computeDCF, DEFAULT_ASSUMPTIONS } from "../dcf.js";

const B = 1e9;
// A healthy single-class company; each test breaks one thing.
const company = (m = {}, extra = {}) => ({
  ticker: "TEST", cik: 1, is_financial: false, price: 100, priceDate: "2026-12-18",
  share_classes: null, fy: [{ period_end: "2025-12-31", total_debt: 10 * B }],
  m: {
    period_end: "2026-09-30", balance_sheet_date: "2026-09-30", revenue_ttm: 50 * B, cash: 5 * B, total_debt: 10 * B,
    shares_outstanding: 1e9, shares_as_of: "2026-10-20", market_cap: 100 * B, fcf_ttm: 4 * B, equity: 20 * B,
    capex_ttm: 2 * B, ...m,
  },
  ttm: { capex: 2 * B, d_and_a: 1.5 * B },
  ...extra,
});
const codes = (flags) => flags.map((f) => `${f.code}:${f.severity}`);

test("relDiff: relative to the larger figure, null when either is missing", () => {
  assert.equal(relDiff(100, 101).toFixed(4), (1 / 101).toFixed(4));
  assert.equal(relDiff(null, 5), null);
});

test("inputs: impossible values hide the methods that use them; missing ones add a note", () => {
  assert.deepEqual(codes(inputChecks(company())), []);
  assert.ok(codes(inputChecks(company({ cash: -1 * B }))).includes("cash_negative:hide"));
  assert.ok(codes(inputChecks(company({ total_debt: -1 * B }))).includes("debt_negative:hide"));
  assert.ok(codes(inputChecks(company({}, { ttm: { capex: null, d_and_a: 1 } }))).includes("capex_missing:hide"));
});

test("debt that couldn't be read always hides the methods that subtract it; no debt (0) shows them without a flag", () => {
  for (const fy of [[{ period_end: "2025-12-31", total_debt: 10 * B }], [{ period_end: "2025-12-31", total_debt: 0 }], []]) {
    const f = inputChecks(company({ total_debt: null }, { fy })).find((x) => x.code === "debt_missing");
    assert.equal(f.severity, "hide");
    assert.deepEqual(f.methods, ["dcf", "reverse-dcf", "ev-ebitda", "ev-sales"]);
    assert.match(f.message, /couldn't be read/);
  }
  // Debt last year, none now (GNTX, LSTA): nothing is hidden or flagged.
  assert.deepEqual(codes(inputChecks(company({ total_debt: 0 }))), []);
  // Cash that couldn't be read still hides them.
  assert.ok(codes(inputChecks(company({ cash: null, total_debt: 0 }))).includes("cash_missing:hide"));
});

test("figures behind the company's latest report are flagged", () => {
  const stale = inputChecks(company({ period_end: "2026-03-31" }, { lastPeriodEnd: "2026-09-30" }));
  assert.ok(codes(stale).includes("figures_out_of_date:note"));
  assert.deepEqual(codes(inputChecks(company({}, { lastPeriodEnd: "2026-09-30" }))).filter((c) => c.startsWith("figures")), []);
});

test("shares: only a change over 10% since the 10-K cover that nothing explains is flagged", () => {
  const ten = (shares) => company({}, { shares10k: { shares, asOf: "2026-02-01", accn: "x" } });
  assert.deepEqual(codes(shareChecks(ten(1.01e9))), []);
  assert.deepEqual(codes(shareChecks(ten(1.08e9))), []);
  const fewer = shareChecks(ten(1.25e9))[0];
  assert.equal(fewer.code, "shares_vs_10k");
  assert.match(fewer.message, /didn't find buybacks/);
  // Explained by what the company reports: buybacks, new shares, its balance sheet, a merger.
  const why = (shares, traits) => codes(shareChecks({ ...ten(shares), priceDate: "2026-12-18", traits }));
  assert.deepEqual(why(1.25e9, { shareChange: { bought: 2.4e8 } }), []);
  assert.deepEqual(why(1.25e9, { shareChange: { bought: 1e7 } }), ["shares_vs_10k:note"]);
  assert.deepEqual(why(0.85e9, { shareChange: { issued: 1.4e8 } }), []);
  assert.deepEqual(why(0.85e9, { shareChange: { bought: 5e8 } }), ["shares_vs_10k:note"]);
  assert.deepEqual(why(1e12, { shareChange: { balanceSheet: { then: 1.001e9, now: 1e9 } } }), []);
  assert.deepEqual(why(0.85e9, { deal: { name: "Big Co", date: "2026-05-01", added: 0.4 } }), []);
  // HON's 1-for-2 reverse split (2e9 → 1e9), a 4-for-1 split and a 1-for-12: explained, no flag.
  assert.deepEqual(codes(shareChecks(ten(2e9))), []);
  assert.deepEqual(codes(shareChecks(ten(0.25e9))), []);
  assert.deepEqual(codes(shareChecks(ten(12.1e9))), []);
  // A large change that isn't a whole ratio, or a split plus new shares, is still reported as filed.
  const big = shareChecks(ten(1.6e9))[0];
  assert.equal(big.code, "shares_vs_10k");
  assert.match(big.message, /split/);
  assert.match(big.message, /1,600 million/);
  assert.deepEqual(codes(shareChecks(ten(2.2e9))), ["shares_vs_10k:note"]);
  // The share count used (market cap ÷ price) against the cover page.
  assert.ok(codes(shareChecks(company({ market_cap: 110 * B }))).includes("shares_vs_cover:note"));
});

test("second source: over 1% is a note, over 25% hides; a blank figure there isn't compared", () => {
  const second = (data) => ({ ttm: { state: "ok", data: { end: "2026-09-30", ...data } } });
  assert.deepEqual(secondSourceChecks(company(), second({ free_cash_flow: 4 * B, cash: 5 * B, total_debt: 10 * B, shares_outstanding: 1e9 })), []);
  assert.deepEqual(codes(secondSourceChecks(company(), second({ total_debt: 10.5 * B }))), ["second_source_debt:note"]);
  assert.deepEqual(codes(secondSourceChecks(company(), second({ free_cash_flow: 2 * B }))), ["second_source_fcf:hide"]);
  assert.deepEqual(secondSourceChecks(company(), second({ total_debt: null })), []);
  // A different balance sheet date: nothing to compare.
  assert.deepEqual(secondSourceChecks(company(), { ttm: { state: "ok", data: { end: "2026-06-30", total_debt: 1 } } }), []);
  // Our debt unread: hidden whatever the second source shows, even zero, and
  // never compared as if it were $0.
  for (const theirs of [8 * B, 0]) {
    const both = dataChecks(company({ total_debt: null }), second({ total_debt: theirs }));
    assert.deepEqual(codes(both).filter((c) => c.includes("debt")), ["debt_missing:hide"]);
  }
  // Theirs blank too: our own missing-debt flag stays.
  assert.ok(codes(dataChecks(company({ total_debt: null }), second({ total_debt: null }))).includes("debt_missing:hide"));
});

test("results: base outside 25%–400% of the price, DCF year 1 far from actual free cash flow", () => {
  const c = company();
  assert.deepEqual(resultChecks(c, { method: "pe", base: 120 }), []);
  assert.deepEqual(codes(resultChecks(c, { method: "pe", base: 20 })), ["far_from_price:note"]);
  assert.deepEqual(codes(resultChecks(c, { method: "pe", base: 500 })), ["far_from_price:note"]);
  assert.deepEqual(codes(resultChecks(c, { method: "dcf", base: 100, extra: { year1Fcf: 1.5 * B } })), ["dcf_cash_flow_gap:note"]);
  assert.deepEqual(resultChecks(c, { method: "dcf", unavailable: true }), []);
});

test("flags apply to the methods they name; a hide flag hides only those", () => {
  const c = company({}, { checks: [{ code: "a", severity: "hide", methods: ["dcf"] }, { code: "b", severity: "note", methods: null }] });
  assert.equal(hidingFlag(c, "dcf").code, "a");
  assert.equal(hidingFlag(c, "pe"), null);
  assert.deepEqual(flagsFor(c, "pe").map((f) => f.code), ["b"]);
});

test("cash owed: dividends payable, and dividends gone ex after the balance sheet, reduce cash", () => {
  // Costco: $13.3B special dividend owed on the 2026-11-22 balance sheet.
  const cost = company({ cash: 22.3 * B, dividends_payable: 13.3 * B, balance_sheet_date: "2026-11-22" });
  assert.equal(cashOwed(cost).total, 13.3 * B);
  assert.ok(Math.abs(cashForValuation(cost) - 9 * B) < 1);

  const list = [
    { ex_date: "2026-11-24", declaration_date: "2026-11-10", amount: 30, type: "special", currency: "USD" }, // declared before: in payable
    { ex_date: "2026-12-01", declaration_date: "2026-11-25", amount: 1.3, type: null, currency: "USD" },     // declared after
    { ex_date: "2026-12-30", declaration_date: "2026-12-01", amount: 1.3, currency: "USD" },                 // after the price date
  ];
  const after = dividendsAfterBalanceSheet(cost, list);
  assert.deepEqual(after.map((d) => d.exDate), ["2026-12-01"]);
  assert.equal(after[0].amount, 1.3 * 1e9); // per share × price-equivalent shares (market cap ÷ price)

  // No payable reported: every dividend gone ex since the balance sheet counts.
  const noPayable = company({ cash: 22.3 * B, balance_sheet_date: "2026-11-22" });
  assert.deepEqual(dividendsAfterBalanceSheet(noPayable, list).map((d) => d.exDate), ["2026-11-24", "2026-12-01"]);
});

test("DCF working capital on the growth basis: charged on each year's extra sales only", () => {
  const base = { ...DEFAULT_ASSUMPTIONS, baseRevenue: 1000, revenueGrowth: [0.1, 0.1, 0.1, 0.1, 0.1], nwcPct: 0.1 };
  const onRevenue = computeDCF(base);
  const onGrowth = computeDCF({ ...base, nwcBasis: "growth" });
  assert.ok(Math.abs(onRevenue.years[0].nwcChange - 110) < 1e-9);
  assert.ok(Math.abs(onGrowth.years[0].nwcChange - 10) < 1e-9);
  const flat = computeDCF({ ...base, nwcBasis: "growth", revenueGrowth: [0, 0, 0, 0, 0] });
  assert.equal(flat.years[4].nwcChange, 0, "a company that stops growing ties up no more");
});

test("second source: debt with finance leases is compared as borrowings when the source leaves leases out (Microsoft)", () => {
  const second = (fd) => ({ ttm: { state: "ok", data: { end: "2026-09-30", ...fd } } });
  const msft = company({ total_debt: 106.45 * B }, { traits: { financeLeases: { date: "2026-09-30", value: 70.97 * B } } });
  assert.deepEqual(codes(secondSourceChecks(msft, second({ total_debt: 35.48 * B }))).filter((c) => c.includes("debt")), []);
  // A source that includes the leases matches too; one far from both is still flagged.
  assert.deepEqual(codes(secondSourceChecks(msft, second({ total_debt: 106.45 * B }))).filter((c) => c.includes("debt")), []);
  assert.deepEqual(codes(secondSourceChecks(msft, second({ total_debt: 60 * B }))).filter((c) => c.includes("debt")), ["second_source_debt:hide"]);
});

test("second source: stale figures are compared on the same basis instead of hidden", () => {
  const second = (data) => ({ ttm: { state: "ok", data: { end: "2026-09-30", ...data } } });
  // Still on the count from before a 1-for-2 reverse split: put on the new basis, no flag.
  assert.deepEqual(secondSourceChecks(company(), second({ shares_outstanding: 2e9 })), []);
  // Twelve months of sales 40% apart (one source still includes a business spun off): free cash flow isn't compared.
  assert.deepEqual(secondSourceChecks(company(), second({ revenue: 83 * B, free_cash_flow: 6.5 * B })), []);
  // Same business: the gap is still flagged.
  assert.deepEqual(codes(secondSourceChecks(company(), second({ revenue: 50 * B, free_cash_flow: 6.5 * B }))), ["second_source_fcf:hide"]);
  // MSFT: debt that includes finance leases against a source without them.
  const msft = company({ total_debt: 106.454 * B }, { traits: { financeLeases: { date: "2026-09-30", value: 70.973 * B } } });
  assert.deepEqual(secondSourceChecks(msft, second({ total_debt: 35.481 * B })), []);
});

test("far from the price isn't flagged for a method labelled Doesn't fit", () => {
  const r = { method: "ddm", base: 10, low: 8, high: 12 };
  assert.deepEqual(codes(resultChecks(company(), r)), ["far_from_price:note"]);
  assert.deepEqual(codes(resultChecks(company({}, { fit: { ddm: { label: "no" } } }), r)), []);
});

test("an oil producer whose spending leaves out its drilling gets no DCF; other industries aren't touched", () => {
  const of = (industry, capex) => codes(inputChecks({ ...company({}, { ttm: { capex, d_and_a: 4.97e9 } }), industry }));
  assert.ok(of("Oil & Gas Exploration & Production", 0.53e9).includes("capex_without_drilling:hide"));
  assert.ok(!of("Oil & Gas Exploration & Production", 4e9).includes("capex_without_drilling:hide"));
  assert.ok(!of("Software & IT Services", 0.53e9).includes("capex_without_drilling:hide"));
});
