// Recast figures after a spin-off or a sale reported as discontinued
// operations (pipeline/recasts.json).
//
// After a company spins off a large business, its later 10-Qs and 10-K
// report the business that remains ("continuing operations"), but only for
// the periods they cover. Everything filed before keeps the old, larger
// company. Mixed together, sales seem to halve, margins and growth are
// wrong, and the last twelve months add old quarters to new ones. When the
// company publishes recast figures for earlier periods outside its XBRL
// filings (usually an 8-K with recast segment results or pro forma
// statements), they are listed in pipeline/recasts.json and used here:
//
//   1. For every tag the entry lists (values, dropOldBasis, replaceTags),
//      facts filed before `newBasisFrom` (the first periodic report on the
//      new basis) are dropped: they describe the old company.
//   2. replaceTags { A: B }: A's facts on the new basis are B's (net income
//      becomes income from continuing operations, operating cash flow the
//      continuing operations' cash flow), so the old company's results
//      don't come back through the discontinued line.
//   3. The recast values are added, each with the recast filing as its source.
//
// A metric with no recast figure for a period is then missing for it rather
// than mixed. recastYtd gives the latest year-to-date figures on the new
// basis: until the next 10-K, they're the only cash flow figures for the
// remaining business.

import { METRICS } from "./concepts.js";

export function loadRecasts(json) {
  const out = new Map();
  for (const e of json?.recasts || []) {
    if (!e.cik || !e.accn || !e.filed || !e.newBasisFrom) throw new Error(`recasts.json: ${e.ticker || "entry"} needs cik, accn, filed and newBasisFrom`);
    out.set(Number(e.cik), [...(out.get(Number(e.cik)) || []), e]);
  }
  return out;
}

const split = (tag) => (tag.includes(":") ? tag.split(":") : ["us-gaap", tag]);

// A copy of `cf` with the entry applied (see above).
export function applyRecast(cf, entry) {
  const facts = Object.fromEntries(Object.entries(cf?.facts || {}).map(([ns, tags]) => [ns, { ...tags }]));
  const touched = new Set([...Object.keys(entry.values || {}), ...(entry.dropOldBasis || []), ...Object.keys(entry.replaceTags || {})]);
  const newBasis = (f) => f.filed >= entry.newBasisFrom;
  const units = (tag) => {
    const [ns, name] = split(tag);
    return facts[ns]?.[name]?.units || {};
  };
  const setUnits = (tag, u) => {
    const [ns, name] = split(tag);
    facts[ns] ||= {};
    facts[ns][name] = { ...(facts[ns][name] || {}), units: u };
  };
  for (const tag of touched) {
    setUnits(tag, Object.fromEntries(Object.entries(units(tag)).map(([u, list]) => [u, list.filter((f) => newBasis(f) && !f.recast)])));
  }
  for (const [a, b] of Object.entries(entry.replaceTags || {})) {
    setUnits(a, Object.fromEntries(Object.entries(units(b)).map(([u, list]) => [u, list.filter(newBasis).map((f) => ({ ...f, replacedFrom: b }))])));
  }
  for (const [tag, rows] of Object.entries(entry.values || {})) {
    const u = { ...units(tag) };
    const unit = entry.units?.[tag] || "USD";
    const scale = unit === "USD" ? 1e6 : 1;
    u[unit] = [...(u[unit] || []), ...rows.map(([start, end, val, note]) => ({
      start, end, val: val * scale, accn: entry.accn, form: entry.form || "8-K", filed: entry.filed, recast: true, ...(note ? { note } : {}),
    }))];
    setUnits(tag, u);
  }
  return { ...cf, facts };
}

const DAY = 86400000;
const months = (f) => Math.round((Date.parse(f.end) - Date.parse(f.start)) / DAY / 30.4);

// The latest year-to-date figures on the new basis (from the first periodic
// report after newBasisFrom on): { start, end, months, revenue, capex,
// d_and_a, operating_cash_flow }, each from the first tag in concepts.js
// order reported for exactly that period. null without revenue.
export function recastYtd(cf, entry) {
  const pick = (key) => METRICS.find((m) => m.key === key).tags.filter((t) => typeof t === "string");
  const fact = (tags, start, end) => {
    for (const t of tags) {
      const [ns, name] = split(t);
      const list = cf?.facts?.[ns]?.[name]?.units?.USD || [];
      const f = list.filter((x) => x.start === start && x.end === end && x.filed >= entry.newBasisFrom).sort((a, b) => (a.filed < b.filed ? 1 : -1))[0];
      if (f) return f.val;
    }
    return null;
  };
  // The newest period end, then its longest year-to-date span (≤ 12 months).
  let best = null;
  for (const t of pick("revenue")) {
    const [ns, name] = split(t);
    for (const f of cf?.facts?.[ns]?.[name]?.units?.USD || []) {
      if (f.filed < entry.newBasisFrom || !f.start || f.recast) continue;
      const m = months(f);
      if (m < 3 || m > 12) continue;
      if (!best || f.end > best.end || (f.end === best.end && m > best.months)) best = { start: f.start, end: f.end, months: m };
    }
  }
  if (!best) return null;
  const out = { ...best };
  for (const key of ["revenue", "capex", "d_and_a", "operating_cash_flow"]) out[key] = fact(pick(key), best.start, best.end);
  return out.revenue > 0 ? out : null;
}
