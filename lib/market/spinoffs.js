// Large spin-offs and sales of businesses, found in SEC company facts.
//
// Rule: in the last SPINOFF_LOOKBACK_YEARS years, a filing restated an
// earlier period's sales (the main revenue line, not a sub-line) at least SPINOFF_MIN_DROP below what was first
// reported for it, and the company reported discontinued operations in that
// time. That is a large business gone (spun off or sold), with the
// remaining company's figures restated only for the periods the new filing
// covers.
//
// Recast figures exist when
//   - pipeline/recasts.json has the company's recast figures (an 8-K), or
//   - its latest 10-K was filed on or after the restating filing, so the
//     fiscal years the model uses are on the new basis.
// Without them, the company's past figures mix the old and the new company:
// every result gets "Check this result" and the DCF "Use with caution"
// (lib/valuation/checks.js, fitAdjust.js).

import { METRICS } from "./concepts.js";

export const SPINOFF_LOOKBACK_YEARS = 3;
export const SPINOFF_MIN_DROP = 0.2;
export const DISCONTINUED_TAGS = [
  "IncomeLossFromDiscontinuedOperationsNetOfTax",
  "IncomeLossFromDiscontinuedOperationsNetOfTaxAttributableToReportingEntity",
  "IncomeLossFromDiscontinuedOperationsNetOfTaxIncludingPortionAttributableToNoncontrollingInterest",
  "DisposalGroupIncludingDiscontinuedOperationRevenue",
  "DiscontinuedOperationIncomeLossFromDiscontinuedOperationBeforeIncomeTax",
];
const PERIODIC = /^10-[KQ]/;

const yearsBefore = (iso, n) => `${Number(iso.slice(0, 4)) - n}${iso.slice(4, 10)}`;

// { filed, accn, form, start, end, before, after, drop, discontinued, recast }
// for the most recent such restatement, or null.
export function detectSpinOff(cf, { today, latest10kFiled = null, hasRecast = false } = {}) {
  if (!today) throw new Error("detectSpinOff needs today (YYYY-MM-DD)");
  const since = yearsBefore(today, SPINOFF_LOOKBACK_YEARS);
  const gaap = cf?.facts?.["us-gaap"] || {};
  const own = (f) => f.cik == null && PERIODIC.test(f.form || "") && typeof f.val === "number";

  const discontinued = DISCONTINUED_TAGS.some((t) => Object.values(gaap[t]?.units || {}).some((list) => list.some((f) => own(f) && f.filed >= since && f.val !== 0)));
  if (!discontinued) return null;

  // Each period is judged on the revenue line the model uses for it: the
  // first tag in concepts.js order reported for that period. A sub-line can
  // shrink far more than total sales (Hartford 2026: fee revenue from
  // contracts with customers −72% after it put Hartford Funds up for sale,
  // total revenues −4%).
  const revenueTags = METRICS.find((m) => m.key === "revenue").tags.filter((t) => typeof t === "string");
  const byPeriod = new Map(); // period → facts of its main tag
  for (const tag of revenueTags) {
    const seen = new Map();
    for (const f of gaap[tag]?.units?.USD || []) {
      if (!own(f) || !f.start || !f.end) continue;
      const key = `${f.start}|${f.end}`;
      if (byPeriod.has(key)) continue;
      seen.set(key, [...(seen.get(key) || []), f]);
    }
    for (const [key, list] of seen) byPeriod.set(key, list);
  }
  let found = null;
  for (const list of byPeriod.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.filed < b.filed ? -1 : a.filed > b.filed ? 1 : 0));
    const first = list[0];
    if (!(first.val > 0)) continue;
    for (const v of list.slice(1)) {
      if (v.filed < since || v.val < 0) continue;
      const drop = 1 - v.val / first.val;
      if (drop < SPINOFF_MIN_DROP) continue;
      const better = !found || v.filed > found.filed || (v.filed === found.filed && drop > found.drop);
      if (better) found = { filed: v.filed, accn: v.accn, form: v.form, start: v.start, end: v.end, before: first.val, after: v.val, drop };
    }
  }
  if (!found) return null;
  const recast = !!hasRecast || (!!latest10kFiled && latest10kFiled >= found.filed);
  return { ...found, discontinued: true, recast, recastSource: hasRecast ? "recasts.json" : recast ? "10-K" : null };
}

export const SPINOFF_MESSAGE = "Check this result: this company recently split off a large business, so its past figures may not compare.";
