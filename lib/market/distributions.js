// Distributions paid by partnerships (pipelines, propane, minerals). They
// pay their owners distributions, tagged differently from dividends, so
// without this Enterprise Products or MPLX look as if they pay nothing.
//
// Partnerships only: named as one ("LP", "Partners") and with partners'
// capital in the accounts. A corporation uses the same tags for other
// payments, such as tax distributions to a founder's holding company.
//
// The total comes from, in order:
//   1. cash distributions paid to limited partners;
//   2. the cash flow statement's general distribution line, when another
//      distribution figure for the same year agrees within 10% (at XPLR the
//      line is payments to outside investors in its projects);
//   3. the statement of partners' capital. It can include payments to
//      preferred and minority owners (Plains 2025: $1,733M, of which $447M
//      went to minority owners), so those are taken off, unless
//      distributions per unit × units says they weren't in it (Delek
//      Logistics).

const DAY = 86400000;
const PARTNERSHIP_NAME = /\b(L\.?\s?P\.?|PARTNERS|PARTNERSHIP)(?=\W|$)/i;
const PAID = "DistributionMadeToLimitedPartnerCashDistributionsPaid";
const DECLARED = "DistributionMadeToLimitedPartnerCashDistributionsDeclared";
const CASH = "PaymentsOfCapitalDistribution";
const CAPITAL = "PartnersCapitalAccountDistributions";
const OTHERS = ["PaymentsOfDividendsMinorityInterest", "PaymentsOfDividendsPreferredStockAndPreferenceStock"];
const UNITS = ["WeightedAverageLimitedPartnershipUnitsOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"];
const PER_UNIT = [
  "DistributionMadeToLimitedPartnerDistributionsPaidPerUnit",
  "DistributionMadeToLimitedPartnerDistributionsDeclaredPerUnit",
  "DistributionsPerLimitedPartnershipUnitOutstanding",
];

const key = (f) => `${f.start}|${f.end}`;
const years = (list) => list.filter((f) => f.start && (Date.parse(f.end) - Date.parse(f.start)) / DAY > 340);
const latest = (list) => list.reduce((m, f) => (f.start && f.end > m ? f.end : m), "");

export function isPartnership(cf) {
  const g = cf?.facts?.["us-gaap"];
  return !!g && PARTNERSHIP_NAME.test(cf.entityName || "") && Object.keys(g).some((t) => /^(LimitedPartners|Partners)Capital/.test(t));
}

// Units outstanding (weighted average) for the period ending nearest to
// `end`, within about seven months; null when none are reported.
export function partnerUnits(cf, end) {
  const all = UNITS.flatMap((t) => cf.facts["us-gaap"][t]?.units?.shares || []).filter((f) => f.val > 0);
  const gap = (f) => Math.abs(Date.parse(f.end) - Date.parse(end)) / DAY;
  const near = all.filter((f) => gap(f) <= 215).sort((a, b) => gap(a) - gap(b))[0];
  return near?.val ?? null;
}

export function withDistributions(cf) {
  if (!isPartnership(cf)) return cf;
  const g = cf.facts["us-gaap"];
  const usd = (t) => (g[t]?.units?.USD || []).filter((f) => f.val >= 0);
  const own = {};

  const paid = usd(PAID);
  const perUnit = PER_UNIT.map((t) => (g[t]?.units?.["USD/shares"] || []).filter((f) => f.val >= 0)).filter((l) => l.length)
    .reduce((m, l) => (!m || latest(l) > latest(m) ? l : m), null);
  const per = new Map((perUnit || []).map((f) => [key(f), f.val]));
  const others = new Map();
  for (const t of OTHERS) for (const [k, v] of new Map(usd(t).map((f) => [key(f), f.val]))) others.set(k, (others.get(k) || 0) + v);
  const capital = usd(CAPITAL).map((f) => {
    const less = others.get(key(f));
    if (!less) return f;
    const net = Math.max(0, f.val - less);
    const units = per.has(key(f)) ? partnerUnits(cf, f.end) : null;
    const expected = units ? per.get(key(f)) * units : null;
    return expected && Math.abs(f.val - expected) < Math.abs(net - expected) ? f : { ...f, val: net };
  });
  const cash = usd(CASH);
  const check = new Map([PAID, DECLARED, CAPITAL].flatMap((t) => years(usd(t)).map((f) => [key(f), f.val])));
  const lastYear = years(cash).filter((f) => check.has(key(f))).sort((a, b) => (a.end < b.end ? 1 : -1))[0];
  const agrees = lastYear && Math.abs(lastYear.val - check.get(key(lastYear))) <= 0.1 * lastYear.val;
  // The source with the most recent full year; ties go to the first.
  const lastFull = (l) => latest(years(l));
  const best = [paid, agrees ? cash : [], capital].filter((l) => lastFull(l))
    .reduce((m, l) => (!m || lastFull(l) > lastFull(m) ? l : m), null);
  if (best) own.PartnershipDistributions = { units: { USD: best } };

  if (perUnit) own.DistributionsPerUnit = { units: { "USD/shares": perUnit } };
  if (!Object.keys(own).length) return cf;
  return { ...cf, facts: { ...cf.facts, finmodel: { ...cf.facts.finmodel, ...own } } };
}

// The total and per unit × units should roughly agree. A per-unit figure far
// too low is one quarter's (Suburban Propane tags $0.325 for a year of
// $1.30); a total far too low is some other payment. The wrong one is
// dropped. Without a total, per unit × units stands in (Black Stone
// Minerals), unless an earlier period's total didn't agree (Icahn
// Enterprises pays most holders in new units, not cash): `seen` carries that
// from one period to the next. Changes `values` ({ key: { value } }) in place.
export function checkDistributions(values, units = null, seen = {}) {
  const total = values.dividends_paid, per = values.dividends_per_share;
  if (!per?.tag?.includes("finmodel:DistributionsPerUnit") || !(per.value > 0) || !units) return;
  if (!total) {
    if (seen.disagreed) return;
    values.dividends_paid = {
      ...per, value: per.value * units, tag: "finmodel:DistributionsPerUnit",
      derived: { how: "distributions per unit × units outstanding (weighted average)", inputs: per.derived?.inputs ?? [] },
    };
    return;
  }
  if (!total.tag?.includes("finmodel:PartnershipDistributions") || !(total.value > 0)) return;
  const ratio = total.value / (per.value * units);
  if (ratio > 1.8) values.dividends_per_share = null;
  else if (ratio < 0.5) { values.dividends_paid = null; seen.disagreed = true; }
}
