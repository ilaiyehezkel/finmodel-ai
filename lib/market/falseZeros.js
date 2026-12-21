// A zero in one tag hiding the real figure in another.
//
// The first tag in a metric's list wins for every period (concepts.js). A
// filing sometimes tags a zero there and the real amount in the next tag:
// Prologis reports dividends declared per share of $0 beside $3.48 paid per
// share for 2023. A true zero has to stay, though: a company that paid only
// preferred dividends did pay $0 on its common shares, and a company whose
// profit all belonged to its owners before it went public did have none of
// its own. So each metric has its own test, and a zero that passes none
// stays.
//
// Taking a zero out must not break a figure built from it. The 12 months are
// the last year plus this year to date less last year's, all from one tag:
// a company that sold shares last year and none since still needs this
// year's $0. So in the latest fiscal year and after it, a tag's zeros go only
// when the other tag has every one of the periods and all of the tag's own
// figures there are zero. For two names of the same thing (`same`), having
// the periods the 12 months are made of is enough.
//
// Revenue has its own rule (zeroYields in concepts.js). Total debt has one
// too, in xbrl.js (zeroDebt), because it's a sum of lines.

const DAY = 86400000;
const days = (f) => (f.start ? (Date.parse(f.end) - Date.parse(f.start)) / DAY : 0);
const isYear = (f) => { const d = days(f); return d > 340 && d < 385; };
const keyOf = (f) => `${f.start || ""}|${f.end}`;
const PERIODIC = /^10-[KQ]T?(\/A)?$/;

// Latest-filed value per period of a tag.
function latest(cf, tag, unit = "USD") {
  const m = new Map();
  for (const f of cf.facts?.["us-gaap"]?.[tag]?.units?.[unit] || []) {
    if (!(PERIODIC.test(f.form) || f.recast) || typeof f.val !== "number") continue;
    const p = m.get(keyOf(f));
    if (!p || String(f.filed) >= String(p.filed)) m.set(keyOf(f), f);
  }
  // xbrl.js reads a year's figure from annual reports only, and leaves the
  // year out when the latest filing with it is a quarterly one.
  for (const [k, f] of m) if (isYear(f) && !f.form.startsWith("10-K") && !f.recast) m.delete(k);
  return m;
}

// A line the company reports year after year, not a single purchase.
export const REGULAR_YEARS = 3;
const regular = (series) => new Set([...series.values()].filter((f) => isYear(f) && f.val !== 0).map((f) => f.end)).size >= REGULAR_YEARS;

// Dividends paid that fit the dividend per share: within half to twice the
// per-share figure times the common shares. Dow paid its parent $3.7B in
// 2018, beside $0.38 per share on 747M shares.
function fitsPerShare(x) {
  const per = Math.max(0, ...["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"].map((t) => x.get(t, "USD/shares").get(x.key)?.val ?? 0));
  const shares = ["WeightedAverageNumberOfSharesOutstandingBasic", "WeightedAverageNumberOfDilutedSharesOutstanding"].map((t) => x.get(t, "shares").get(x.key)?.val).find((v) => v > 0);
  if (!(per > 0) || !shares) return false;
  const ratio = x.real.val / (per * shares);
  return ratio >= 0.5 && ratio <= 2;
}

// Investments that are on the balance sheet beside cash, not inside it:
// money market funds counted as cash equivalents are tagged as marketable
// securities too (LyondellBasell's $1.19B, Apyx's $57M). Together with cash,
// receivables, inventory and prepaid costs they must fit in current assets.
function besideCash(x) {
  const v = (...tags) => { for (const t of tags) { const f = x.get(t).get(x.key); if (f) return f.val; } return 0; };
  const current = v("AssetsCurrent");
  const others = v("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash")
    + v("AccountsReceivableNetCurrent", "ReceivablesNetCurrent") + v("InventoryNet") + v("PrepaidExpenseAndOtherAssetsCurrent", "PrepaidExpenseCurrent");
  return current > 0 && others + x.real.val <= current * 1.005;
}

// The company's own profit or loss for the longest period up to a date.
function ownProfit(x) {
  const upTo = [...x.get("NetIncomeLoss").values()].filter((f) => f.start && f.end === x.fact.end).sort((a, b) => days(b) - days(a));
  return upTo[0]?.val ?? 0;
}

function buyback(x) {
  const near = (tag) => { const v = x.get(tag).get(x.key)?.val; return v > 0 && Math.abs(v - x.real.val) <= x.real.val * 0.01; };
  if (near("PaymentsRelatedToTaxWithholdingForShareBasedCompensation")) return false;
  return regular(x.other) || near("StockRepurchasedDuringPeriodValue") || near("TreasuryStockValueAcquiredCostMethod");
}

// Each rule: `zero` tags whose zero gives way to a non-zero in one of `to`,
// when `when` (if any) says the zero contradicts something else.
const ALWAYS = null;
const RULES = [
  // Balance sheet cash. Never to the total with restricted cash: a REIT
  // with no free cash and $30M held in reserve (Apple Hospitality) has $0.
  { zero: ["CashAndCashEquivalentsAtCarryingValue"], to: ["Cash", "CashAndDueFromBanks"], when: ALWAYS },
  // The same depreciation and amortization under another name.
  {
    zero: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet", "DepreciationAmortizationAndOther"],
    to: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet", "DepreciationAmortizationAndOther", "Depreciation"], when: ALWAYS, same: true,
  },
  { zero: ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt"], to: ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt", "InterestAndDebtExpense"], when: (x) => x.real.val > 0, same: true },
  { zero: ["NetCashProvidedByUsedInOperatingActivities"], to: ["NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"], when: ALWAYS, same: true },
  { zero: ["DividendsPayableCurrentAndNoncurrent"], to: ["DividendsPayableCurrent"], when: ALWAYS },
  // Different names for the investments held beside cash.
  {
    zero: ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
    to: ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent", "OtherShortTermInvestments"], when: besideCash,
  },
  { zero: ["MarketableSecuritiesNoncurrent"], to: ["AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"], when: ALWAYS },
  // Cash from issuing shares: with none from offerings, what employees paid
  // for their options is all of it.
  { zero: ["ProceedsFromIssuanceOfCommonStock"], to: ["ProceedsFromStockOptionsExercised"], when: ALWAYS },
  // Buybacks: a line reported year after year (Leidos), or one the statement
  // of equity confirms (Alamo 2014). A single purchase of partnership units
  // around an offering (Tradeweb) isn't one, and neither are shares kept back
  // to pay employees' taxes (Leonardo DRS).
  { zero: ["PaymentsForRepurchaseOfCommonStock"], to: ["PaymentsForRepurchaseOfEquity"], when: buyback },
  // Dividends paid on common shares: only when they fit a common dividend
  // per share for the period. Otherwise they were preferred dividends
  // (WESCO, Sallie Mae) or a payment to a parent (Dow).
  { zero: ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends"], to: ["PaymentsOfDividends", "PaymentsOfOrdinaryDividends"], when: fitsPerShare },
  // Dividends per share: a full year with $0 declared, when dividends were
  // paid on common shares. Not a quarter: some companies declare two
  // dividends in one quarter and none in the next (Aflac, CenterPoint).
  {
    zero: ["CommonStockDividendsPerShareDeclared"], to: ["CommonStockDividendsPerShareCashPaid"], unit: "USD/shares",
    when: (x) => {
      if (!isYear(x.fact)) return false;
      const common = x.get("PaymentsOfDividendsCommonStock").get(x.key);
      return common ? common.val > 0 : ["PaymentsOfDividends", "PaymentsOfOrdinaryDividends"].some((t) => x.get(t).get(x.key)?.val > 0);
    },
  },
  // Earnings per share: when there were earnings.
  { zero: ["EarningsPerShareDiluted"], to: ["EarningsPerShareBasicAndDiluted"], unit: "USD/shares", when: (x) => !!x.get("NetIncomeLoss").get(x.key)?.val || !!x.get("ProfitLoss").get(x.key)?.val && !x.get("NetIncomeLoss").has(x.key) },
  // Shareholders' equity: when the company had profit or loss of its own up
  // to that date (before an offering, all of it belonged to earlier owners),
  // and it's no more than total assets (Skydance's filings give equity a
  // thousand times too large).
  {
    zero: ["StockholdersEquity"], to: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    when: (x) => ownProfit(x) !== 0 && x.get("Assets").get(x.key)?.val >= Math.abs(x.real.val),
  },
  // Capital spending. Other property and equipment is the same line; the
  // broader "productive assets" can be a single purchase of a drug or a
  // licence beside a true zero (Vera Therapeutics), so it has to be regular.
  { zero: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"], to: ["PaymentsToAcquireOtherPropertyPlantAndEquipment"], when: ALWAYS },
  {
    zero: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherPropertyPlantAndEquipment", "PaymentsToAcquireOtherProductiveAssets"],
    to: ["PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherProductiveAssets", "PaymentsToDevelopRealEstateAssets", "PaymentsToAcquireCommercialRealEstate", "PaymentsToAcquireRealEstate"],
    when: (x) => regular(x.other),
  },
  // No development, but properties bought: the zero can't stand for both.
  { zero: ["PaymentsToDevelopRealEstateAssets"], to: ["PaymentsToAcquireCommercialRealEstate", "PaymentsToAcquireRealEstate"], when: (x) => regular(x.other) },
];

// The company facts without the zeros that hide a real figure. `dropped`
// on the result lists them: [{ tag, start, end, by, value }].
export function dropFalseZeros(cf) {
  const g = cf?.facts?.["us-gaap"];
  if (!g) return cf;
  const cache = new Map();
  const get = (tag, unit = "USD") => {
    const k = `${tag}|${unit}`;
    if (!cache.has(k)) cache.set(k, latest(cf, tag, unit));
    return cache.get(k);
  };
  // The latest fiscal year the company reports.
  const lastYear = ["NetCashProvidedByUsedInOperatingActivities", "NetIncomeLoss", "ProfitLoss"].flatMap((t) => [...get(t).values()]).filter(isYear)
    .reduce((m, f) => (!m || f.end > m.end ? f : m), null);
  // The periods the 12 months are made of: the last year, this year to date
  // and the same part of last year.
  const newYear = lastYear && new Date(Date.parse(lastYear.end) + DAY).toISOString().slice(0, 10);
  const inTtm = (f, all) => f.end === lastYear.end && isYear(f) || f.start === newYear ||
    f.start === lastYear.start && all.some((c) => c.start === newYear && Math.abs(days(c) - days(f)) <= 10);
  // Whether a period's zero can go without breaking a 12-month or quarterly
  // figure that adds and subtracts it.
  const safe = (fact, series, other, same) => {
    if (!fact.start) return true;
    const all = [...series.values()].filter((f) => f.start);
    if (lastYear && fact.end > lastYear.start) {
      if (same) return all.filter((f) => inTtm(f, all)).every((f) => other.has(keyOf(f)));
      return all.filter((f) => f.end > lastYear.start).every((f) => f.val === 0 && other.has(keyOf(f)));
    }
    return isYear(fact) || all.filter((f) => f.start === fact.start).every((f) => f.val === 0 || same && other.has(keyOf(f)));
  };
  const drop = new Map(); // tag → Set of period keys
  const dropped = [];
  for (const { zero, to, unit = "USD", when, same } of RULES) {
    for (const tag of zero) {
      if (!g[tag]) continue;
      for (const [key, fact] of get(tag, unit)) {
        if (fact.val !== 0 || drop.get(tag)?.has(key)) continue;
        for (const other of to) {
          if (other === tag || !g[other]) continue;
          const real = get(other, unit).get(key);
          if (!real || real.val === 0) continue;
          if (!safe(fact, get(tag, unit), get(other, unit), same)) continue;
          if (when && !when({ key, fact, real, other: get(other, unit), get })) continue;
          (drop.get(tag) || drop.set(tag, new Set()).get(tag)).add(key);
          dropped.push({ tag, start: fact.start ?? null, end: fact.end, by: other, value: real.val });
          break;
        }
      }
    }
  }
  if (!drop.size) return cf;
  const next = { ...g };
  for (const [tag, keys] of drop) {
    next[tag] = { ...g[tag], units: Object.fromEntries(Object.entries(g[tag].units).map(([u, list]) => [u, list.filter((f) => !keys.has(keyOf(f)))])) };
  }
  return { ...cf, facts: { ...cf.facts, "us-gaap": next }, droppedZeros: dropped };
}
