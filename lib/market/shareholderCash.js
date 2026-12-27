// Dividends and buybacks as cash paid to common shareholders.
//
// 1. Signs. Payments are tagged as positive amounts, but some 10-Ks keep the
//    minus sign the statement prints (Crown Castle's 2025 dividends:
//    -$2,080M in the 10-K, $1,383M for nine months in the 10-Q).
// 2. Rounded figures from the text. D.R. Horton's 10-K tags "$3.6 billion"
//    with one buyback tag and the cash flow line, $3,523.8M, with the other.
//    The round one is left out.
// 3. A part of the dividends tagged as common dividends: TransDigm's special
//    dividend note gives $159M, its cash flow statement $9,629M.
// 4. Preferred dividends. PaymentsOfDividends often holds both (JPMorgan,
//    Bank of America, Boeing, whose whole $346M goes to preferred holders).
//    Preferred dividends come off when the income statement gives them and
//    what is left is closer to dividends per share times shares. Without a
//    dividend per share, only when they make up the whole line. All of the
//    last three years or none.
//    The proof can't tell when the dividend is rising (what is paid lags
//    what is declared), so BOTH_KINDS lists the companies whose printed line
//    says it holds both, or whose filing's equity statement shows it.
export const BOTH_KINDS = new Map([
  [12927, "BA"], [70858, "BAC"], [19617, "JPM"], [797468, "OXY"], [35527, "FITB"], [4962, "AXP"], [1013871, "NRG"], [1652044, "GOOGL"], [879101, "KIM"], [1393311, "PSA"],
]);
// Dividends to shareholders tagged as something else, from the label of the
// printed cash flow line. Public Storage's includes preferred ones.
export const DIVIDENDS_TAGGED_AS = new Map([
  [48898, { ticker: "HUBB", from: "PaymentsOfDividendsMinorityInterest", to: "PaymentsOfDividendsCommonStock" }],
  [1792044, { ticker: "VTRS", from: "PaymentsToMinorityShareholders", to: "PaymentsOfDividendsCommonStock" }],
  [947484, { ticker: "ACGL", from: "PaymentsOfCapitalDistribution", to: "PaymentsOfDividendsCommonStock" }],
  [1393311, { ticker: "PSA", from: "PaymentsOfCapitalDistribution", to: "PaymentsOfDividends" }],
]);
const PAID = ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends", "PaymentsOfOrdinaryDividends", "PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity"];
const PREFERRED = ["PaymentsOfDividendsPreferredStockAndPreferenceStock", "DividendsPreferredStockCash", "DividendsPreferredStock", "PreferredStockDividendsIncomeStatementImpact", "PreferredStockDividendsAndOtherAdjustments"];
const PER_SHARE = ["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"];
const SHARES = ["WeightedAverageNumberOfSharesOutstandingBasic", "WeightedAverageNumberOfDilutedSharesOutstanding"];
const period = (f) => `${f.start}|${f.end}`;

const latestEnd = (def) => def.units.USD.reduce((d, f) => (f.end > d ? f.end : d), "");

export function withShareholderCash(cf) {
  let g = cf?.facts?.["us-gaap"];
  if (!g) return cf;
  let changed = false;
  const other = DIVIDENDS_TAGGED_AS.get(Number(cf.cik));
  if (other && g[other.from]) {
    const { [other.from]: moved, ...rest } = g;
    g = { ...rest, [other.to]: moved };
    changed = true;
  }
  const out = { ...g };
  const set = (t, list) => { out[t] = { ...out[t], units: { ...out[t].units, USD: list } }; changed = true; };
  for (const t of PAID) {
    const list = g[t]?.units?.USD;
    if (list?.some((f) => f.val < 0)) set(t, list.map((f) => (f.val < 0 ? { ...f, val: -f.val } : f)));
  }
  const dollars = (t) => out[t]?.units?.USD;
  const BUYBACKS = ["PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity"];
  for (const [t, other] of [BUYBACKS, [...BUYBACKS].reverse()]) {
    const exact = new Map((dollars(other) || []).filter((f) => f.val % 1e8).map((f) => [period(f), f.val]));
    const keep = (dollars(t) || []).filter((f) => !(f.val > 0 && f.val % 1e8 === 0 && exact.has(period(f)) && Math.abs(f.val - exact.get(period(f))) <= 0.05 * f.val));
    if (keep.length < (dollars(t) || []).length) set(t, keep);
  }
  const common = "PaymentsOfDividendsCommonStock";
  if (dollars(common) && dollars("PaymentsOfDividends") && !PREFERRED.some((t) => g[t])) {
    const total = new Map(dollars("PaymentsOfDividends").map((f) => [period(f), f.val]));
    const keep = dollars(common).filter((f) => !(f.val > 0 && total.get(period(f)) > 3 * f.val));
    if (keep.length < dollars(common).length) set(common, keep);
  }
  const both = BOTH_KINDS.has(Number(cf.cik));
  const line = ["PaymentsOfDividends", ...(both ? ["PaymentsOfOrdinaryDividends"] : [])]
    .filter((t) => out[t]?.units?.USD?.length)
    .sort((a, b) => (latestEnd(out[a]) < latestEnd(out[b]) ? 1 : -1))[0];
  const all = line && out[line].units.USD;
  if (all) {
    // By period, from the newest filing: a 10-Q may leave out what the next
    // one gives.
    const at = (tags, unit) => {
      const m = new Map();
      for (const t of tags) {
        const own = new Map();
        for (const f of g[t]?.units?.[unit] || []) if (f.start && !(own.get(period(f))?.filed > f.filed)) own.set(period(f), f);
        for (const [k, f] of own) if (!m.has(k)) m.set(k, Math.abs(f.val));
      }
      return m;
    };
    const preferred = at(PREFERRED, "USD");
    if (preferred.size) {
      const commonOnly = at(["PaymentsOfDividendsCommonStock"], "USD");
      const dps = at(PER_SHARE, "USD/shares");
      const shares = at(SHARES, "shares");
      const last = all.reduce((d, f) => (f.end > d ? f.end : d), "");
      const recent = (f) => Date.parse(last) - Date.parse(f.end) < 3.2 * 365 * 86400000;
      // The last three years have to be on one basis, or the 12 months would
      // mix two: every full year and every period of the newest filing needs
      // its preferred amount, and none may show that the line is common only.
      const newest = all.reduce((b, f) => (!b || f.filed > b.filed ? f : b), null);
      const needed = (f) => f.accn === newest.accn || Date.parse(f.end) - Date.parse(f.start) > 340 * 86400000;
      let proof = 0;
      let against = false;
      for (const f of all) {
        if (!f.start || !(f.val > 0) || !recent(f)) continue;
        const p = preferred.get(period(f));
        if (p === undefined && !needed(f)) continue;
        if (p === undefined || commonOnly.has(period(f)) || (p > f.val * 1.05 && !both)) { against = true; break; }
        const left = Math.max(0, f.val - p);
        const expected = dps.has(period(f)) && shares.has(period(f)) ? dps.get(period(f)) * shares.get(period(f)) : null;
        if (p === 0) continue;
        if (both) { proof += 1; continue; }
        if (expected === null ? left <= 0.05 * f.val : Math.abs(left - expected) < Math.abs(f.val - expected)) proof += 1;
        else if (expected !== null) { against = true; break; }
      }
      if (proof && !against) {
        set(line, all.map((f) => {
          const p = f.start && f.val > 0 ? preferred.get(period(f)) : 0;
          return p > 0 && (both || p <= f.val * 1.05) ? { ...f, val: p >= f.val * 0.98 ? 0 : f.val - p } : f;
        }));
      }
    }
  }
  return changed ? { ...cf, facts: { ...cf.facts, "us-gaap": out } } : cf;
}
