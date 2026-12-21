// Stock splits and reverse splits in SEC company facts.
//
// Every filing reports share counts and per-share figures on the basis of
// its own date: after a split, later filings restate earlier periods, but
// figures that were never reported again (older fiscal years, the 10-K
// cover page) stay on the old basis. Mixing the two puts per-share figures
// off by the split ratio (Honeywell's 1-for-2 reverse split on 2026-06-29:
// 643 million diluted shares in its 2025 10-K, 319 million in 2026).
//
// Detection, from the weighted-average share counts (diluted, else basic):
//   1. A period reported in two filings with counts a whole ratio apart
//      (2, 3, 4, … or 1/2, 1/3, …; within 3%) is a split between them.
//   2. A filing that shares no period with any newer filing is compared
//      with the next newer filing's latest count; a whole-ratio jump counts
//      only when step 1 found a split with the same ratio, so a merger that
//      doubled the share count isn't taken for a split.
// Every share count (unit "shares") and per-share figure ("USD/shares") is
// then put on the newest filing's basis: counts × factor, per-share ÷ factor.
// Figures of predecessor companies (facts carrying their own `cik`) are
// left alone.

const SHARE_TAGS = ["WeightedAverageNumberOfDilutedSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"];
// Split ratios companies use (reverse splits of very small companies reach
// 1-for-60 and beyond: Zone's 509.9 million shares became 8.5 million).
const RATIOS = [2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 35, 40, 50, 60, 75, 100, 150, 200, 250, 300, 500];
const TOLERANCE = 0.03;
const PERIODIC = /^10-[KQ]/;

// k or 1/k when r is that close to a whole ratio, else 1.
export function wholeRatio(r) {
  if (!(r > 0)) return 1;
  for (const k of RATIOS) {
    if (Math.abs(r - k) / k < TOLERANCE) return k;
    if (Math.abs(r * k - 1) < TOLERANCE) return 1 / k;
  }
  return 1;
}

const newerFirst = (a, b) => (a.filed !== b.filed ? (a.filed < b.filed ? 1 : -1) : a.accn < b.accn ? 1 : -1);

// { factorFor(fact), splits: [{ ratio, before, after }] }. factorFor gives
// the multiplier that puts a fact's share counts on the newest basis.
export function detectSplits(cf) {
  const gaap = cf?.facts?.["us-gaap"] || {};
  const tag = SHARE_TAGS.find((t) => gaap[t]?.units?.shares?.length);
  const facts = tag ? gaap[tag].units.shares.filter((f) => f.cik == null && f.start && f.end && f.val > 0 && PERIODIC.test(f.form || "")) : [];
  const filings = new Map();
  for (const f of facts) {
    const x = filings.get(f.accn) || { accn: f.accn, filed: f.filed, periods: new Map(), level: null };
    x.periods.set(`${f.start}|${f.end}`, f.val);
    // The filing's own latest count: its newest period, the shortest one.
    const days = Date.parse(f.end) - Date.parse(f.start);
    if (!x.level || f.end > x.level.end || (f.end === x.level.end && days < x.level.days)) x.level = { end: f.end, days, val: f.val };
    filings.set(f.accn, x);
  }
  const order = [...filings.values()].sort(newerFirst);

  // Step 1: the same period restated by a whole ratio.
  const confirmed = new Set();
  for (let i = 0; i < order.length; i++) {
    for (let j = 0; j < i; j++) {
      for (const [key, v] of order[i].periods) {
        const w = order[j].periods.get(key);
        if (w === undefined) continue;
        const r = wholeRatio(w / v);
        if (r !== 1) confirmed.add(r);
      }
    }
  }

  const factor = new Map();
  const splits = [];
  order.forEach((x, i) => {
    if (i === 0) return factor.set(x.accn, 1);
    let f = null;
    // The nearest newer filing that reported one of the same periods.
    for (let j = i - 1; j >= 0 && f === null; j--) {
      for (const [key, v] of x.periods) {
        const w = order[j].periods.get(key);
        if (w !== undefined) { f = wholeRatio(w / v) * factor.get(order[j].accn); break; }
      }
    }
    if (f === null) {
      const r = wholeRatio(order[i - 1].level.val / x.level.val);
      f = (confirmed.has(r) ? r : 1) * factor.get(order[i - 1].accn);
    }
    factor.set(x.accn, f);
    const prev = factor.get(order[i - 1].accn);
    // ratio: new shares per old share (2: a 2-for-1 split; 0.5: 1-for-2 reverse).
    if (Math.abs(f / prev - 1) > 0.001) splits.push({ ratio: f / prev, before: x.filed, after: order[i - 1].filed });
  });

  // Facts from filings without a share count: the factor of the newest
  // filing with one filed on or before them (newer than all: 1).
  const byDate = order.slice().reverse(); // oldest first
  const factorFor = (fact) => {
    if (fact.cik != null) return 1;
    if (factor.has(fact.accn)) return factor.get(fact.accn);
    // Older than every filing with a count: the oldest one's factor.
    let f = byDate.length ? factor.get(byDate[0].accn) : 1;
    for (const x of byDate) if (x.filed <= fact.filed) f = factor.get(x.accn);
    return f;
  };
  return { factorFor, splits };
}

// A copy of `cf` with every share count and per-share figure on the newest
// filing's basis, and the splits found.
export function adjustForSplits(cf) {
  const { factorFor, splits } = detectSplits(cf);
  if (!splits.length) return { cf, splits };
  const facts = {};
  for (const [ns, tags] of Object.entries(cf.facts || {})) {
    facts[ns] = {};
    for (const [name, entry] of Object.entries(tags)) {
      const units = {};
      for (const [unit, list] of Object.entries(entry.units || {})) {
        const kind = unit === "shares" ? "count" : /^[A-Z]{3}\/shares$/.test(unit) ? "perShare" : null;
        units[unit] = !kind ? list : list.map((f) => {
          const k = factorFor(f);
          if (k === 1 || typeof f.val !== "number") return f;
          return { ...f, val: kind === "count" ? f.val * k : f.val / k, splitFactor: k };
        });
      }
      facts[ns][name] = { ...entry, units };
    }
  }
  return { cf: { ...cf, facts }, splits };
}
