// Extracts fiscal-year, quarterly and trailing-twelve-month financials from
// an SEC companyfacts JSON file.
//
// Rules:
//   • USD values only (EPS in USD per share, share counts in shares).
//   • Only values from periodic reports (10-K, 10-Q and amendments), plus
//     recast figures from other filings listed in pipeline/recasts.json
//     (lib/market/recasts.js; such facts carry `recast: true`).
//   • Share counts and per-share figures are put on the latest basis across
//     stock splits and reverse splits (lib/market/splits.js).
//   • When the same period is reported more than once (comparatives in later
//     filings, restatements, amendments), the most recently filed value wins.
//   • A missing value stays missing (null); nothing is estimated.
//   • Every value carries its source: tag, accession number, form and filing
//     date; derived values also say how they were derived.
//
// Quarters: the SEC data has 3-month values plus year-to-date (6- and
// 9-month) and full-year values. For additive items:
//   Q1 = the 3-month value
//   Q2 = the reported 3-month value, else 6-month YTD − Q1
//   Q3 = the reported 3-month value, else 9-month YTD − 6-month YTD
//   Q4 = the reported 3-month value, else full year − (Q1 + Q2 + Q3),
//        else full year − 9-month YTD
// EPS and share counts aren't additive, so their quarters are only taken
// when reported.
//
// TTM (trailing twelve months), additive items and EPS:
//   last full year + current year-to-date − the same year-to-date a year
//   earlier; just the last full year when no quarter has been reported since.
//   The year-to-date can be any length (24 and 36 weeks at PepsiCo, four
//   months after FedEx changed its year end). When there's no full year to
//   start from (a new company, a changed year end), the 12 months are put
//   together from the periods that are reported (stitchedTtm).

import { dropFalseZeros } from "./falseZeros.js";
import { dropPartialRevenues } from "./partialRevenue.js";
import { withCapitalSpending } from "./capitalSpending.js";
import { dropNoteOnly } from "./noteOnly.js";
import { withRevenueTotals } from "./revenueTotals.js";
import { withShareholderCash } from "./shareholderCash.js";
import { withSpendingLines } from "./spendingLines.js";
import { checkDistributions, isPartnership, partnerUnits, withDistributions } from "./distributions.js";
import { adjustForSplits } from "./splits.js";
import { ownPeriodFacts } from "./dateGuard.js";
import { METRICS, DEBT_OPTIONS, SHARES_OUTSTANDING_TAGS, PERIODIC_FORMS, COST_OF_REVENUE, PRETAX_INCOME, CASH_AND_SHORT_TERM_INVESTMENTS, RESTRICTED_CASH, NONOPERATING_INCOME, CAPITAL_IMPROVEMENTS, PROPERTY_SALE_GAINS, GAINS_NET_OF_IMPAIRMENTS, CONTROL_GAINS, NET_INVESTMENT_INCOME, FFO_REPORTED, REIT_DEPRECIATION, REAL_ESTATE_IMPAIRMENTS, GOODWILL_IMPAIRMENT, LOANS_FOR_SALE_TAGS } from "./concepts.js";

const DAY_MS = 86400000;

export function toDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

export function fromDay(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

// Duration length (end − start, in days) → 3, 6, 9 or 12 months.
// Allows for 52/53-week fiscal years and 13/14-week quarters.
export function durationMonths(days) {
  if (days >= 80 && days <= 100) return 3;
  if (days >= 170 && days <= 190) return 6;
  if (days >= 260 && days <= 285) return 9;
  if (days >= 350 && days <= 380) return 12;
  return null;
}

// Is fact `a` newer than fact `b`? Later filing date wins; then the later
// accession number (filed the same day, e.g. an amendment).
export function isNewer(a, b) {
  if (!b) return true;
  if (a.filed !== b.filed) return a.filed > b.filed;
  return String(a.accn) > String(b.accn);
}

function factsFor(cf, tag, unit) {
  const [ns, name] = tag.includes(":") ? tag.split(":") : ["us-gaap", tag];
  const list = cf?.facts?.[ns]?.[name]?.units?.[unit];
  return Array.isArray(list) ? list.filter((f) => (PERIODIC_FORMS.has(f.form) || f.recast) && typeof f.val === "number") : [];
}

// Synthetic facts for a { sum, optional } tag entry: for each period where
// every `sum` tag is reported, the total of the latest-filed values, with
// the newest contributing filing as the source.
function summedFacts(cf, spec, unit) {
  const byTag = (tag) => {
    const m = new Map();
    for (const f of factsFor(cf, tag, unit)) {
      const key = `${f.start || ""}|${f.end}`;
      if (isNewer(f, m.get(key))) m.set(key, f);
    }
    return m;
  };
  const required = spec.sum.map(byTag);
  const optional = (spec.optional || []).map(byTag);
  const out = [];
  for (const [key, first] of required[0]) {
    const parts = required.map((m) => m.get(key));
    if (parts.some((f) => !f)) continue;
    const extra = optional.map((m) => m.get(key)).filter(Boolean);
    const all = [...parts, ...extra];
    const newest = all.reduce((best, f) => (isNewer(f, best) ? f : best), null);
    out.push({ ...first, val: all.reduce((t, f) => t + f.val, 0), accn: newest.accn, form: newest.form, filed: newest.filed });
  }
  return out;
}

export const tagName = (t) => (typeof t === "string" ? t : [...t.sum, ...(t.optional || [])].join("+"));

const source = (facts, extra = {}) => {
  const newest = facts.reduce((best, f) => (isNewer(f, best) ? f : best), null);
  const out = { accn: newest.accn, form: newest.form, filed: newest.filed, ...extra };
  // Set when histories of a successor and its predecessor are combined.
  if (newest.cik != null) out.cik = newest.cik;
  return out;
};

// ── One tag: annual, quarterly, year-to-date and TTM values ──────

// Predecessor and successor periods: after fresh-start accounting (a
// company leaving bankruptcy, Diebold Nixdorf on 2023-08-11) or a change of
// control accounted for as a new basis, one filing reports the year in two
// pieces (2023-01-01 to 2023-08-11 and 2023-08-12 to 2023-12-31), and
// neither is a year or a quarter, so the year would be missing. For
// additive figures, two such pieces are combined when they come from the
// same filing, the second starts the day after the first ends, neither is a
// 3-, 6-, 9- or 12-month period itself, together they span one, the filing
// doesn't report that whole period directly, and the filing's text labels
// the two "Predecessor" and "Successor" (lib/market/predecessorPeriods.js
// reads it and lists the pairs in cf.predecessorPairs; without that list
// nothing is combined). Per-share figures and share counts aren't combined
// (the share bases differ).
export const PREDECESSOR_SUCCESSOR = "predecessor + successor periods";
export const pairKey = (a, b) => `${a.accn}|${a.start}|${a.end}|${b.end}`;
export function combinedStubs(byPeriod, confirmed) {
  const stubs = [...byPeriod.values()].filter((f) => !durationMonths(toDay(f.end) - toDay(f.start)));
  const byStart = new Map();
  for (const f of stubs) byStart.set(`${f.accn}|${f.start}`, [...(byStart.get(`${f.accn}|${f.start}`) || []), f]);
  const out = [];
  for (const a of stubs) {
    for (const b of byStart.get(`${a.accn}|${fromDay(toDay(a.end) + 1)}`) || []) {
      if (!durationMonths(toDay(b.end) - toDay(a.start))) continue;
      if (byPeriod.has(`${a.start}|${b.end}`)) continue;
      if (!confirmed?.has(pairKey(a, b))) continue;
      out.push({ ...b, start: a.start, end: b.end, val: a.val + b.val, combined: [a, b] });
    }
  }
  return out;
}

// Every pair of pieces the dates alone would combine, over the additive
// figures: [{ key, accn, start, cut, next, end }], to be checked against the
// filing's text.
export function splitPairs(cf) {
  const any = { has: () => true };
  const out = new Map();
  for (const metric of METRICS) {
    if (metric.kind !== "flow" || metric.composite) continue;
    for (const entry of metric.tags) {
      const facts = typeof entry === "string" ? factsFor(cf, entry, metric.unit) : summedFacts(cf, entry, metric.unit);
      const byPeriod = new Map();
      for (const f of facts) {
        if (!f.start || !f.end) continue;
        const key = `${f.start}|${f.end}`;
        if (isNewer(f, byPeriod.get(key))) byPeriod.set(key, f);
      }
      for (const f of combinedStubs(byPeriod, any)) {
        const [a, b] = f.combined;
        const key = pairKey(a, b);
        out.set(key, { key, accn: a.accn, start: a.start, cut: a.end, next: b.start, end: b.end });
      }
    }
  }
  return [...out.values()];
}

const periodText = (f) => `${f.start} to ${f.end}`;
export const combinedLabel = (f) => `${PREDECESSOR_SUCCESSOR} (${f.combined.map(periodText).join(" and ")})`;

function durationSeries(facts, { combine = null } = {}) {
  const byPeriod = new Map();
  // Every version of each period (as first reported, then restated).
  const versions = new Map();
  for (const f of facts) {
    if (!f.start || !f.end) continue;
    // Full years only from annual reports: some companies also report
    // trailing-twelve-month figures in their 10-Qs, which aren't fiscal
    // years. Left out here, before the newest version is chosen: a 10-Q that
    // repeats an old fiscal year (Elevance's Q3 2023 repeats 2020) would
    // otherwise take the 10-K's place and leave the year empty.
    if (!f.form.startsWith("10-K") && !f.recast && durationMonths(toDay(f.end) - toDay(f.start)) === 12) continue;
    const key = `${f.start}|${f.end}`;
    if (isNewer(f, byPeriod.get(key))) byPeriod.set(key, f);
    versions.set(key, [...(versions.get(key) || []), f]);
  }
  if (combine) {
    for (const f of combinedStubs(byPeriod, combine)) {
      const key = `${f.start}|${f.end}`;
      if (isNewer(f, byPeriod.get(key))) byPeriod.set(key, f);
    }
  }
  const annual = new Map();   // end day → fact
  const direct3 = new Map();  // end day → 3-month fact
  const cumulative = new Map(); // start day → { 3|6|9|12: { e, f } }
  for (const f of byPeriod.values()) {
    const s = toDay(f.start);
    const e = toDay(f.end);
    const months = durationMonths(e - s);
    if (!months) continue;
    if (months === 12 && isNewer(f, annual.get(e))) annual.set(e, f);
    if (months === 3 && isNewer(f, direct3.get(e))) direct3.set(e, f);
    const group = cumulative.get(s) || {};
    if (!group[months] || isNewer(f, group[months].f)) group[months] = { e, f };
    cumulative.set(s, group);
  }
  return { annual, direct3, cumulative, versions, all: [...byPeriod.values()].map((f) => ({ f, s: toDay(f.start), e: toDay(f.end) })) };
}

function quarterValues(series, kind, perShareLabel = "FY EPS − 9M YTD EPS") {
  const additive = kind === "flow";
  const out = new Map(); // end day → { value, facts, derived }
  const put = (e, v) => {
    if (!v) return;
    const cur = out.get(e);
    if (!cur || (cur.derived && !v.derived)) out.set(e, v);
  };
  const reported = (f) => (f.combined ? { value: f.val, facts: f.combined, derived: combinedLabel(f) } : { value: f.val, facts: [f], derived: null });

  for (const [e, f] of series.direct3) put(e, reported(f));

  // EPS: quarters are reported as 3-month figures in 10-Qs. Q4 usually isn't
  // reported, so it's full-year EPS − 9-month YTD EPS (an approximation,
  // since share counts change during the year; marked as derived).
  if (kind === "perShare") {
    for (const group of series.cumulative.values()) {
      const c9 = group[9];
      const c12 = group[12];
      if (c12 && c9 && !series.direct3.get(c12.e)) {
        put(c12.e, { value: c12.f.val - c9.f.val, facts: [c12.f, c9.f], derived: perShareLabel });
      }
    }
    return out;
  }
  if (!additive) return out;

  for (const group of series.cumulative.values()) {
    const c3 = group[3];
    const c6 = group[6];
    const c9 = group[9];
    const c12 = group[12];
    const q = {};
    if (c3) q[1] = reported(c3.f);
    if (c6) {
      const d = series.direct3.get(c6.e);
      q[2] = d ? reported(d) : c3 ? { value: c6.f.val - c3.f.val, facts: [c6.f, c3.f], derived: "6M YTD − Q1" } : null;
    }
    if (c9) {
      const d = series.direct3.get(c9.e);
      q[3] = d ? reported(d) : c6 ? { value: c9.f.val - c6.f.val, facts: [c9.f, c6.f], derived: "9M YTD − 6M YTD" } : null;
    }
    if (c12) {
      const d = series.direct3.get(c12.e);
      if (d) q[4] = reported(d);
      else if (q[1] && q[2] && q[3]) {
        q[4] = {
          value: c12.f.val - q[1].value - q[2].value - q[3].value,
          facts: [c12.f, ...q[1].facts, ...q[2].facts, ...q[3].facts],
          derived: "FY − (Q1 + Q2 + Q3)",
        };
      } else if (c9) {
        q[4] = { value: c12.f.val - c9.f.val, facts: [c12.f, c9.f], derived: "FY − 9M YTD" };
      }
    }
    if (c3) put(c3.e, q[1]);
    if (c6) put(c6.e, q[2]);
    if (c9) put(c9.e, q[3]);
    if (c12) put(c12.e, q[4]);
  }
  return out;
}

function findGroup(cumulative, startDay, tolerance = 7) {
  for (const [s, g] of cumulative) if (Math.abs(s - startDay) <= tolerance) return g;
  return null;
}

// A year-to-date figure: from one quarter to just under a year.
const YTD_DAYS = { min: 80, max: 345 };
const isYtd = (x) => x.e - x.s >= YTD_DAYS.min && x.e - x.s <= YTD_DAYS.max;
// "9M", or "36-week" for companies that count in weeks.
function ytdLabel(days) {
  const m = durationMonths(days);
  if (m) return `${m}M`;
  return (days + 1) % 7 === 0 ? `${(days + 1) / 7}-week` : `${Math.round((days + 1) / 30.4)}M`;
}

// Whether the 10-K itself already moved to the basis of the restated
// year-to-date. It did when it restated the year before the same way:
// Occidental's 2025 10-K took chemicals out of 2025 and 2024, so last year's
// nine months must be the restated ones too (Bank of America, Coinbase and
// CrowdStrike changed how they count). When it left the year before as it
// was, the change came later and the first figure is the matching one.
//
// A year-to-date cut by much more than the year was cut again after the
// 10-K, by another deal (Honeywell: one spin-off in the 10-K, a larger one
// the next summer), and the first figure stays the closer match.
const RESTATED = 0.003;
export function yearMovedToo(series, fy, before, after) {
  const share = (from, to) => (from ? (to - from) / Math.abs(from) : 0);
  const moved = share(before.val, after.val);
  if (Math.abs(moved) < RESTATED) return false;
  const fyStart = toDay(fy.start);
  let year = 0;
  for (const list of series.versions?.values() || []) {
    const now = list.find((f) => f.accn === fy.accn);
    if (!now || Math.abs(toDay(now.end) - fyStart) > 7 || durationMonths(toDay(now.end) - toDay(now.start)) !== 12) continue;
    const first = list.filter((f) => f.filed < fy.filed).reduce((b, f) => (isNewer(f, b) ? f : b), null);
    if (first) year = share(first.val, now.val);
  }
  if (Math.abs(year) < RESTATED || Math.sign(year) !== Math.sign(moved)) return false;
  return moved > 0 || Math.abs(moved) <= 1.5 * Math.abs(year) + 0.01;
}

function ttmValue(series) {
  const ends = [...series.annual.keys()].sort((a, b) => a - b);
  if (!ends.length) return null;
  const fyEnd = ends[ends.length - 1];
  const fy = series.annual.get(fyEnd);
  const fyOnly = { e: fyEnd, value: fy.val, facts: [fy], derived: null };
  const latest = series.all
    .filter((x) => isYtd(x) && x.e > fyEnd && Math.abs(x.s - fyEnd - 1) <= 7)
    .reduce((best, x) => (!best || x.e > best.e || (x.e === best.e && isNewer(x.f, best.f)) ? x : best), null);
  if (!latest) return fyOnly;
  const days = latest.e - latest.s;
  const fyStart = toDay(fy.start);
  const prior = series.all
    .filter((x) => Math.abs(x.s - fyStart) <= 3 && Math.abs(x.e - x.s - days) <= 10 && x.e < fyEnd)
    .reduce((best, x) => (!best || Math.abs(x.e - x.s - days) < Math.abs(best.e - best.s - days) ? x : best), null);
  // Without last year's matching YTD, the last full year is the latest TTM.
  if (!prior) return fyOnly;
  // Last year's YTD on the same basis as the full year it is taken from: as
  // reported up to that 10-K, not a later restatement. Honeywell 2026: the
  // Q3 10-Q restated 9M 2025 without the spun-off Aerospace business, while
  // the 2025 10-K still includes it; subtracting the restated YTD left
  // Aerospace's nine months inside the TTM ($967M FCF against $1.52B).
  const same = (series.versions?.get(`${prior.f.start}|${prior.f.end}`) || [])
    .filter((f) => f.filed <= fy.filed)
    .reduce((best, f) => (isNewer(f, best) ? f : best), null);
  const priorFact = same && !yearMovedToo(series, fy, same, prior.f) ? same : prior.f;
  return {
    e: latest.e,
    value: fy.val + latest.f.val - priorFact.val,
    facts: [fy, latest.f, priorFact],
    derived: `FY + ${ytdLabel(days)} YTD − prior-year ${ytdLabel(days)} YTD`,
  };
}

// The 12 months to the latest year-to-date, put together from reported
// periods that add up to exactly that span. Used only when the usual rule
// can't reach the latest report: Skydance began on 2025-08-07, so its first
// year is 146 days (nine months of 2026 + August to December 2025 − August
// and September 2025); Ferguson moved its year end from July to December.
// Each period is a step from its first day to the day after its last, added
// going forward and subtracted going back; the fewest steps win.
export const STITCH_STEPS = 5;
export function stitchedTtm(series) {
  const last = series.all.filter(isYtd).reduce((best, x) => (!best || x.e > best.e || (x.e === best.e && x.s < best.s) ? x : best), null);
  if (!last) return null;
  const goal = last.e + 1 - 365;
  const steps = new Map();
  const add = (from, to, sign, f) => steps.set(from, [...(steps.get(from) || []), { to, sign, f }]);
  for (const { f, s, e } of series.all) {
    if (f.combined || e > last.e || s < last.e - 1100) continue;
    add(e + 1, s, 1, f);
    add(s, e + 1, -1, f);
  }
  let paths = [{ at: last.s, used: [{ f: last.f, sign: 1 }], seen: new Set([last.e + 1, last.s]) }];
  for (let i = 1; i <= STITCH_STEPS && paths.length; i++) {
    const next = [];
    for (const p of paths) {
      for (const { to, sign, f } of steps.get(p.at) || []) {
        if (p.seen.has(to)) continue;
        const q = { at: to, used: [...p.used, { f, sign }], seen: new Set([...p.seen, to]) };
        // One of the periods must be an odd length, the mark of a new company
        // or a changed year end. Otherwise it's a period tagged with the wrong
        // dates (L3Harris tags its 2025 sales as one quarter's).
        if (Math.abs(to - goal) <= 7) {
          if (!q.used.some((u) => !durationMonths(toDay(u.f.end) - toDay(u.f.start)))) continue;
          return {
            e: last.e, value: q.used.reduce((t, u) => t + u.sign * u.f.val, 0), facts: q.used.map((u) => u.f),
            derived: q.used.map((u, k) => `${k ? (u.sign > 0 ? " + " : " − ") : ""}${periodText(u.f)}`).join(""),
          };
        }
        next.push(q);
      }
    }
    paths = next.slice(0, 2000);
  }
  return null;
}

// Trailing EPS: the reported full-year EPS when the latest quarter ends the
// fiscal year; otherwise the sum of the last four quarters' diluted EPS
// (each kept in `parts` so it can be checked).
function epsTtmValue(series, quarters) {
  const qEnds = [...quarters.keys()].sort((a, b) => b - a);
  const fyEnds = [...series.annual.keys()].sort((a, b) => b - a);
  const latestQ = qEnds[0];
  const latestFy = fyEnds[0];
  if (latestFy !== undefined && (latestQ === undefined || latestFy >= latestQ - 3)) {
    const fy = series.annual.get(latestFy);
    return { e: latestFy, value: fy.val, facts: [fy], derived: null };
  }
  if (latestQ === undefined) return null;
  const four = [latestQ];
  for (const e of qEnds.slice(1)) {
    const gap = four[four.length - 1] - e;
    if (gap < 80) continue;
    if (gap > 100) break;
    four.push(e);
    if (four.length === 4) break;
  }
  if (four.length < 4) return ttmValue(series);
  const parts = four.slice().reverse().map((e) => ({ e, ...quarters.get(e) }));
  return {
    e: latestQ,
    value: parts.reduce((t, p) => t + p.value, 0),
    facts: parts.flatMap((p) => p.facts),
    derived: "sum of the last 4 quarters",
    parts,
  };
}

function instantSeries(facts) {
  const byDate = new Map();
  for (const f of facts) {
    if (f.start || !f.end) continue;
    const e = toDay(f.end);
    if (isNewer(f, byDate.get(e))) byDate.set(e, f);
  }
  return byDate;
}

// ── One metric across its tags ───────────────────────────────────

// Each input of a derived value, so it can be checked against its filing.
const inputsOf = (facts) => facts.map((f) => ({
  value: f.val, start: f.start ?? null, end: f.end, accn: f.accn, form: f.form, filed: f.filed,
}));

function wrap(tag, v) {
  const out = { value: v.value, tag, ...source(v.facts), derived: v.derived || null };
  if (v.parts) {
    out.parts = v.parts.map((p) => ({
      end: fromDay(p.e), value: p.value, ...source(p.facts), derived: p.derived || null,
      ...(p.derived ? { inputs: inputsOf(p.facts) } : {}),
    }));
  } else if (v.derived) {
    out.inputs = inputsOf(v.facts);
  }
  return out;
}

// Two names for the whole capital spending line that never appear for the
// same kind of period: Arista tags its years PaymentsToAcquireProductiveAssets
// and its quarters PaymentsToAcquirePropertyPlantAndEquipment. Last year's
// part must also be a sensible share of the year.
function takesTurns(y, q, t) {
  const recent = (list, year) => list.some((f) => toDay(f.end) >= t.e - 750 && (durationMonths(toDay(f.end) - toDay(f.start)) === 12) === year);
  if (recent(y.facts, false) || recent(q.facts, true)) return false;
  const [fy, , prior] = t.facts;
  const share = (toDay(prior.end) - toDay(prior.start)) / 365;
  return fy.val > 0 && prior.val >= 0.6 * share * fy.val && prior.val <= Math.min(1, 1.4 * share) * fy.val;
}

function zeroYearTtm(cf, metric) {
  let year = null;
  for (const t of ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations", "NetIncomeLoss", "ProfitLoss"]) {
    for (const f of factsFor(cf, t, "USD")) {
      if (f.start && f.form.startsWith("10-K") && durationMonths(toDay(f.end) - toDay(f.start)) === 12 && (!year || f.end > year.end)) year = f;
    }
  }
  if (!year) return null;
  const start = toDay(year.start);
  const end = toDay(year.end);
  let latest = null;
  for (const t of metric.tags.filter((x) => typeof x === "string")) {
    for (const f of factsFor(cf, t, metric.unit)) {
      if (!f.start || !f.val) continue;
      if (toDay(f.start) >= start - 7 && toDay(f.end) <= end + 7) return null;
      const x = { f, s: toDay(f.start), e: toDay(f.end) };
      if (isYtd(x) && Math.abs(x.s - end - 1) <= 7 && (!latest || x.e > latest.e || (x.e === latest.e && isNewer(f, latest.f)))) latest = { ...x, tag: t };
    }
  }
  // The latest 10-Q must be the one read, not an older quarter's.
  return latest ? { e: latest.e, tag: latest.tag, value: latest.f.val, facts: [latest.f], derived: `${ytdLabel(latest.e - latest.s)} YTD; none in the fiscal year before` } : null;
}

// How close two tags' amounts for one period must be to be the same line.
export const SWITCH_TOLERANCE = 0.005;

function metricSeries(cf, metric) {
  if (metric.composite) return debtSeries(cf);
  const annual = new Map();
  const quarters = new Map();
  const instants = new Map();
  const ttmCandidates = [];
  // The first tag with a value wins, except a zero never beats another
  // tag's real figure for revenue: Summit Midstream's 2021 10-K has
  // Revenues of $0 beside $383.5M of contract revenue for 2020.
  const take = (map, e, value) => !map.has(e) || (metric.zeroYields && map.get(e).value === 0 && value !== 0);

  metric.tags.forEach((entry, order) => {
    const tag = tagName(entry);
    const facts = typeof entry === "string" ? factsFor(cf, entry, metric.unit) : summedFacts(cf, entry, metric.unit);
    if (!facts.length) return;
    if (metric.kind === "instant") {
      for (const [e, f] of instantSeries(facts)) {
        if (!instants.has(e)) instants.set(e, wrap(tag, { value: f.val, facts: [f] }));
      }
      return;
    }
    const s = durationSeries(facts, { combine: metric.kind === "flow" ? cf?.predecessorPairs : null });
    const q = quarterValues(s, metric.kind, metric.key === "dividends_per_share" ? "FY dividends − 9M YTD dividends" : undefined);
    for (const [e, f] of s.annual) {
      if (take(annual, e, f.val)) annual.set(e, wrap(tag, f.combined ? { value: f.val, facts: f.combined, derived: combinedLabel(f) } : { value: f.val, facts: [f] }));
    }
    for (const [e, v] of q) if (take(quarters, e, v.value)) quarters.set(e, wrap(tag, v));
    if (metric.kind !== "shares") {
      const t = metric.kind === "perShare" ? epsTtmValue(s, q) : ttmValue(s);
      if (t) ttmCandidates.push({ e: t.e, order, entry: wrap(tag, t) });
      const latest = metric.kind === "flow" ? Math.max(...s.all.filter(isYtd).map((x) => x.e), -Infinity) : -Infinity;
      if (latest > (t?.e ?? -Infinity)) {
        const st = stitchedTtm(s);
        if (st) ttmCandidates.push({ e: st.e, order, entry: wrap(tag, st) });
      }
    }
  });

  // Synonym tags combined, for a TTM when the full year and the
  // year-to-date use different tags (Costco: the year as
  // PaymentsOfDividendsCommonStock, quarters as PaymentsOfDividends). The
  // full year may come from one tag; this year's and last year's
  // year-to-date must come from one tag, so what one tag holds and the
  // other doesn't (BNY's PaymentsOfDividends includes preferred dividends)
  // cancels. Ranked after every single-tag TTM ending on the same date.
  if (metric.mergeTags && metric.kind === "flow") {
    const plain = metric.tags.filter((t) => typeof t === "string");
    const isYear = (f) => durationMonths(toDay(f.end) - toDay(f.start)) === 12;
    plain.forEach((fyTag, i) => plain.forEach((ytdTag, j) => {
      if (i === j) return;
      const pool = [
        ...factsFor(cf, fyTag, metric.unit).filter((f) => f.start && isYear(f)),
        ...factsFor(cf, ytdTag, metric.unit).filter((f) => f.start && !isYear(f)),
      ];
      const t = pool.length ? ttmValue(durationSeries(pool)) : null;
      // Only when the pieces agree: nothing negative, and the full year at
      // least the part of last year subtracted from it (XRN tags a $6M line
      // in its 10-K and $41M of nine-month dividends in its 10-Qs).
      if (!t?.derived || !t.facts.every((f) => f.val >= 0) || t.facts[0].val < t.facts[2].val) return;
      // Both tags must be the same line: where the full-year tag also
      // reports last year's year-to-date, it must match (Venture Global's
      // PaymentsOfDividends includes preferred: $423M for nine months of
      // 2025 against $42M of PaymentsOfDividendsCommonStock).
      const prior = t.facts[2];
      const same = factsFor(cf, fyTag, metric.unit).filter((f) => f.start === prior.start && f.end === prior.end).reduce((b, f) => (isNewer(f, b) ? f : b), null);
      if (same && Math.abs(same.val - prior.val) > 0.02 * Math.max(Math.abs(prior.val), 1)) return;
      ttmCandidates.push({ e: t.e, order: metric.tags.length + i * plain.length + j, entry: wrap(`${fyTag}+${ytdTag}`, t) });
    }));
  }

  // Nothing paid last year: Boston Scientific bought back no shares in 2025,
  // so its 10-K has no line for them, and the 12 months are this year's
  // alone. Only when no filing gives an amount for any part of that year.
  if (metric.zeroYear) {
    const z = zeroYearTtm(cf, metric);
    if (z && !ttmCandidates.some((c) => c.e >= z.e)) ttmCandidates.push({ e: z.e, order: 0, entry: wrap(z.tag, z) });
  }

  // A tag switched between the 10-K and the 10-Q: Cummins tags its 2025 sales
  // Revenues and its 2026 quarters RevenueFromContractWithCustomer…, General
  // Dynamics its cash flow with and without "continuing operations". The two
  // are the same line only when both give the same amount wherever they give
  // the same period (last year's year-to-date, tagged one way in last year's
  // 10-Q and the other in this year's). Without that proof nothing is combined
  // (S&P Global's 2026 quarters leave out the business it spun off).
  // Ranked just after the less preferred of its two tags: Freeport's net
  // income by two tags ($3,445M) comes before profit with outside owners'
  // part in it ($5,031M).
  if (metric.switchTags && metric.kind === "flow") {
    const best = Math.max(-Infinity, ...ttmCandidates.map((t) => t.e));
    const lists = metric.tags.map((entry, order) => ({ order, tag: tagName(entry), facts: (typeof entry === "string" ? factsFor(cf, entry, metric.unit) : summedFacts(cf, entry, metric.unit)).filter((f) => f.start) })).filter((l) => l.facts.length);
    const isYear = (f) => durationMonths(toDay(f.end) - toDay(f.start)) === 12;
    for (const y of lists) {
      const years = y.facts.filter(isYear);
      if (!years.length) continue;
      for (const q of lists) {
        if (q === y) continue;
        const t = ttmValue(durationSeries([...years, ...q.facts.filter((f) => !isYear(f))]));
        if (!t?.derived || t.e < best) continue;
        // The periods both tags give, over the last two years.
        const mine = new Map(q.facts.map((f) => [`${f.start}|${f.end}`, f.val]));
        const both = y.facts.filter((f) => mine.has(`${f.start}|${f.end}`) && toDay(f.end) >= t.e - 750);
        const synonyms = metric.sameLine?.includes(y.tag) && metric.sameLine.includes(q.tag) && !both.length && takesTurns(y, q, t);
        if (!synonyms && (!both.length || !both.every((f) => Math.abs(f.val - mine.get(`${f.start}|${f.end}`)) <= SWITCH_TOLERANCE * Math.max(Math.abs(f.val), 1)))) continue;
        ttmCandidates.push({ e: t.e, order: Math.max(y.order, q.order) + 0.5, entry: wrap(`${y.tag}+${q.tag}`, t) });
      }
    }
  }

  // A total that can't be negative (dividends paid) isn't used when a sign
  // error makes it so: Crown Castle tags its 2025 dividends as −$2.08B.
  if (metric.nonNegative) for (let i = ttmCandidates.length - 1; i >= 0; i--) if (!(ttmCandidates[i].entry.value >= 0)) ttmCandidates.splice(i, 1);

  // TTM: the most recent one; ties go to the preferred tag.
  const zero = (t) => (metric.zeroYields && t.entry.value === 0 ? 1 : 0);
  ttmCandidates.sort((x, y) => y.e - x.e || zero(x) - zero(y) || x.order - y.order);
  const ttm = ttmCandidates[0] ? { e: ttmCandidates[0].e, entry: ttmCandidates[0].entry } : null;
  return { annual, quarters, instants, ttm, ttmCandidates };
}

// Debt is borrowings plus finance leases, never operating leases (their rent
// is already an operating cost, inside EBITDA and free cash flow). Finance
// leases are debt: their cost sits below EBITDA and their repayments are
// financing cash flows, so free cash flow never pays for them. Many
// companies keep them outside the debt lines FinModel reads ("other
// liabilities": Apple, Alphabet, Oracle, Microsoft's $71B of data-center
// leases, Walmart's own balance-sheet lines). When the chosen lines include
// no lease tag, the reported finance lease liability is added.
export const FINANCE_LEASE_TAGS = { total: "FinanceLeaseLiability", current: "FinanceLeaseLiabilityCurrent", noncurrent: "FinanceLeaseLiabilityNoncurrent" };
// When the company reports lease-inclusive debt lines at that date, its
// debt already holds its finance leases whichever figure was picked
// (Verizon 2025: the combined $158.15B equals its lease-inclusive lines).
const LEASE_INCLUSIVE_DEBT = ["LongTermDebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligationsCurrent", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"];
function withFinanceLeases(debt, get, e) {
  if (/CapitalLease|FinanceLease/.test(debt.tag)) return debt;
  if (LEASE_INCLUSIVE_DEBT.some((t) => get(t).get(e))) return debt;
  const total = get(FINANCE_LEASE_TAGS.total).get(e);
  const parts = [get(FINANCE_LEASE_TAGS.current).get(e), get(FINANCE_LEASE_TAGS.noncurrent).get(e)].filter(Boolean);
  const facts = total ? [total] : parts;
  const lease = facts.reduce((t, f) => t + f.val, 0);
  if (!(lease > 0)) return debt;
  const tags = total ? [FINANCE_LEASE_TAGS.total] : [FINANCE_LEASE_TAGS.current, FINANCE_LEASE_TAGS.noncurrent].filter((t) => get(t).get(e));
  const newest = facts.reduce((b, f) => (isNewer(f, b) ? f : b), null);
  const out = {
    ...debt,
    value: debt.value + lease,
    tag: `${debt.tag}+${tags.join("+")}`,
    derived: debt.derived ? `${debt.derived} + finance leases` : "debt + finance leases",
    financeLeases: lease,
  };
  if (isNewer(newest, { filed: debt.filed, accn: debt.accn })) Object.assign(out, { accn: newest.accn, form: newest.form, filed: newest.filed });
  return out;
}

// A debt total that already includes its current part: LongTermDebt is
// noncurrent plus current, so a short-term line equal to the difference is
// that current part, not more debt. T-Mobile 2025: long-term debt $86.28B =
// $81.15B noncurrent + $5.14B tagged as short-term borrowings; adding the
// $5.14B again gave $91.42B.
const TOTAL_WITH_CURRENT = new Set(["LongTermDebt", "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"]);
function insideTotal(opt, total, noncurrent, line) {
  if (opt.required.length !== 1 || !TOTAL_WITH_CURRENT.has(opt.required[0]) || !total || !noncurrent || !line) return false;
  return Math.abs(total.val - noncurrent.val - line.val) <= COMBINED_DEBT_SLACK * total.val;
}

// Total debt at one balance sheet date (ISO), with the same rules as the
// financials, or null.
export function debtAt(cf, iso) {
  return debtSeries(cf).instants.get(toDay(iso)) ?? null;
}

// Whether notes payable already hold the secured debt: they equal unsecured
// plus secured debt (Mid-America 2017: $4,502M = $3,526M + $976M).
function notesIncludeSecured(get, e) {
  const [notes, secured, unsecured] = ["NotesPayable", "SecuredDebt", "UnsecuredDebt"].map((t) => get(t).get(e)?.val);
  return notes > 0 && secured > 0 && unsecured > 0 && Math.abs(notes - secured - unsecured) <= COMBINED_DEBT_SLACK * notes;
}

// Every option that has all its required lines at a date.
const CURRENT_MATURITIES = new Set(["LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent"]);
function debtCandidates(get, e) {
  const candidates = [];
  for (const opt of DEBT_OPTIONS) {
    const req = opt.required.map((t) => get(t).get(e));
    if (req.some((f) => !f)) continue;
    const used = [...opt.required];
    const facts = [...req];
    for (const g of opt.optional) {
      const group = Array.isArray(g) ? g : g.tags;
      if (!Array.isArray(g) && g.unless.some((t) => get(t).get(e))) continue;
      const tag = group.find((t) => get(t).get(e));
      if (tag === "SecuredDebt" && notesIncludeSecured(get, e)) continue;
      // The whole debt under the current line's tag (Neogen: $774M twice).
      if (tag === "LongTermDebtAndCapitalLeaseObligationsCurrent" && opt.required[0] === "LongTermDebtNoncurrent" && Math.abs(req[0].val - get(tag).get(e).val) <= 0.01 * req[0].val) continue;
      // One line under two tags: ICE's $2,959M due within a year is both its
      // current maturities and its short-term borrowings.
      if (tag === "ShortTermBorrowings" && used.some((t, i) => CURRENT_MATURITIES.has(t) && Math.abs(facts[i].val - get(tag).get(e).val) <= 0.003 * facts[i].val)) continue;
      if (tag && !insideTotal(opt, req[0], get("LongTermDebtNoncurrent").get(e), get(tag).get(e))) { used.push(tag); facts.push(get(tag).get(e)); }
    }
    candidates.push({
      value: facts.reduce((sum, f) => sum + f.val, 0),
      tag: used.join("+"),
      ...source(facts),
      derived: used.length > 1 ? "sum of debt lines" : null,
      ...(used.length > 1 ? { parts: facts.map((f) => f.val) } : {}), // each tag's amount, for statedDebt.js
    });
  }
  return candidates;
}

function debtSeries(cf) {
  const tagSeries = new Map();
  const get = (tag) => {
    if (!tagSeries.has(tag)) tagSeries.set(tag, instantSeries(factsFor(cf, tag, "USD")));
    return tagSeries.get(tag);
  };
  const dates = new Set();
  for (const opt of DEBT_OPTIONS) for (const t of opt.required) for (const e of get(t).keys()) dates.add(e);

  const instants = new Map();
  for (const e of dates) {
    const candidates = debtCandidates(get, e);
    if (candidates.length) {
      const picked = pickDebt(candidates);
      instants.set(e, withFinanceLeases(picked.value === 0 ? zeroDebt(cf, picked, candidates, get, e) : picked, get, e));
    }
  }
  return { annual: new Map(), quarters: new Map(), instants, ttm: null };
}

// A zero debt total whose lines disagree: the chosen option adds up to zero
// while another line at the same date has debt (Halozyme 2020: long-term
// debt $0 beside $397M due within a year; Stoneridge 2024: $0 in its table of
// other debt beside $201.6M drawn on its credit facility). The other line is
// used in two cases, and only when the interest the company paid that year
// is at least 1% of it, so a zero after the debt was repaid (CSW 2025, whose
// $871.5M is what it had borrowed) stays zero:
// - one filing gives both the zero and the debt;
// - the year's own annual report gives the debt, and the zero comes from a
//   later filing that moved the line to another tag (Workhorse 2019).
// A bank's line of credit isn't used on its own: it can be what the bank may
// borrow (First Northern), and the interest it pays is on deposits.
export const ZERO_DEBT_MIN_INTEREST = 0.01;
const DEBT_ALONE = ["LongTermDebtCurrent", "DebtCurrent", "LineOfCredit", "LongTermLineOfCredit", "ShortTermBorrowings", "SecuredDebt", "LoansPayable", "NotesPayableCurrent"];
const INTEREST = ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt", "InterestAndDebtExpense", "InterestPaidNet", "InterestPaid"];
function zeroDebt(cf, zero, candidates, get, e) {
  const bank = factsFor(cf, "Deposits", "USD").some((f) => toDay(f.end) === e && f.val > 0);
  const aloneAt = (read) => DEBT_ALONE.filter((t) => !(bank && /LineOfCredit$/.test(t))).map((t) => ({ t, f: read(t).get(e) })).filter((x) => x.f?.val > 0)
    .map(({ t, f }) => ({ value: f.val, tag: t, ...source([f]), derived: null }));
  // The filings that give a figure at this date for any of an option's lines.
  const filings = (c, test) => new Set(c.tag.split("+").flatMap((t) => factsFor(cf, t, "USD")).filter((f) => !f.start && toDay(f.end) === e && test(f.val)).map((f) => f.accn));
  const zeros = filings(zero, (v) => v === 0);
  // The year's interest, else the interest of the months up to this date.
  const interest = Math.max(0, ...INTEREST.flatMap((t) => {
    const s = durationSeries(factsFor(cf, t, "USD"));
    const year = [...s.annual].filter(([end]) => Math.abs(end - e) <= 100).map(([, f]) => f.val);
    if (year.length) return year;
    return [...s.cumulative.values()].flatMap((g) => [3, 6, 9].filter((m) => g[m]?.e === e).map((m) => g[m].f.val * 12 / m));
  }));
  const paid = (c) => interest >= ZERO_DEBT_MIN_INTEREST * c.value;
  const found = [...candidates.filter((c) => c !== zero && c.value > 0), ...aloneAt(get)].find((c) => [...filings(c, (v) => v > 0)].some((a) => zeros.has(a)));
  if (found) return paid(found) ? found : zero;
  // The year's own annual report, when none of its lines is in the zero.
  const own = [...new Set([...DEBT_OPTIONS.flatMap((o) => o.required), ...DEBT_ALONE])].flatMap((t) => factsFor(cf, t, "USD"))
    .filter((f) => !f.start && toDay(f.end) === e && f.form.startsWith("10-K") && toDay(f.filed) - e <= 200).sort((a, b) => (a.filed < b.filed ? -1 : 1))[0]?.accn;
  if (!own || zeros.has(own)) return zero;
  const series = new Map();
  const ownGet = (t) => series.get(t) || series.set(t, instantSeries(factsFor(cf, t, "USD").filter((f) => f.accn === own))).get(t);
  const lines = debtCandidates(ownGet, e);
  const first = [...(lines.length ? [pickDebt(lines)] : []), ...aloneAt(ownGet)].find((c) => c.value > 0);
  return first && paid(first) ? first : zero;
}

// The first option, with two checks against the balance-sheet lines:
// - a single "long-term and short-term combined" figure is used only when the
//   lines don't add up to more. Honeywell and Walmart tag long-term debt
//   alone with it (HON 2025: $28.7B, against $34.6B with $5.9B of commercial
//   paper; WMT: $38.2B against $44.8B with $6.6B of short-term borrowings).
// - "LongTermDebt" (a footnote total) is used only when it isn't larger than
//   its noncurrent and current lines. Alphabet 2025: $49.1B, against $46.5B +
//   $2.0B on the balance sheet.
export const COMBINED_DEBT_SLACK = 0.005;
export function pickDebt(candidates) {
  let [first, ...rest] = candidates;
  if (first.tag === "DebtLongtermAndShorttermCombinedAmount" && rest.length) {
    const lines = rest[0];
    if (lines.value > first.value * (1 + COMBINED_DEBT_SLACK)) [first, ...rest] = [lines, ...rest.slice(1)];
  }
  if (first.tag.split("+")[0] === "LongTermDebt") {
    const parts = rest.find((c) => c.tag.startsWith("LongTermDebtNoncurrent+LongTermDebtCurrent"));
    if (parts && parts.value < first.value * (1 - COMBINED_DEBT_SLACK)) return parts;
  }
  return first;
}

// Items derived from two other reported items for the same period, when the
// company doesn't report the item itself. Marked as derived, with the
// formula and both inputs (value, filing), like any other derived value.
//
//   Gross profit = revenue − cost of revenue (retailers and some tech
//     companies report no gross profit subtotal)
//   Operating income = pretax income + interest expense (companies such as
//     J&J, Pfizer and Exxon report no operating income line). Not derived
//     for banks and insurers, whose interest expense is an operating cost.
//     When interest expense isn't reported: pretax income − other income and
//     expense (NonoperatingIncomeExpense, interest included).
function combine(a, b, sign, how, end) {
  if (!a || !b) return null;
  const newest = isNewer(a, b) ? a : b;
  const out = {
    value: a.value + sign * b.value,
    tag: `${a.tag}${sign < 0 ? "−" : "+"}${b.tag}`,
    accn: newest.accn, form: newest.form, filed: newest.filed,
    derived: how,
    inputs: [a, b].map((x) => ({ value: x.value, start: null, end, accn: x.accn, form: x.form, filed: x.filed })),
  };
  if (newest.cik != null) out.cik = newest.cik;
  return out;
}

//   Short-term investments = cash and short-term investments − cash (for
//     companies that report the combined line but not the investments line)
const CASH_WITH_RESTRICTED = "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents";
function deriveMissing(values, extra, { isFinancial, end }) {
  values.gross_profit ||= combine(values.revenue, extra.cost, -1, "revenue − cost of revenue", end);
  if (values.cash?.tag === CASH_WITH_RESTRICTED && extra.restricted && extra.restricted.value > 0 && extra.restricted.value < values.cash.value) {
    values.cash = combine(values.cash, extra.restricted, -1, "cash including restricted cash − restricted cash", end);
  }
  if (!values.short_term_investments && extra.cashSti && values.cash && extra.cashSti.value > values.cash.value) {
    values.short_term_investments = combine(extra.cashSti, values.cash, -1, "cash and short-term investments − cash", end);
  }
  if (!isFinancial) {
    values.operating_income ||= combine(extra.pretax, values.interest_expense, +1, "pretax income + interest expense", end);
    values.operating_income ||= combine(extra.pretax, extra.nonop, -1, "pretax income − other income and expense", end);
  }
}

// ── Fiscal labels ────────────────────────────────────────────────

// Fiscal year = the calendar year the fiscal year ends in, except years that
// end in the first week of January (52/53-week calendar years), which belong
// to the year before.
export function fiscalYearLabel(endDay) {
  const d = new Date(endDay * DAY_MS);
  const y = d.getUTCFullYear();
  return d.getUTCMonth() === 0 && d.getUTCDate() <= 7 ? y - 1 : y;
}

// The fiscal year end on or after `day`, from known annual ends or the
// company's fiscal year end month and day ("MMDD").
function fiscalYearEndFor(day, annualEnds, fyeMMDD) {
  const known = annualEnds.find((e) => e >= day - 3 && e - day <= 380);
  if (known !== undefined) return known;
  if (!fyeMMDD) return null;
  const mm = Number(fyeMMDD.slice(0, 2));
  const dd = Number(fyeMMDD.slice(2));
  const y = new Date(day * DAY_MS).getUTCFullYear();
  for (const year of [y, y + 1]) {
    const lastDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
    const cand = Date.UTC(year, mm - 1, Math.min(dd, lastDay)) / DAY_MS;
    if (cand >= day - 7) return cand;
  }
  return null;
}

// ── Dividend history ─────────────────────────────────────────────

// Dividends declared per share for the last `years` years: every fiscal
// year and every quarter (Q4 derived as full year − 9-month YTD when not
// reported), each with its source filing. Stored compactly on
// company_metrics.dividend_history, since financials keeps only 8 quarters.
export function dividendHistory(cf, { years = 10 } = {}) {
  const metric = METRICS.find((m) => m.key === "dividends_per_share");
  const s = metricSeries(cf, metric);
  const all = [...s.annual.keys(), ...s.quarters.keys()];
  if (!all.length) return null;
  const cutoff = Math.max(...all) - years * 365.25;
  const rows = (map) => [...map.entries()]
    .filter(([e, v]) => e > cutoff && Number.isFinite(v.value))
    .sort((a, b) => a[0] - b[0])
    .map(([e, v]) => ({ end: fromDay(e), value: v.value, accn: v.accn, form: v.form, filed: v.filed, tag: v.tag, ...(v.derived ? { derived: v.derived } : {}) }));
  return { annual: rows(s.annual), quarters: rows(s.quarters) };
}

// ── Whole company ────────────────────────────────────────────────

export function extractFinancials(rawCf, { fiscalYearEnd = null, years = 12, quarters = 8, isFinancial = false, latest10kFiled = null, industry = null, sic = null, ownPropertyLines = false, dateGuard = true } = {}) {
  // Share counts and per-share figures on the latest basis across stock
  // splits and reverse splits (lib/market/splits.js).
  const { cf, splits } = adjustForSplits(withSpendingLines(withCapitalSpending(dropFalseZeros(dropPartialRevenues(withRevenueTotals(withShareholderCash(withDistributions(dropNoteOnly(dateGuard ? ownPeriodFacts(rawCf) : rawCf)))), { industry, sic })), { industry, sic, ownPropertyLines }), { industry, sic }));
  const partnership = isPartnership(cf);
  const distributionsSeen = {};
  const series = Object.fromEntries(METRICS.map((m) => [m.key, metricSeries(cf, m)]));

  const flowKeys = METRICS.filter((m) => m.kind === "flow").map((m) => m.key);
  const annualEnds = [...new Set(flowKeys.flatMap((k) => [...series[k].annual.keys()]))].sort((a, b) => a - b);
  const quarterEnds = [...new Set(flowKeys.flatMap((k) => [...series[k].quarters.keys()]))].sort((a, b) => a - b);

  const cost = metricSeries(cf, COST_OF_REVENUE);
  const pretax = metricSeries(cf, PRETAX_INCOME);
  const cashSti = metricSeries(cf, CASH_AND_SHORT_TERM_INVESTMENTS);
  const restricted = metricSeries(cf, RESTRICTED_CASH);
  const nonop = metricSeries(cf, NONOPERATING_INCOME);

  const valuesAt = (e, type) => {
    const values = {};
    for (const m of METRICS) {
      const s = series[m.key];
      const v = m.kind === "instant" ? s.instants.get(e) : type === "FY" ? s.annual.get(e) : s.quarters.get(e);
      values[m.key] = v || null;
    }
    const pick = (s) => (type === "FY" ? s.annual.get(e) : s.quarters.get(e)) || null;
    deriveMissing(values, { cost: pick(cost), pretax: pick(pretax), nonop: pick(nonop), cashSti: cashSti.instants.get(e) || null, restricted: restricted.instants.get(e) || null }, { isFinancial, end: fromDay(e) });
    if (partnership) checkDistributions(values, partnerUnits(cf, fromDay(e)), distributionsSeen);
    return values;
  };

  const periods = [];
  for (const e of annualEnds.slice(-years)) {
    periods.push({ type: "FY", end: fromDay(e), fiscalYear: fiscalYearLabel(e), fiscalQuarter: null, values: valuesAt(e, "FY") });
  }
  for (const e of quarterEnds.slice(-quarters)) {
    const fyEnd = fiscalYearEndFor(e, annualEnds, fiscalYearEnd);
    const fq = fyEnd === null ? null : Math.min(4, Math.max(1, Math.round((e - (fyEnd - 364)) / 91.3)));
    periods.push({
      type: "Q", end: fromDay(e),
      fiscalYear: fyEnd === null ? null : fiscalYearLabel(fyEnd),
      fiscalQuarter: fq,
      values: valuesAt(e, "Q"),
    });
  }

  // TTM, anchored on the latest revenue or net income TTM. Other TTM values
  // are kept only when they end on the same date, so the row has one
  // period end; balance sheet items are taken at that date.
  const anchor = Math.max(...["revenue", "net_income"].map((k) => series[k].ttm?.e ?? -Infinity));
  if (Number.isFinite(anchor)) {
    const values = {};
    for (const m of METRICS) {
      const s = series[m.key];
      if (m.kind === "instant") values[m.key] = s.instants.get(anchor) || null;
      // The latest TTM, or else the preferred one ending on the anchor date.
      else values[m.key] = s.ttm && s.ttm.e === anchor ? s.ttm.entry : (s.ttmCandidates || []).find((t) => t.e === anchor)?.entry ?? null;
    }
    const atAnchor = (s) => (s.ttm && s.ttm.e === anchor ? s.ttm.entry : null);
    deriveMissing(values, { cost: atAnchor(cost), pretax: atAnchor(pretax), nonop: atAnchor(nonop), cashSti: cashSti.instants.get(anchor) || null, restricted: restricted.instants.get(anchor) || null }, { isFinancial, end: fromDay(anchor) });
    if (partnership) checkDistributions(values, partnerUnits(cf, fromDay(anchor)), distributionsSeen);
    periods.push({ type: "TTM", end: fromDay(anchor), fiscalYear: null, fiscalQuarter: null, values });
  }

  return {
    periods, splits, sharesOutstanding: latestSharesOutstanding(cf), sharesOutstanding10k: latestAnnualCoverShares(cf, { latest10kFiled }),
    balanceSheet: latestBalanceSheet(series, cashSti, restricted),
    dividendHistory: dividendHistory(cf),
    workingCapital: workingCapitalHistory(cf, series, annualEnds.slice(-years)),
    profitInputs: profitInputs(cf, annualEnds.slice(-years), Number.isFinite(anchor) ? anchor : null),
  };
}

// ── Profit measures for REITs and BDCs ───────────────────────────

// Each fiscal year's figures for the profit measures REITs and business
// development companies are judged by (lib/valuation/traits.js
// dividendsVsProfit3, ttmProfit): gains on property sales, impairment
// write-downs of real estate, net investment income, funds from operations
// as the company reports it, and depreciation from the tags the usual D&A
// figure doesn't read (REIT_DEPRECIATION), with the tag used. With
// `ttmEnd` (the TTM row's end), a last row { ttm: true } holds the same
// figures for the 12 months to then (reported FFO only when that's a
// fiscal year end). Only rows with at least one figure; always an array,
// so an empty one means "looked, none reported" (gains and impairments
// then count as none).
// Some filings tag gains and impairments with the cash flow statement's
// sign (a gain subtracted from net income shows as negative). A filing whose
// comparatives are the exact negatives of what earlier filings reported for
// the same periods is flipped back, for the given tags (Camden's 10-Q of
// 2026-11-06: nine months of 2025 as −$132.9M, reported as +$132.9M in
// 2025; its 2026 nine months, −$1,041.6M, are a gain).
export function alignSigns(cf, tags) {
  const ns = cf?.facts?.["us-gaap"];
  if (!ns) return cf;
  const out = { ...cf, facts: { ...cf.facts, "us-gaap": { ...ns } } };
  for (const tag of tags) {
    const list = ns[tag]?.units?.USD;
    if (!Array.isArray(list)) continue;
    const key = (f) => `${f.start || ""}|${f.end}`;
    const flip = new Set();
    for (const accn of new Set(list.map((f) => f.accn))) {
      const own = list.filter((f) => f.accn === accn);
      let opposite = 0, same = 0;
      for (const f of own) {
        const earlier = list.filter((g) => g.accn !== accn && key(g) === key(f) && g.filed < f.filed && g.val !== 0);
        if (!earlier.length || f.val === 0) continue;
        if (earlier.every((g) => g.val === -f.val)) opposite++;
        else if (earlier.some((g) => g.val === f.val)) same++;
      }
      if (opposite > 0 && same === 0) flip.add(accn);
    }
    if (!flip.size) continue;
    out.facts["us-gaap"][tag] = { ...ns[tag], units: { ...ns[tag].units, USD: list.map((f) => (flip.has(f.accn) ? { ...f, val: -f.val, signFlipped: true } : f)) } };
  }
  return out;
}

// A line that only appears when something happened (a property sale, a
// write-down), over the last 12 months: the fiscal year + this year's
// year-to-date − last year's. A 10-Q without the line, or without last
// year's figure for it, had none, so that piece is zero: the year's own
// gains still count (First Industrial 2026: $125.6M this year, nothing to
// compare with last year). null when none of the three pieces is reported,
// or the year's figure comes from Schedule III, which only 10-Ks have, so a
// 10-Q without it says nothing.
function eventTtm(cf, metric, fyEnd, ttmEnd) {
  const all = metric.tags.map((entry) => ({
    tag: tagName(entry),
    s: durationSeries(typeof entry === "string" ? factsFor(cf, entry, metric.unit) : summedFacts(cf, entry, metric.unit)),
  }));
  const months = Math.round((ttmEnd - fyEnd) / 30.4);
  const start = fyEnd - 365;
  const ytd = (s, from) => findGroup(s.cumulative, from, 9)?.[months]?.f ?? null;
  const first = (get) => { for (const x of all) { const f = get(x.s); if (f) return { f, tag: x.tag }; } return null; };
  const fy = first((s) => s.annual.get(fyEnd));
  if (/^SECSchedule/.test(fy?.tag || "")) return null;
  // This year's and last year's from one tag where possible.
  const both = all.find((x) => ytd(x.s, fyEnd + 1) && ytd(x.s, start + 1));
  const now = both ? { f: ytd(both.s, fyEnd + 1), tag: both.tag } : first((s) => ytd(s, fyEnd + 1));
  const before = both ? { f: ytd(both.s, start + 1), tag: both.tag } : first((s) => ytd(s, start + 1));
  if (!fy && !now && !before) return null;
  return { value: (fy?.f.val ?? 0) + (now?.f.val ?? 0) - (before?.f.val ?? 0), tag: (now || fy || before).tag };
}

export function profitInputs(rawCf, annualEnds, ttmEnd = null) {
  const cf = alignSigns(rawCf, [...PROPERTY_SALE_GAINS.tags, ...REAL_ESTATE_IMPAIRMENTS.tags].filter((t) => typeof t === "string")
    .concat(["ImpairmentOfLongLivedAssetsHeldForUse"]));
  const s = {
    gains: metricSeries(cf, PROPERTY_SALE_GAINS), impairments: metricSeries(cf, REAL_ESTATE_IMPAIRMENTS),
    nii: metricSeries(cf, NET_INVESTMENT_INCOME), ffo: metricSeries(cf, FFO_REPORTED), depreciation: metricSeries(cf, REIT_DEPRECIATION),
    improvements: metricSeries(cf, CAPITAL_IMPROVEMENTS),
  };
  const goodwill = metricSeries(cf, GOODWILL_IMPAIRMENT);
  const net = metricSeries(cf, GAINS_NET_OF_IMPAIRMENTS);
  const control = CONTROL_GAINS.map((m) => ({ m, s: metricSeries(cf, m) }));
  const lastFy = annualEnds.length ? annualEnds[annualEnds.length - 1] : null;
  // Event lines over 12 months: the usual figure, else with missing pieces as zero.
  const eventAt = (series, metric, e) => ttmAt(series, e) ?? (lastFy !== null && lastFy < e ? eventTtm(cf, metric, lastFy, e) : null);
  const ttmAt = (series, e) => (series.ttm?.e === e ? series.ttm.entry : (series.ttmCandidates || []).find((t) => t.e === e)?.entry ?? null);
  const build = (e, ttm) => {
    const row = ttm ? { end: fromDay(e), ttm: true } : { end: fromDay(e) };
    for (const [k, series] of Object.entries(s)) {
      const v = !ttm ? series.annual.get(e)
        : k === "ffo" ? series.annual.get(e)
        : k === "gains" ? eventAt(series, PROPERTY_SALE_GAINS, e)
        : k === "impairments" ? eventAt(series, REAL_ESTATE_IMPAIRMENTS, e)
        : ttmAt(series, e);
      if (v && Number.isFinite(v.value)) { row[k] = v.value; row[`${k}Tag`] = v.tag; }
    }
    // The general impairment line: goodwill taken out.
    if (row.impairmentsTag === "AssetImpairmentCharges") {
      const g = ttm ? ttmAt(goodwill, e) : goodwill.annual.get(e);
      if (g?.value > 0) row.impairments = Math.max(0, row.impairments - g.value);
    }
    // One line for gains less impairments replaces both.
    const n = ttm ? eventAt(net, GAINS_NET_OF_IMPAIRMENTS, e) : net.annual.get(e);
    if (n && Number.isFinite(n.value) && n.value !== 0) {
      row.gains = n.value; row.gainsTag = n.tag;
      delete row.impairments; delete row.impairmentsTag;
    }
    for (const { m, s: series } of control) {
      const v = ttm ? eventAt(series, m, e) : series.annual.get(e);
      if (v && Number.isFinite(v.value) && v.value !== 0) {
        row.gains = (row.gains ?? 0) + v.value;
        row.gainsTag = row.gainsTag ? `${row.gainsTag}+${v.tag}` : v.tag;
      }
    }
    return Object.keys(row).length > (ttm ? 2 : 1) ? row : null;
  };
  // The largest yearly loans-held-for-sale flow (made, bought or sold) and
  // total assets at the year end, for the mortgage-originator test.
  const loanFlows = LOANS_FOR_SALE_TAGS.flatMap((tag) => factsFor(cf, tag, "USD")).filter((f) => f.start && durationMonths(toDay(f.end) - toDay(f.start)) === 12);
  const assets = factsFor(cf, "Assets", "USD");
  const near = (a, e) => Math.abs(toDay(a) - e) <= 20;
  const withLoans = (row, e) => {
    const flows = loanFlows.filter((f) => near(f.end, e));
    if (!flows.length) return row;
    const a = assets.filter((f) => near(f.end, e)).sort((x, y) => String(y.filed).localeCompare(String(x.filed)))[0];
    return { ...(row || { end: fromDay(e) }), loansForSale: Math.max(...flows.map((f) => Math.abs(f.val))), totalAssets: a?.val ?? null };
  };
  const out = annualEnds.map((e) => withLoans(build(e, false), e)).filter(Boolean);
  const t = ttmEnd === null ? null : build(ttmEnd, true);
  if (t) out.push(t);
  return out;
}

// ── Working capital ──────────────────────────────────────────────

// Non-cash working capital at each fiscal year end, from the 10-K balance
// sheet: current assets without cash and short-term investments, minus
// current liabilities without debt due within a year and dividends
// declared but unpaid (those are financing, not day-to-day operations).
// The DCF uses how it changed against sales (lib/valuation/assumptions.js).
// Each year: { end, revenue, nwc, parts }. Years missing current assets or
// liabilities (banks, insurers and most REITs don't split their balance
// sheet into current and non-current) are left out.
const WC_INSTANT = (cf, tag) => instantSeries(factsFor(cf, tag, "USD"));
export function workingCapitalHistory(cf, series, annualEnds) {
  const ca = WC_INSTANT(cf, "AssetsCurrent");
  const cl = WC_INSTANT(cf, "LiabilitiesCurrent");
  const debtTags = ["DebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "LongTermDebtCurrent", "ShortTermBorrowings", "CommercialPaper", "OtherShortTermBorrowings", "NotesPayableCurrent", "DividendsPayableCurrent"];
  const lines = Object.fromEntries(debtTags.map((t) => [t, WC_INSTANT(cf, t)]));
  const out = [];
  for (const e of annualEnds) {
    const a = ca.get(e);
    const l = cl.get(e);
    const rev = series.revenue.annual.get(e)?.value;
    if (!a || !l || !(rev > 0)) continue;
    const v = (t) => lines[t].get(e)?.val ?? 0;
    // DebtCurrent is all of it; otherwise current maturities plus
    // short-term borrowings (commercial paper only when there's no
    // borrowings total, which usually includes it).
    const currentDebt = lines.DebtCurrent.get(e)
      ? v("DebtCurrent")
      : (lines.LongTermDebtAndCapitalLeaseObligationsCurrent.get(e) ? v("LongTermDebtAndCapitalLeaseObligationsCurrent") : v("LongTermDebtCurrent")) +
        (lines.ShortTermBorrowings.get(e) ? v("ShortTermBorrowings") : v("CommercialPaper") + v("OtherShortTermBorrowings")) +
        (lines.ShortTermBorrowings.get(e) || lines.LongTermDebtCurrent.get(e) ? 0 : v("NotesPayableCurrent"));
    const cash = series.cash.instants.get(e)?.value ?? 0;
    const sti = series.short_term_investments.instants.get(e)?.value ?? 0;
    const operatingAssets = a.val - cash - sti;
    const operatingLiabilities = l.val - currentDebt - v("DividendsPayableCurrent");
    out.push({
      end: fromDay(e), revenue: rev, nwc: operatingAssets - operatingLiabilities,
      parts: { currentAssets: a.val, cash, shortTermInvestments: sti, currentLiabilities: l.val, currentDebt, dividendsPayable: v("DividendsPayableCurrent") },
    });
  }
  return out;
}

// The most recent balance sheet (latest 10-Q or 10-K): its date and the cash,
// total debt and equity reported at that date. Valuation uses these, not
// the fiscal year-end column.
function latestBalanceSheet(series, cashSti, restricted) {
  // Total assets date it as well: PACCAR gives its cash and debt only by
  // business, and its last whole-company debt line is from 2019.
  const dates = [...series.cash.instants.keys(), ...series.total_debt.instants.keys(), ...(series.total_assets?.instants.keys() ?? [])];
  if (!dates.length) return null;
  const e = Math.max(...dates);
  const at = (k) => series[k].instants.get(e) || null;
  const values = { cash: at("cash"), short_term_investments: at("short_term_investments") };
  deriveMissing(values, { cashSti: cashSti?.instants.get(e) || null, restricted: restricted?.instants.get(e) || null }, { isFinancial: true, end: fromDay(e) });
  return {
    date: fromDay(e),
    cash: values.cash,
    short_term_investments: values.short_term_investments,
    long_term_marketable_securities: at("long_term_marketable_securities"),
    total_debt: at("total_debt"),
    total_equity: at("total_equity"),
    dividends_payable: at("dividends_payable"),
  };
}

// The cover-page share count of the latest 10-K (all classes added up, as
// reported), to check the count in use against it (lib/valuation/checks.js).
// `latest10kFiled`: the filing date of the company's latest 10-K; a cover
// count from an older 10-K is no use (companies with several share classes
// often tag theirs only per class, so the newest undimensioned one can be
// years old: Berkshire's is from 2011).
const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "10-KT", "10-KT/A"]);
export function latestAnnualCoverShares(cf, { latest10kFiled = null } = {}) {
  const facts = factsFor(cf, "dei:EntityCommonStockSharesOutstanding", "shares").filter((f) => f.end && ANNUAL_FORMS.has(f.form));
  if (!facts.length) return null;
  const newestFiled = facts.reduce((m, f) => (f.filed > m ? f.filed : m), "");
  if (latest10kFiled && newestFiled < latest10kFiled) return null;
  const newest = facts.reduce((best, f) => (isNewer(f, best) ? f : best), null);
  const same = facts.filter((f) => f.accn === newest.accn && f.end === newest.end);
  return { value: [...new Set(same.map((f) => f.val))].reduce((t, v) => t + v, 0), asOf: newest.end, accn: newest.accn };
}

// The latest public float: the market value of shares held by non-affiliates,
// from the 10-K cover page (dei:EntityPublicFloat). Used to catch share counts
// that don't match the traded security.
export function latestPublicFloat(cf) {
  const facts = factsFor(cf, "dei:EntityPublicFloat", "USD").filter((f) => f.end && f.val > 0);
  if (!facts.length) return null;
  const newest = facts.reduce((best, f) => (isNewer(f, best) ? f : best), null);
  return { value: newest.val, asOf: newest.end, accn: newest.accn };
}

// The latest shares outstanding count: the cover-page figure from the most
// recent filing. Companies with several share classes report one figure
// per class in the same filing; those are added up.
export function latestSharesOutstanding(cf) {
  for (const tag of SHARES_OUTSTANDING_TAGS) {
    // A listed company can't have no shares: a zero is a blank cover page.
    const facts = factsFor(cf, tag, "shares").filter((f) => f.end && f.val > 0);
    if (!facts.length) continue;
    const newest = facts.reduce((best, f) => (isNewer(f, best) ? f : best), null);
    const same = facts.filter((f) => f.accn === newest.accn && f.end === newest.end);
    const distinct = [...new Set(same.map((f) => f.val))];
    return {
      value: distinct.reduce((s, v) => s + v, 0),
      asOf: newest.end,
      tag: tag.replace(/^us-gaap:/, ""),
      accn: newest.accn,
      form: newest.form,
      filed: newest.filed,
      classes: distinct.length,
    };
  }
  return null;
}
