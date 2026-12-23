// What explains a change in the share count since the latest 10-K's cover
// page: shares the company reports issuing (for cash, employees, conversions
// or a purchase) and buying back, and the count on its balance sheets, from
// its later filings' XBRL. Stored as
// traits.shareChange and read by lib/valuation/checks.js shareChecks, which
// flags a change of more than 10% only when nothing here explains it.
//
// Splits are handled before this (splits.js, recentSplits.js).
const DAY = 864e5;
const t = (iso) => Date.parse(iso);
const ISSUED = /^(StockIssuedDuringPeriodShares(?!.*(Split|Dividend|TreasuryStockReissued$))|BusinessAcquisitionEquityInterestsIssuedOrIssuableNumberOfSharesIssued|BusinessCombinationConsiderationTransferredEquityInterests.*Shares|ConversionOfStockSharesIssued|DebtConversionConvertedInstrumentSharesIssued|SaleOfStockNumberOfSharesIssuedInTransaction)/;
const BOUGHT = /^(StockRepurchased(AndRetired)?DuringPeriodShares|TreasuryStockSharesAcquired|StockRepurchaseProgramNumberOfSharesRepurchased)$/;
const PAID_IN = /^(ProceedsFromIssuanceOfCommonStock|ProceedsFromIssuanceInitialPublicOffering|ProceedsFromIssuanceOrSaleOfEquity|StockIssuedDuringPeriodValue(NewIssues|Acquisitions|ConversionOfConvertibleSecurities)|StockIssued1|BusinessCombinationConsiderationTransferredEquityInterestsIssuedAndIssuable)$/;
const PAID_OUT = /^(PaymentsForRepurchaseOf(CommonStock|Equity)|StockRepurchased(AndRetired)?DuringPeriodValue|TreasuryStockValueAcquiredCostMethod)$/;

// The largest amount reported under one tag of the group for a period after
// `since` (the 10-K's fiscal year end): tags overlap, so they aren't added.
// Quarters of one tag are added when no year-to-date figure covers them.
function most(g, pattern, unit, since) {
  let best = 0;
  for (const [tag, x] of Object.entries(g)) {
    if (!pattern.test(tag)) continue;
    const list = (x.units?.[unit] || []).filter((f) => f.val > 0 && t(f.end) > t(since) + 5 * DAY && (!f.start || t(f.start) > t(since) - 10 * DAY));
    const quarters = new Map();
    for (const f of list) {
      best = Math.max(best, f.val);
      if (f.start && t(f.end) - t(f.start) < 100 * DAY) quarters.set(f.end, f.val);
    }
    best = Math.max(best, [...quarters.values()].reduce((a, v) => a + v, 0));
  }
  return best;
}

// Shares outstanding on the balance sheet at the 10-K's year end and now.
function onBalanceSheet(g, since) {
  for (const tag of ["CommonStockSharesOutstanding", "SharesOutstanding", "CommonStockSharesIssued"]) {
    const list = (g[tag]?.units?.shares || []).filter((f) => f.val > 0 && !f.start).sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : a.filed < b.filed ? -1 : 1));
    const then = list.filter((f) => Math.abs(t(f.end) - t(since)) < 10 * DAY).at(-1);
    const now = list.at(-1);
    if (then && now && t(now.end) > t(since) + 45 * DAY) return { then: then.val, now: now.val, end: now.end };
  }
  return null;
}

export function shareChange(cf, { yearEnd } = {}) {
  const g = cf?.facts?.["us-gaap"];
  if (!g || !yearEnd) return null;
  const x = {
    since: yearEnd,
    issued: most(g, ISSUED, "shares", yearEnd), bought: most(g, BOUGHT, "shares", yearEnd),
    balanceSheet: onBalanceSheet(g, yearEnd),
    issuedUsd: most(g, PAID_IN, "USD", yearEnd), boughtUsd: most(g, PAID_OUT, "USD", yearEnd),
  };
  return x.balanceSheet || x.issued || x.bought || x.issuedUsd || x.boughtUsd ? x : null;
}

// The balance sheet confirms today's count (within 5%): the 10-K cover is the
// odd one out (Packaging Corp of America's cover is 1,000 times too large).
// Otherwise "issue", "buyback" or "balance sheet" when that explains at least half of
// the change from `before` to `now` shares; null when nothing does.
export function explainsShareChange(x, { before, now, price }) {
  if (!x || !(before > 0) || !(now > 0)) return null;
  const sheet = x.balanceSheet;
  if (sheet && Math.abs(sheet.now / now - 1) <= 0.05) return "balance sheet";
  const change = now - before, half = Math.abs(change) / 2, up = change > 0;
  const [shares, usd] = up ? [x.issued, x.issuedUsd] : [x.bought, x.boughtUsd];
  if (shares >= half || (price > 0 && usd >= half * price)) return up ? "issue" : "buyback";
  if (sheet && (sheet.now > sheet.then) === up && Math.abs(sheet.now / sheet.then - 1) >= Math.abs(now / before - 1) / 2) return "balance sheet";
  return null;
}
