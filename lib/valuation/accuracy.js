// Hand-checking the tracker: a random sample of judged promises spread
// across companies, categories and statuses, and error rates from the
// reviews. Pure functions (no database).

export const VERDICTS = {
  correct: "Correct",
  wrong_status: "Wrong status",
  wrong_number: "Wrong number",
  not_a_promise: "Not a real promise",
};
export const JUDGED = new Set(["kept", "partly", "missed"]);

// Deterministic random numbers (mulberry32), so a sample can be rebuilt.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (xs, rand) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// Judged promises only (kept, partly kept, missed).
export const judgedPool = (rows) => rows.filter((r) => JUDGED.has(r.status));

// Spread the sample: take one promise at a time from each company in turn,
// and within a company rotate through its category × status groups, so
// small companies, categories and statuses are all represented before any
// group gets a second pick. Everything is shuffled with the seed first.
export function stratifiedSample(pool, n, seed = 1) {
  const rand = rng(seed);
  const byCompany = new Map();
  for (const r of shuffle(pool, rand)) {
    const c = byCompany.get(r.ticker) || new Map();
    const k = `${r.category}|${r.status}`;
    if (!c.has(k)) c.set(k, []);
    c.get(k).push(r);
    byCompany.set(r.ticker, c);
  }
  const companies = shuffle([...byCompany.keys()], rand).map((t) => ({ t, groups: shuffle([...byCompany.get(t).values()], rand), next: 0 }));
  const out = [];
  while (out.length < n && companies.some((c) => c.groups.some((g) => g.length))) {
    for (const c of companies) {
      if (out.length >= n) break;
      const live = c.groups.filter((g) => g.length);
      if (!live.length) continue;
      const g = live[c.next % live.length];
      c.next += 1;
      out.push(g.shift());
    }
  }
  return out;
}

// 95% Wilson interval for an error rate.
export function wilson(errors, n, z = 1.96) {
  if (!n) return null;
  const p = errors / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

const rate = (items) => {
  const n = items.length;
  const errors = items.filter((i) => i.verdict !== "correct").length;
  const byVerdict = Object.fromEntries(Object.keys(VERDICTS).map((v) => [v, items.filter((i) => i.verdict === v).length]));
  return { n, errors, rate: n ? errors / n : null, interval: wilson(errors, n), byVerdict };
};

// Error rates from reviewed items ({ category, confidence, status, verdict }):
// overall, by category, by confidence label and by status. Unreviewed items
// are left out.
export function errorRates(items) {
  const done = items.filter((i) => i.verdict && VERDICTS[i.verdict]);
  const by = (key) => {
    const groups = {};
    for (const i of done) (groups[i[key]] ||= []).push(i);
    return Object.fromEntries(Object.entries(groups).sort().map(([k, v]) => [k, rate(v)]));
  };
  return { reviewed: done.length, total: items.length, overall: rate(done), byCategory: by("category"), byConfidence: by("confidence"), byStatus: by("status") };
}

// Earlier verdicts to keep: `previous` is [{ promise_id, status,
// actual_value, review }] from earlier samples; `pool` the current judged
// rows. A verdict carries to the current row with the same promise ID only
// when its status and actual are unchanged; the newest verdict wins.
export function carryVerdicts(previous, pool) {
  const byPromise = new Map(pool.map((r) => [r.promise_id, r]));
  const carried = new Map();
  let changed = 0;
  for (const x of previous) {
    if (!x.review) continue;
    const now = byPromise.get(x.promise_id);
    if (!now) continue;
    if (now.status !== x.status || (now.actual_value ?? null) !== (x.actual_value ?? null)) { changed += 1; continue; }
    const had = carried.get(x.promise_id);
    if (!had || x.review.reviewed_at > had.review.reviewed_at) carried.set(x.promise_id, { row: now, review: x.review });
  }
  return { carried, changed };
}
