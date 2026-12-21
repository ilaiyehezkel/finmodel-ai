// Supplemental and special dividends of business development companies.
//
// Many BDCs pay a regular dividend they expect to cover from net
// investment income and, on top, supplemental or special dividends from
// realized gains or income above the regular rate (Main Street Capital:
// $0.30 a quarter on top of its monthly dividends). Comparing all of it
// with net investment income makes a company that shares out a good year
// look as if it pays more than it earns, so the dividend rules judge the
// regular dividend only, when the filing separates the two.
//
// The split is read from the filing's own XBRL (the SEC company facts API
// leaves out facts broken down by a dimension): dividend facts on a member
// named supplemental or special (MAIN, MSIF, FDUS, OCSL), or on a tag of
// the company's own with that in its name (GAIN, BBDC, FSK). A filing that
// separates nothing tells us nothing, so its dividends are judged whole.

import { instanceFacts } from "./xbrlInstance.js";
import { instanceUrl } from "./shareClasses.js";
import { ownPeriodicFilings } from "./lateFilings.js";
import { toDay } from "./xbrl.js";

const dayBefore = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
const EXTRA = /Supplement|Special|Spillover/i;
// A member that holds both kinds ("Q1 including supplemental").
const BOTH = /Including|Total|LifeToDate|Cumulative/i;
// Declared after the period or expected: not yet paid in it.
const LATER = /SubsequentEvent|ScenarioForecast|Forecast/i;
// Dividend amounts paid to common shareholders (not income from holdings,
// payables, reinvestment, tax character or preferred stock).
const DIVIDEND_TAG = /Dividend|Distribution/i;
const NOT_PAID = /Income|Receivable|Payable|Reinvest|Rate|Assumption|Equivalent|Tax|Distributable|Percent|Threshold|ToBePaid|Number|Preferred|Ratio|Adjustment|NonCash|Impact|Increase|Decrease|Gain|Capital|Ordinary|Qualified|Payout|Declared.*Date|Issued/i;

const isDividendTag = (tag) => DIVIDEND_TAG.test(tag) && !NOT_PAID.test(tag.replace(EXTRA, ""));
const unitOk = (u) => u === "USD" || u === "USD/shares";

// [{ start, end, unit, supplemental, total, tag }] for each period the
// filing reports both a total and its supplemental part. Per tag and unit;
// the caller picks one. Several filings (a 10-K and the 10-Q after it) are
// read together, so a 10-Q's own tag for a past year finds the year's total.
export function supplementalFromInstance(...xmls) {
  const facts = xmls.flatMap((x) => instanceFacts(x)).filter((f) => f.start && f.end && unitOk(f.unit) && isDividendTag(f.tag)
    && toDay(f.end) - toDay(f.start) >= 80
    && !f.dims.some((d) => LATER.test(d[1])));
  const groups = new Map(); // `${tag}|${unit}|${start}|${end}` → { total, extra: Map(member → val), regular: Map }
  const key = (f, tag) => `${tag}|${f.unit}|${f.start}|${f.end}`;
  const get = (k) => groups.get(k) || groups.set(k, { total: null, extra: new Map(), regular: new Map() }).get(k);
  for (const f of facts) {
    const named = EXTRA.test(f.tag);
    if (named) {
      // The company's own tag for the extra dividend: its total is the
      // standard per-share or cash tag for the same period (below).
      if (f.dims.some((d) => BOTH.test(d[1]))) continue;
      // A supplemental and a special tag are different dividends and add
      // up; a declared and a paid tag are the same dividend twice.
      const flavor = /Declared/i.test(f.tag) ? "declared" : /Paid/i.test(f.tag) ? "paid" : "other";
      const g = get(key(f, `extra:${flavor}`));
      g.extra.set(`${f.tag}|${f.dims.map((d) => d[1]).join(",")}`, f.val);
      continue;
    }
    // Dimensions other than the dividend's own (a class of shares, a fund)
    // aren't the whole company.
    const divDims = f.dims.filter((d) => /Dividend|Distribution/i.test(d[0]));
    if (f.dims.length !== divDims.length) continue;
    const g = get(key(f, `${f.prefix}:${f.tag}`));
    if (!divDims.length) { g.total = f.val; continue; }
    if (divDims.length !== 1) continue;
    const member = divDims[0][1];
    if (BOTH.test(member)) continue;
    (EXTRA.test(member) ? g.extra : g.regular).set(member, f.val);
  }
  const out = [];
  const totals = new Map(); // `${unit}|${start}|${end}` → total from a standard tag
  for (const [k, g] of groups) {
    const [tag, unit, start, end] = k.split("|");
    if (tag.startsWith("extra:") || g.total === null) continue;
    const tk = `${unit}|${start}|${end}`;
    if (!totals.has(tk) || /CommonStockDividendsPerShareCashPaid|PaymentsOfDividends/.test(tag)) totals.set(tk, g.total);
  }
  for (const [k, g] of groups) {
    const [tag, unit, start, end] = k.split("|");
    if (!g.extra.size) continue;
    const supplemental = [...g.extra.values()].reduce((s, v) => s + v, 0);
    const regular = [...g.regular.values()].reduce((s, v) => s + v, 0);
    const total = tag.startsWith("extra:") ? totals.get(`${unit}|${start}|${end}`) ?? null
      : g.total ?? (g.regular.size ? regular + supplemental : null);
    if (!(total > 0) || supplemental < 0 || supplemental > total * 1.001) continue;
    out.push({ start, end, unit, supplemental, total, tag: tag.replace(/^extra:.*/, "own tag") });
  }
  return out;
}

// One figure per period: cash before per share, then the larger split
// (a filing can tag a supplemental per share in one table and leave it
// out of another).
function byPeriod(list) {
  const m = new Map();
  for (const x of list) {
    const k = `${x.start}|${x.end}`;
    const cur = m.get(k);
    const better = !cur || (x.unit === "USD" && cur.unit !== "USD") || (x.unit === cur.unit && x.supplemental / x.total > cur.supplemental / cur.total);
    if (better) m.set(k, x);
  }
  return [...m.values()];
}

const near = (a, b) => Math.abs(toDay(a) - toDay(b)) <= 20;
const share = (x) => x.supplemental / x.total;

// Supplemental shares of the dividend for fiscal years ending at
// `annualEnds` and for the 12 months to `ttmEnd`:
// [{ end, ttm?, share, supplemental, total, unit, tag }].
// The 12 months are the latest fiscal year + the year to date − the same
// part of the year before, each split as reported (all three needed).
export function supplementalShares(periods, annualEnds = [], ttmEnd = null) {
  const list = byPeriod(periods);
  const year = (x) => { const d = toDay(x.end) - toDay(x.start); return d > 340 && d < 390; };
  const out = [];
  for (const e of annualEnds) {
    const x = list.find((p) => year(p) && near(p.end, e));
    if (x) out.push({ end: e, share: share(x), supplemental: x.supplemental, total: x.total, unit: x.unit, tag: x.tag });
  }
  if (ttmEnd) {
    const fy = list.filter(year).sort((a, b) => a.end.localeCompare(b.end));
    const asYear = fy.find((p) => near(p.end, ttmEnd));
    if (asYear) out.push({ end: ttmEnd, ttm: true, share: share(asYear), supplemental: asYear.supplemental, total: asYear.total, unit: asYear.unit, tag: asYear.tag });
    else {
      const ytd = list.find((p) => !year(p) && near(p.end, ttmEnd) && fy.some((y) => near(y.end, dayBefore(p.start))));
      const lastFy = ytd && fy.find((y) => near(y.end, dayBefore(ytd.start)));
      const prior = ytd && list.find((p) => p.unit === ytd.unit && near(p.start, shiftYear(ytd.start)) && near(p.end, shiftYear(ytd.end)));
      // Same unit throughout (cash or per share), or shares of each.
      if (ytd && lastFy && prior) {
        const same = lastFy.unit === ytd.unit;
        const s = same ? lastFy.supplemental + ytd.supplemental - prior.supplemental : null;
        const t = same ? lastFy.total + ytd.total - prior.total : null;
        if (same && t > 0 && s >= 0 && s <= t) out.push({ end: ttmEnd, ttm: true, share: s / t, supplemental: s, total: t, unit: ytd.unit, tag: ytd.tag });
      }
    }
  }
  return out;
}

const shiftYear = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCFullYear(x.getUTCFullYear() - 1); return x.toISOString().slice(0, 10); };

// The latest 10-K's and 10-Q's splits ([] when neither files one).
export async function supplementalPeriods(sec, cik, sub) {
  const own = ownPeriodicFilings(sub).filter((f) => f.primaryDocument);
  const k = own.find((f) => /^10-K/.test(f.form));
  const q = own.find((f) => /^10-Q/.test(f.form) && (!k || f.filed > k.filed));
  const xmls = [];
  for (const f of [k, q].filter(Boolean)) {
    const xml = await sec.document(instanceUrl(cik, f.accession, f.primaryDocument));
    if (xml) xmls.push(xml);
  }
  return xmls.length ? supplementalFromInstance(...xmls) : [];
}

// profitInputs rows (lib/market/xbrl.js) with the supplemental share of
// each period's dividend added where the filings give it:
// supplementalShare (0–1) and supplementalUnit ("USD" or "USD/shares").
export function withSupplementalShares(inputs, periods) {
  if (!Array.isArray(inputs) || !periods?.length) return inputs;
  const annual = inputs.filter((r) => !r.ttm).map((r) => r.end);
  const ttm = inputs.find((r) => r.ttm)?.end ?? null;
  const shares = supplementalShares(periods, annual, ttm);
  return inputs.map((r) => {
    const s = shares.find((x) => !!x.ttm === !!r.ttm && x.end === r.end);
    return s ? { ...r, supplementalShare: s.share, supplementalUnit: s.unit } : r;
  });
}
