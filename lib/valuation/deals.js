// A large acquisition of the last two years (lib/market/deals.js, stored as
// traits.deal) and what it changes in the projection methods:
//   growth  never includes sales that were bought (assumptions.js);
//   base    twelve months of sales with the acquired business in all of them;
//   label   "Use with caution" at most, naming the deal (fitAdjust.js).

import { DEAL_YEARS, storedDealName } from "../market/deals.js";
import { pct } from "./wording.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const DAY = 86400000;
const pct0 = (v) => `${Math.round(v * 100)}%`;
const when = (d) => (d.approx ? `in ${d.date.slice(0, 4)}` : `in ${month(d.date)}`);
const month = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export function activeDeal(c) {
  const stored = c?.traits?.deal;
  if (!stored?.date || !(stored.added > 0)) return null;
  const d = { ...stored, name: storedDealName(stored.name), ...(stored.others ? { others: stored.others.map((o) => ({ ...o, name: storedDealName(o.name) })) } : {}) };
  const today = Date.parse(c.priceDate ?? new Date().toISOString().slice(0, 10));
  return today - Date.parse(d.date) <= DEAL_YEARS * 365.25 * DAY ? d : null;
}

export const dealLabel = (d) => (d.name ? `its purchase of ${d.name}` : "a large acquisition") + (d.others?.some((o) => o.name) ? ` and ${d.others.filter((o) => o.name).map((o) => o.name).join(", ")}` : "");

// Sales for twelve months with the deal in all of them: the filing's pro
// forma sales, else the reported figure once at least nine tenths of the
// combined year is in it; null otherwise.
export function dealSales(c, d = activeDeal(c)) {
  if (!d) return null;
  if (ok(d.proFormaSales?.value)) return { value: d.proFormaSales.value, proForma: true, end: d.proFormaSales.end };
  return !d.partial && ok(c.m?.revenue_ttm) ? { value: c.m.revenue_ttm, proForma: false } : null;
}

// Only part of a year of the acquired sales is reported and the filing has
// no pro forma figure: the debt and shares are all there, the sales aren't.
export function dealGap(c) {
  const d = activeDeal(c);
  if (!d || !d.partial || dealSales(c, d)) return null;
  return `${cap(dealLabel(d))} closed ${when(d)}. The debt and shares used to pay for it are counted in full, but the last 12 months hold only part of a year of the sales that came with it, and the company's filings give no combined figure. This can be worked out once a full year is reported.`;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export function dealCaution(c) {
  const d = activeDeal(c);
  if (!d) return null;
  return `${cap(dealLabel(d))} closed ${when(d)} and ${d.added > 1 ? "more than doubled" : `added about ${pct0(d.added)} to`} its sales, so past growth, margins and spending say less about the combined business.`;
}

// Fiscal years that ended before the deal.
export function yearsBefore(c, d) {
  return (c.fy || []).filter((r) => ok(r.revenue) && r.revenue > 0 && r.period_end && r.period_end < d.date);
}

// Growth without bought sales: { rate, source }. industryMedian caps only
// the growth from before the deal.
export function dealGrowth(c, d, industryMedian) {
  const name = d.name || "the acquired business";
  if (ok(d.growth?.rate)) {
    const g = d.growth;
    // Another purchase may be in only one of the two years.
    if (g.mixed && ok(industryMedian) && g.rate > industryMedian) {
      return { rate: industryMedian, capped: true, source: `its industry's median: sales with ${name} counted in both years grew ${pct(g.rate)}, but that still includes other businesses it bought` };
    }
    return { rate: g.rate, capped: false, source: `sales from ${g.start} to ${g.end} against the same months a year earlier, with ${name} counted in both years (pro forma sales in the company's filing)` };
  }
  const rows = yearsBefore(c, d);
  const a = rows.at(-2), b = rows.at(-1);
  if (!a || !b) return null;
  const own = b.revenue / a.revenue - 1;
  const capped = ok(industryMedian) && own > industryMedian;
  return { rate: capped ? industryMedian : own, capped, source: `sales growth in fiscal ${b.fiscal_year}, the last year before ${name} was bought${capped ? `, held to its industry's median (its own was ${pct(own)})` : ""}` };
}
