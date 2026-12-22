// A REIT's dividends on its common shares only.
//
// Funds from operations is what's left for common shareholders, after
// preferred dividends. The "dividends paid" line often covers both kinds of
// shares ("Dividends paid on common and preferred stock", SL Green), so
// comparing the two overstates the payout. The tag doesn't settle it:
// Braemar tags its combined line as common dividends, and Lamar's plain
// "dividends" line is common only.
//
// So the figures decide, one answer per company from its last three fiscal
// years together (a single year moves with payment dates):
//   1. preferred dividends have their own cash flow line and the stored
//      figure is tagged as common dividends → already common;
//   2. otherwise, the stored figure and the stored figure less preferred
//      dividends are each compared with the dividends declared on common
//      shares (the equity statement's total or per share × shares, up to
//      that × the partnership units' ratio); the nearer one is right. A
//      plain total in a cash flow statement without a separate preferred
//      line has to hold both, so there the lower figure only has to fit;
//   3. when neither fits, another tagged total less preferred dividends is
//      tried (Annaly tags a part as common dividends beside the full line);
//   4. then the dividends declared on common shares, if the filings give
//      that total; else they can't be separated.
// Dividends declared on common shares reported as zero, with no dividend per
// share: nothing was paid on them, and the line is something else (Wheeler,
// whose line is distributions to minority holders).
//
// Rows get: commonDividends (null when they can't be separated),
// preferredDividends (what common shareholders' profit is after) and
// dividendBasis: "common" | "separated" | "declared" | "none" | "mixed".
// A company without preferred dividends isn't touched, except that the 12
// months' row also gets otherHolders: distributions to partnership units and
// other minority holders, which operating cash flow has to pay as well.

const DAY = 86400000;
const PERIODIC = /^10-[KQ]T?(\/A)?$/;
const PAID_PREFERRED = ["PaymentsOfDividendsPreferredStockAndPreferenceStock"];
const PREFERRED = [
  "PreferredStockDividendsIncomeStatementImpact", "PreferredStockDividendsAndOtherAdjustments", "DividendsPreferredStock",
  "DividendsPreferredStockCash", "DividendsPreferredStockStock", "OtherPreferredStockDividendsAndAdjustments",
];
const TOTAL_PAID = "PaymentsOfDividends";
const OTHER_HOLDERS = ["PaymentsOfDividendsMinorityInterest", "MinorityInterestDecreaseFromDistributionsToNoncontrollingInterestHolders"];
const DECLARED_COMMON = ["DividendsCommonStock", "DividendsCommonStockCash"];
const OWN_PREFERRED_LINE = /^Payments?(Of|To|For)\w*Preferred/;
const BOTH_KINDS = /Common\w*Preferred|Preferred\w*Common|Issuance|Redemption|Repurchase|Investment|Acquire/;
export const NEAR = 0.1; // how far from the declared dividends still counts as the same payment

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const newest = (list) => list.reduce((b, f) => (!b || String(f.filed) >= String(b.filed) ? f : b), null);
const ok = (v) => typeof v === "number" && Number.isFinite(v);

// A tag's amount for the fiscal year, or the 12 months, ending on `end`: the
// year itself; the year + the year to date − the same part of last year; or
// four quarters.
export function flowAt(cf, tag, end, ttm = false) {
  const list = (cf?.facts?.["us-gaap"]?.[tag]?.units?.USD || []).filter((f) => f.start && PERIODIC.test(f.form) && ok(f.val));
  const len = (f) => days(f.start, f.end);
  const near = (a, b, n) => Math.abs(days(a, b)) <= n;
  const year = (e) => newest(list.filter((f) => near(f.end, e, 20) && len(f) > 340 && len(f) < 385));
  const y = year(end);
  if (y) return Math.abs(y.val);
  if (!ttm) return null;
  const ytd = list.filter((f) => near(f.end, end, 5) && len(f) < 300).sort((a, b) => len(b) - len(a) || (String(a.filed) < String(b.filed) ? 1 : -1))[0];
  if (ytd) {
    const fy = year(new Date(Date.parse(ytd.start) - DAY).toISOString().slice(0, 10));
    const lastYear = new Date(Date.parse(end) - 365 * DAY).toISOString().slice(0, 10);
    const prior = newest(list.filter((f) => near(f.end, lastYear, 6) && Math.abs(len(f) - len(ytd)) < 6));
    if (fy && prior) return Math.max(0, Math.abs(fy.val) + Math.abs(ytd.val) - Math.abs(prior.val));
  }
  let e = end, sum = 0;
  for (let i = 0; i < 4; i++) {
    const q = newest(list.filter((f) => near(f.end, e, 5) && len(f) > 80 && len(f) < 100));
    if (!q) return null;
    sum += Math.abs(q.val);
    e = new Date(Date.parse(q.start) - DAY).toISOString().slice(0, 10);
  }
  return sum;
}
const first = (cf, tags, end, ttm) => { for (const t of tags) { const v = flowAt(cf, t, end, ttm); if (v !== null) return v; } return null; };
// The largest of the preferred lines: one can be a part (accretion, one series).
const largest = (cf, tags, end, ttm) => tags.reduce((b, t) => { const v = flowAt(cf, t, end, ttm); return v !== null && (b === null || v > b) ? v : b; }, null);

// `periods`: the extracted FY and TTM rows as { type, end, paid, paidTag,
// perShare, shares, netIncomeTag }. `inputs`: profitInputs with the reported
// FFO (its ffoUnits and ffoShares). `flow`: the latest 10-K's and 10-Q's own
// amounts over a period (ffo.js reitOwnFacts), for a preferred line under the
// company's own tag (Empire State Realty OP). Returns the rows with the
// fields above.
export function withCommonDividends(inputs, cf, periods, { flow = [] } = {}) {
  const rows = (inputs || []).map((x) => ({ ...x }));
  const years = periods.filter((p) => p.type === "FY").sort((a, b) => a.end.localeCompare(b.end));
  const latest = years.at(-1);
  if (!latest) return rows;
  const ttm = periods.find((p) => p.type === "TTM");
  const last3 = years.filter((p) => days(p.end, latest.end) < 3 * 366 - 20);
  const rowFor = (p) => rows.find((x) => !!x.ttm === (p.type === "TTM") && Math.abs(days(x.end, p.end)) <= 20);

  const others = ttm ? first(cf, OTHER_HOLDERS, ttm.end, true) : null;
  if (others > 0) {
    let row = rowFor(ttm);
    if (!row) rows.push(row = { end: ttm.end, ttm: true });
    row.otherHolders = others;
  }

  const seen = [...years, ttm].filter(Boolean).map((p) => {
    const t = p.type === "TTM", x = rowFor(p);
    const paidPreferred = first(cf, PAID_PREFERRED, p.end, t);
    const shares = x?.ffoShares > 0 ? x.ffoShares : p.shares;
    const declared = first(cf, DECLARED_COMMON, p.end, t);
    const perShare = p.perShare > 0 && shares > 0 ? p.perShare * shares : null;
    return {
      p, t, paidPreferred, declared, perShare, units: x?.ffoUnits > 1 ? x.ffoUnits : 1,
      recent: last3.includes(p) || t, total: flowAt(cf, TOTAL_PAID, p.end, t),
      preferred: largest(cf, PREFERRED, p.end, t) ?? paidPreferred,
    };
  });
  if (!seen.some((s) => s.recent && (s.preferred > 0 || s.paidPreferred > 0))) return rows;

  // How far the payments are from what was declared on common shares alone,
  // up to common shares and partnership units together: by the equity
  // statement's totals or by per share × shares, whichever is nearer (one of
  // them can be a part: Saul Centers' total leaves out reinvested dividends).
  const gap = (v, lo, hi) => (v < lo ? lo - v : v > hi ? v - hi : 0);
  const fy = seen.filter((s) => !s.t && s.recent && s.p.paid > 0);
  const sum = (list, f) => list.reduce((a, s) => a + f(s), 0);
  const distance = (paidOf, size = (s) => s.p.paid) => Math.min(...[0, 1].map((k) => {
    const list = fy.filter((s) => [s.declared, s.perShare][k] > 0);
    const c = (s) => [s.declared, s.perShare][k];
    return list.length ? gap(sum(list, paidOf), sum(list, c), sum(list, (s) => c(s) * s.units)) / sum(list, size) : Infinity;
  }));
  const taggedCommon = /CommonStock/.test(latest.paidTag || "");
  const ownLine = seen.some((s) => s.recent && s.paidPreferred > 0)
    || flow.some((f) => f.val && OWN_PREFERRED_LINE.test(f.tag) && !BOTH_KINDS.test(f.tag));
  const total = !taggedCommon && !ownLine;
  const asIs = distance((s) => s.p.paid), less = distance((s) => s.p.paid - (s.preferred || 0));
  // Every year must have the other total for it to be used.
  const other = fy.length && fy.every((s) => s.total > 0 && s.total > s.p.paid) ? distance((s) => s.total - (s.preferred || 0), (s) => s.total) : Infinity;
  const minor = sum(fy, (s) => s.preferred || 0) < 0.01 * sum(fy, (s) => s.p.paid);
  const basis = (ownLine && taggedCommon) || !fy.length ? "common"
    : minor ? (total ? "separated" : "common") // too little to matter either way
    : asIs === Infinity ? (ownLine || taggedCommon ? "common" : "mixed")
    : total && less <= NEAR ? "separated"
    : Math.min(asIs, less) > NEAR ? (other <= NEAR ? "total" : "declared")
    : less < asIs ? "separated" : "common";

  for (const s of seen) {
    let common = null, b = basis;
    const none = s.declared === 0 && !(s.p.perShare > 0);
    if (none) { common = 0; b = "none"; }
    else if (basis === "total" && s.total > 0) { common = s.total - (s.preferred || 0); b = "separated"; }
    else if (basis === "total") b = "declared";
    else if (!(s.p.paid > 0)) b = basis === "declared" ? "declared" : null; // no payment line: per share × shares stands in
    else if (basis === "common") common = s.p.paid;
    else if (basis === "separated") common = s.preferred === null ? s.p.paid : s.p.paid - s.preferred;
    if (b === "declared") { common = s.declared > 0 ? s.declared : null; if (common === null) b = "mixed"; }
    if (common !== null && common < 0) { common = null; b = "mixed"; }
    if (b === "mixed" && !s.recent) b = null; // an old year stays as it was
    if (!b && !(s.preferred > 0)) continue;
    let row = rowFor(s.p);
    if (!row) rows.push(row = { end: s.p.end, ...(s.t ? { ttm: true } : {}) });
    if (b) Object.assign(row, { commonDividends: common, dividendBasis: b });
    // Net income already after preferred dividends isn't reduced again.
    if (s.preferred > 0) Object.assign(row, { preferredDividends: s.preferred, ...(/AvailableToCommon/.test(s.p.netIncomeTag || "") ? { netIncomeAfterPreferred: true } : {}) });
  }
  return rows;
}

// The rows withCommonDividends needs, from extractFinancials' periods.
export const dividendPeriods = (periods) => (periods || []).filter((p) => p.type === "FY" || p.type === "TTM").map((p) => {
  const v = (k) => p.values?.[k]?.value ?? null;
  return { type: p.type, end: p.end, paid: v("dividends_paid"), paidTag: p.values?.dividends_paid?.tag ?? null, perShare: v("dividends_per_share"), shares: v("shares_basic"), netIncomeTag: p.values?.net_income?.tag ?? null };
});
