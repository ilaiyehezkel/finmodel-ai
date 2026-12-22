import { test } from "node:test";
import assert from "node:assert/strict";
import { securitiesLines, countedSecurities, applySecurities, debtFromFacts, sharesFromFacts, needsShares } from "./statedSecurities.js";

const row = (label, tag, v) => ({ label, tag: tag.includes("_") ? tag : `us-gaap_${tag}`, values: [v] });
const lines = (rows, below = []) => securitiesLines(rows, 0, below);
const total = (l) => l.reduce((t, x) => t + x.value, 0);
const AC = row("Total current assets", "AssetsCurrent", 1);

test("NVIDIA: marketable debt securities count, shares and investments that don't trade don't", () => {
  const l = lines([row("Cash and cash equivalents", "CashAndCashEquivalentsAtCarryingValue", 29089), row("Marketable debt securities", "DebtSecuritiesCurrent", 24423), row("Marketable equity securities", "EquitySecuritiesFvNi", 44219), AC, row("Non-marketable securities", "nvda_NonMarketableSecurities", 65528)]);
  assert.deepEqual([total(l.current), total(l.noncurrent), l.mixed.length], [24423, 0, 0]);
  assert.equal(countedSecurities({ lines: l }).short, 24423);
});

test("Akamai: figures already read from tags don't change", () => {
  const l = lines([row("Marketable securities", "MarketableSecuritiesCurrent", 2370), AC, row("Marketable securities", "MarketableSecuritiesNoncurrent", 719.3)]);
  const r = countedSecurities({ short: 2370, long: 719.3, lines: l, notes: { afs: 3056, shares: [] } });
  assert.deepEqual([r.short, r.long, r.how], [2370, 719.3, []]);
});

test("Alphabet and Meta: shares inside the marketable line come out when the notes prove the split", () => {
  assert.equal(countedSecurities({ short: 208764, notes: { afs: 118380, shares: [90384] } }).short, 118380);
  assert.equal(countedSecurities({ short: 71227, notes: { afs: 68102, shares: [3125] } }).short, 68102);
  assert.equal(countedSecurities({ short: 11216, notes: { afs: 530, shares: [40] } }).short, 11216); // Boeing: time deposits
});

test("long-term investments count only as far as the notes show debt securities", () => {
  const l = lines([row("Short-term investments", "ShortTermInvestments", 461), AC, row("Long-term investments", "LongTermInvestments", 6080)]);
  assert.equal(countedSecurities({ short: 461, lines: l, notes: { afs: 6961 } }).long, 6080);
  assert.equal(countedSecurities({ short: 461, lines: l, notes: {} }).long, null);
  // Debt securities within cash equivalents, and stakes that could sit in the line.
  assert.equal(countedSecurities({ short: 461, lines: l, notes: { afs: 6961, withinYear: 5000, stakes: 100 } }).long, 1961);
});

test("stakes, restricted investments and other assets are left out", () => {
  const l = lines([AC, row("Equity and other investments", "LongTermInvestments", 37808), row("Equity method investments", "EquityMethodInvestments", 5), row("Restricted investments", "RestrictedInvestments", 8768), row("Strategic investments", "OtherLongTermInvestments", 9), row("Other assets (including $51 and $0 of available-for-sale debt securities)", "OtherAssetsNoncurrent", 412), row("Nuclear decommissioning trust funds", "DecommissioningFundInvestments", 7)]);
  assert.deepEqual([l.current.length, l.noncurrent.length, l.mixed.length, l.restricted], [0, 0, 0, 8768]);
});

test("bonds held against policies, deposits or repurchase agreements add nothing", () => {
  const rows = [row("Investment securities (Note 3)", "LongTermInvestments", 35949)];
  const ge = lines(rows, [row("Insurance liabilities and annuity benefits (Note 12)", "ge_X", 34123)]);
  assert.equal(countedSecurities({ lines: ge, notes: { afs: 35292 } }).long, null);
  const bank = lines([row("Investment securities available-for-sale", "AvailableForSaleSecuritiesDebtSecurities", 802)], [row("Deposits", "Deposits", 1000)]);
  assert.equal(countedSecurities({ short: 233, lines: bank }).short, 233);
});

test("a tag holding both lines isn't added to the long-term line again", () => {
  const l = lines([row("Marketable securities, current", "MarketableSecuritiesCurrent", 173), AC, row("Marketable securities, non-current", "MarketableSecuritiesNoncurrent", 69.3)]);
  const r = countedSecurities({ short: 242.3, lines: l });
  assert.ok(Math.abs(r.short + r.long - 242.3) < 0.01 && r.short === 173);
  const one = lines([row("Short-term investments", "ShortTermInvestments", 1588)]);
  const i = countedSecurities({ short: 1588, long: 561, lines: one });
  assert.deepEqual([i.short, i.long], [1588, 0]);
  // Two separate amounts, one inside other assets.
  assert.equal(countedSecurities({ short: 41, long: 711, lines: lines([row("Short-term investments", "ShortTermInvestments", 41)]) }).long, 711);
  assert.equal(countedSecurities({ short: 124, long: 32, lines: lines([row("Investments, short-term", "ShortTermInvestments", 124)]), notes: { afs: 156 } }).long, 32);
});

test("filing facts: debt securities by type, and marketable shares", () => {
  const f = (tag, val, ...dims) => ({ tag, val, end: "2026-10-25", dims });
  const T = (m) => ["us-gaap:FinancialInstrumentAxis", `us-gaap:${m}Member`];
  const A = "AvailableForSaleSecuritiesDebtSecurities";
  const facts = [f(A, 2687, T("USTreasuryAndGovernment")), f(A, 481, T("States")), f(A, 1134, T("Corporate")), f(A, 614, T("AssetBackedSecurities")), f(A, 4942, T("FixedIncomeSecurities")), f(A, 999, T("MoneyMarketFunds"))];
  assert.equal(debtFromFacts(facts, "2026-10-25"), 4942);
  assert.equal(debtFromFacts(facts, "2025-10-25"), null);
  const rec = ["us-gaap:FairValueByMeasurementFrequencyAxis", "us-gaap:FairValueMeasurementsRecurringMember"];
  assert.deepEqual(sharesFromFacts([f("EquitySecuritiesFvNi", 90384, rec), f("EquitySecuritiesFvNi", 75200, rec, T("SpaceX"))], "2026-10-25"), [90384]);
  assert.equal(needsShares(208764, null, { afs: 118380, htm: null, shares: [] }), true);
});

test("the figures land on the balance sheet and its period; asset managers are left alone", () => {
  const make = () => { const v = {}; return { balanceSheet: { date: "2026-10-25" }, periods: [{ end: "2026-10-25", values: v }] }; };
  const stated = { filing: { accession: "a", form: "10-Q", filed: "2026-11-19" }, securities: lines([row("Marketable debt securities", "DebtSecuritiesCurrent", 24423)]) };
  const x = make();
  applySecurities(x, stated, { facts: {} });
  assert.equal(x.balanceSheet.short_term_investments.value, 24423);
  assert.equal(x.periods[0].values.short_term_investments.accn, "a");
  assert.equal(applySecurities(make(), stated, { facts: {} }, { industry: "Capital Markets" }), null);
});
