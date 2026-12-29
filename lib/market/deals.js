// Large acquisitions of the last two years, read from the latest 10-Q and
// 10-K themselves (XBRL facts by deal, which SEC company facts leaves out).
//
// A deal that added more than 20% to sales changes what the DCF may use:
//   growth  never includes sales that were bought. In order: this period
//           against the same period a year before with the deal in both
//           (pro forma sales in the filing), else the company's own growth
//           before the deal, capped by its industry median.
//   base    the acquired business's debt and shares are on the balance sheet
//           in full from day one, so its sales must be too: twelve months of
//           pro forma sales while fewer than twelve months are included. Without
//           pro forma sales in a filing the DCF isn't shown until then.
//   label   "Use with caution" at most, for two years (fitAdjust.js).

import { instanceUrl } from "./shareClasses.js";
import { instanceFacts } from "./xbrlInstance.js";
import { joinedName } from "./splitNames.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const DAY = 86400000;
const t = Date.parse;
const near = (a, b, days = 12) => Math.abs(t(a) - t(b)) <= days * DAY;
const yearBefore = (iso) => new Date(t(iso) - 364.5 * DAY).toISOString().slice(0, 10);

export const DEAL_YEARS = 2;
export const DEAL_SHARE = 0.2;
export const MISSING_SALES = 0.1;

const PF = "BusinessAcquisitionsProFormaRevenue";
const SINCE = "BusinessCombinationProFormaInformationRevenueOfAcquireeSinceAcquisitionDateActual";
const PRICE = /^BusinessCombinationConsiderationTransferred1?$/;
const isDealAxis = (d) => /BusinessAcquisitionAxis$/.test(d[0]);
const dealOf = (f) => f.dims.find(isDealAxis)?.[1]?.replace(/^.*:/, "") ?? null;
const usd = (f) => !f.unit || f.unit === "USD";
const only = (f) => f.dims.every((d) => isDealAxis(d) || /CounterpartyNameAxis$/.test(d[0]));

// Names that don't read well from the tag.
const NAMES = {
  BDSBusinessMember: "BD's Biosciences & Diagnostic Solutions business", IPGMember: "Interpublic (IPG)", HgAcquisitionMember: "HG Energy",
  TopBuildMember: "TopBuild", DSSmithPackagingMember: "DS Smith", SkyWaterTechnologyMember: "SkyWater Technology", CTCTriangleBVMember: "Helly Hansen", PotlatchDelticMember: "PotlatchDeltic", TwinEagleHoldingsNALLCMember: "Twin Eagle",
};

const NOT_A_NAME = /^(?:Of|And|Combination|Fair Value|Preliminary|Unsecured|Preferred|Common Stock)\b/i;

// "BerryGlobalGroupIncMember" → "Berry Global Group"
export function dealName(member) {
  if (!member) return null;
  const known = Object.keys(NAMES).find((k) => k.toLowerCase() === String(member).replace(/[^A-Za-z0-9]/g, "").toLowerCase());
  if (known) return NAMES[known];
  const s = String(member).replace(/Member$/, "").replace(/([a-z0-9.])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[._]/g, " ")
    .replace(/\b(Inc|Incorporated|Corp|Corporation|LLC|L L C|Ltd|LTD|Limited|LP|Holdco|Holdings?|Company|Acquisition|Transactions?|Agreement|Purchase|N A|Business|Merger|The)\b\.?/g, " ").replace(/\s+/g, " ").trim().replace(/^JDE Peets$/, "JDE Peet's");
  return s.length >= 2 && !NOT_A_NAME.test(s) && !/^(Series|Two|Other|Total|Business|Current|Prior|Various|Individually|A?\s?\d)/i.test(s) ? joinedName(s) : null;
}

// A name stored by an earlier run, as it should read; null for a tag that
// names a piece of the price or no company at all.
export const storedDealName = (name) => (name && !NOT_A_NAME.test(name) ? joinedName(name) : null);

// facts: instanceFacts() of the latest 10-Q and 10-K. effective: Map of deal
// member → closing date, where the filing gives one (closingDates()).
export function dealsFromFacts(facts, { effective = new Map(), since, filer = null }) {
  const deals = new Map();
  for (const f of facts) {
    if (f.dims.some((d) => /SubsequentEvent/.test(d[0]))) continue;
    if (!PRICE.test(f.tag) || !(f.val > 0) || !only(f) || !usd(f)) continue;
    const member = dealOf(f);
    // A member for the signed agreement carries the signing date (Nexstar and
    // TEGNA), and totals of several purchases aren't one deal.
    if (!member || /Agreement/.test(member) || /^(Total|Other|A?\d|Acquisitions)/.test(member)) continue;
    const exact = !f.start || (t(f.end) - t(f.start)) / DAY <= 45;
    const date = effective.get(member) ?? (exact ? f.end : null);
    const x = deals.get(member) || { member, name: dealName(member), date: null, price: 0 };
    x.price = Math.max(x.price, f.val);
    x.date ??= date;
    // Only the year is given: its end, marked as approximate.
    if (!exact && (!x.within || f.end < x.within)) x.within = f.end;
    deals.set(member, x);
  }
  for (const [member, date] of effective) if (!deals.has(member)) deals.set(member, { member, name: dealName(member), date, price: 0 });
  for (const d of deals.values()) {
    if (!d.date && d.within) { d.date = d.within; d.approx = true; }
    delete d.within;
  }
  return [...deals.values()].filter((d) => d.date && d.date >= since && !(d.name && filer && filer.toLowerCase().startsWith(d.name.toLowerCase()))).sort((a, b) => b.price - a.price);
}

// Pro forma sales by period, for the deals of the last two years: the figure
// of one deal, or of all of them when the filing has no split. A deal's own
// part (Waters: BD's $2,200M beside the combined $4,951M) loses to the larger
// figure for the period. Left out:
//   - figures of a deal older than that (Welltower's 10-K for Care UK), and
//     undivided ones for a period in which an older deal closed (Diamondback:
//     2024 with Endeavor in it);
//   - amounts not in dollars (Enbridge).
export function proFormaSales(facts, { deals = null, old = [] } = {}) {
  const by = new Map(), recent = new Set((deals || []).map((d) => d.member)), past = new Set(old.map((d) => d.member));
  for (const f of facts) {
    if (f.tag !== PF || !f.start || !(f.val > 0) || !f.dims.every(isDealAxis) || !usd(f)) continue;
    const member = dealOf(f);
    if (member && past.has(member) && !recent.has(member)) continue;
    if (!recent.has(member) && old.some((d) => d.date > f.start)) continue;
    const k = `${f.start}|${f.end}`;
    if (!(by.get(k)?.val >= f.val)) by.set(k, { start: f.start, end: f.end, val: f.val });
  }
  return [...by.values()];
}

export function closingDates(xml) {
  const out = new Map(), ctx = new Map();
  for (const m of String(xml || "").matchAll(/<(?:\w+:)?BusinessAcquisitionEffectiveDateOfAcquisition1\b[^>]*\bcontextRef="([^"]+)"[^>]*>\s*(\d{4}-\d\d-\d\d)/g)) ctx.set(m[1], m[2]);
  if (!ctx.size) return out;
  for (const m of xml.matchAll(/<(?:\w+:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?context>/g)) {
    if (!ctx.has(m[1])) continue;
    const member = m[2].match(/BusinessAcquisitionAxis"[^>]*>\s*([^<\s]+)/)?.[1];
    if (member) out.set(member.replace(/^.*:/, ""), ctx.get(m[1]));
  }
  return out;
}

// The same quarter stored under two end dates a few days apart (Waters:
// 2025-09-27 and 2025-09-30) counts once.
export function oneRowPerQuarter(rows) {
  const out = [];
  for (const r of rows.filter((x) => x.period_type === "Q" && ok(x.revenue)).sort((a, b) => (a.period_end < b.period_end ? -1 : 1))) if (!out.length || t(r.period_end) - t(out.at(-1).period_end) > 45 * DAY) out.push(r);
  return out;
}

// Reported sales over a period, from stored quarters and fiscal years.
export function reportedSales(rows, start, end) {
  const days = (t(end) - t(start)) / DAY;
  if (days > 340) return rows.find((r) => r.period_type === "FY" && near(r.period_end, end))?.revenue ?? null;
  const n = Math.round(days / 91.3);
  const q = oneRowPerQuarter(rows).filter((r) => t(r.period_end) <= t(end) + 6 * DAY && t(r.period_end) > t(start) + 40 * DAY);
  if (n >= 1 && q.length === n) return q.reduce((s, r) => s + r.revenue, 0);
  // Older quarters aren't stored: the fiscal year less the quarters after.
  const fy = rows.find((r) => r.period_type === "FY" && r.revenue > 0 && r.period_end > end && near(new Date(t(r.period_end) - 364 * DAY).toISOString(), start, 14));
  if (!fy) return null;
  const later = oneRowPerQuarter(rows).filter((r) => t(r.period_end) > t(end) + 6 * DAY && t(r.period_end) <= t(fy.period_end) + 6 * DAY);
  return later.length === 4 - n ? fy.revenue - later.reduce((s, r) => s + r.revenue, 0) : null;
}

// The deal's effect on sales and growth. rows: { period_type, period_end,
// revenue }; ttm: { end, revenue }. null when no deal passes DEAL_SHARE.
export function dealEffect({ facts, rows: stored, ttm, today, effective, filer = null }) {
  // Yearly sales far from their own four quarters are only part of the sales
  // (Blue Owl: $568M against $2.9B): no yearly figure is used then.
  const lastFy = stored.filter((r) => r.period_type === "FY" && r.revenue > 0).sort((a, b) => (a.period_end < b.period_end ? 1 : -1))[0];
  const four = lastFy ? oneRowPerQuarter(stored).filter((r) => t(r.period_end) <= t(lastFy.period_end) + 6 * DAY && t(r.period_end) > t(lastFy.period_end) - 320 * DAY) : [];
  const partOnly = four.length === 4 && Math.abs(four.reduce((x, r) => x + r.revenue, 0) / lastFy.revenue - 1) > 0.3;
  const rows = partOnly ? stored.filter((r) => r.period_type !== "FY") : stored;
  const since = new Date(t(today) - DEAL_YEARS * 365.25 * DAY).toISOString().slice(0, 10);
  const all = dealsFromFacts(facts, { effective, since: "2000-01-01", filer });
  const deals = all.filter((d) => d.date >= since);
  if (!deals.length || !(ttm?.revenue > 0)) return null;
  // A filing that gives its pro forma sales a thousand times too large
  // (International Paper's 10-K) is read at the right scale.
  const pf = proFormaSales(facts, { deals, old: all.filter((d) => d.date < since) }).map((p) => {
    const rep = reportedSales(rows, p.start, p.end);
    return rep > 0 && p.val / rep > 700 && p.val / rep < 2500 && rep > 1e8 ? { ...p, val: p.val / 1000 } : p;
  });
  const main = deals[0];
  const wide = (p) => t(p.end) - t(p.start);
  const ttmStart = new Date(t(ttm.end) - 364 * DAY).toISOString().slice(0, 10);
  const pairFor = (p) => pf.find((x) => near(x.end, yearBefore(p.end)) && near(x.start, yearBefore(p.start)));

  // How much the deal added: pro forma against reported sales in the latest
  // period that ended before closing (none of it included), else the largest
  // share of the periods that hold part of it.
  let added = null;
  const shares = pf.map((p) => ({ p, rep: reportedSales(rows, p.start, p.end) })).filter((x) => x.rep > 0).map((x) => ({ ...x.p, share: x.p.val / x.rep - 1 }));
  const clean = shares.filter((x) => x.end < main.date).sort((a, b) => (near(a.end, b.end) ? wide(b) - wide(a) : a.end < b.end ? 1 : -1))[0];
  if (clean) added = clean.share;
  else for (const x of shares) if (x.share > (added ?? 0)) added = x.share;
  // Else the deal's own sales since closing, at a yearly rate: the lowest of
  // the periods given (3M tags $900M for a year to date whose quarter is $90M).
  if (added === null) {
    for (const f of facts) {
      if (f.tag !== SINCE || !f.start || !(f.val > 0) || !f.dims.every(isDealAxis) || !usd(f) || (dealOf(f) && dealOf(f) !== main.member)) continue;
      const days = (t(f.end) - Math.max(t(f.start), t(main.date))) / DAY;
      const rest = ttm.revenue - Math.min(f.val, ttm.revenue);
      if (days < 45 || !(rest > 0)) continue;
      const yearly = (f.val * 365) / days;
      // Sales of more than twice the price paid: a wrong amount or period.
      if (main.price > 0 && yearly > 2 * main.price) continue;
      const share = yearly / rest;
      if (added === null || share < added) added = share;
    }
  }
  let how = "filing";
  if (added === null) {
    // Neither figure in the filings: the jump in quarterly sales after the
    // deal against the growth before it, only for a price worth more than a
    // fifth of the company's sales.
    const q = oneRowPerQuarter(rows).filter((r) => r.revenue > 0);
    const yoy = (r) => { const p = q.find((x) => near(x.period_end, yearBefore(r.period_end), 20)); return p ? r.revenue / p.revenue - 1 : null; };
    const after = q.find((r) => t(r.period_end) - 85 * DAY >= t(main.date));
    const before = q.filter((r) => r.period_end < main.date).at(-1);
    const a = after && yoy(after), b = before && yoy(before);
    if (ok(a) && ok(b) && main.price > DEAL_SHARE * (ttm.revenue / (1 + Math.max(0, a)))) { added = (1 + a) / (1 + b) - 1; how = "quarters"; }
  }
  if (!(added > DEAL_SHARE)) return null;

  // Growth with the deal in both years. Another recent purchase of some size
  // may be in only one of them (Talen: Freedom and Guernsey), so the rate
  // is marked and held to the industry median (lib/valuation/deals.js).
  let growth = null;
  const members = new Set(facts.filter((f) => f.tag === PF && dealOf(f) && dealOf(f) !== main.member).map(dealOf));
  const mixed = deals.some((d) => d !== main && d.price > 0.1 * main.price) || [...members].some((m) => !all.some((d) => d.member === m && (d.date < since || d.price <= 0.1 * main.price)) && dealName(m) && !(dealName(main.member) || "").startsWith(dealName(m)));
  const current = [
    ...pf.map((p) => ({ ...p, kind: "pro forma" })),
    ...pf.map((p) => ({ start: new Date(t(p.start) + 364.5 * DAY).toISOString().slice(0, 10), end: new Date(t(p.end) + 364.5 * DAY).toISOString().slice(0, 10), kind: "reported" }))
      .filter((p) => t(p.start) >= t(main.date) - 6 * DAY && t(p.end) <= t(ttm.end) + 12 * DAY).map((p) => ({ ...p, val: reportedSales(rows, p.start, p.end) })).filter((p) => p.val > 0),
  ].sort((a, b) => (near(a.end, b.end) ? wide(b) - wide(a) : a.end < b.end ? 1 : -1));
  for (const p of current) {
    const prior = pairFor(p);
    if (!prior || !(prior.val > 0)) continue;
    // A fall of over 30% or a jump of over 60% between two pro forma years is
    // more often two different bases than growth.
    const rate = p.val / prior.val - 1;
    if (rate < -0.3 || rate > 0.6) continue;
    growth = { rate, start: p.start, end: p.end, current: p.val, prior: prior.val, kind: p.kind, ...(mixed ? { mixed: true } : {}) };
    break;
  }

  // Twelve months of sales with the deal in all of them.
  let sales = null;
  const late = t(main.date) > t(ttmStart) + 10 * DAY;
  // Nearly a full year counts as one: what is missing is under a tenth of the
  // combined sales (Omnicom: 8 weeks of Interpublic).
  const missing = Math.max(0, Math.min(1, (t(main.date) - t(ttmStart)) / (364 * DAY))) * (added / (1 + added));
  const partial = missing > MISSING_SALES;
  if (late) {
    const latest = pf.filter((p) => near(p.end, ttm.end)).sort((a, b) => wide(b) - wide(a))[0];
    if (latest && wide(latest) > 340 * DAY) sales = latest.val;
    else if (latest || t(main.date) <= t(ttm.end)) {
      // The year to date, then the quarters before it.
      const fyEnd = rows.filter((r) => r.period_type === "FY" && r.period_end < ttm.end).map((r) => r.period_end).sort().at(-1);
      const ytdStart = fyEnd ? new Date(t(fyEnd) + DAY).toISOString().slice(0, 10) : null;
      const ytd = latest && ytdStart && near(latest.start, ytdStart) ? latest.val : ytdStart && t(main.date) <= t(ytdStart) + 15 * DAY ? reportedSales(rows, ytdStart, ttm.end) : null;
      const prior = ytdStart ? pf.find((x) => near(x.start, yearBefore(ytdStart)) && near(x.end, yearBefore(ttm.end))) : null;
      if (ytd > 0) {
        const fyPf = pf.find((x) => near(x.end, fyEnd) && wide(x) > 340 * DAY);
        const repPrior = prior ? reportedSales(rows, prior.start, prior.end) : null;
        const repFy = rows.find((r) => r.period_type === "FY" && r.period_end === fyEnd)?.revenue;
        if (fyPf && prior) sales = ytd + fyPf.val - prior.val;
        else if (prior && repPrior > 0 && repFy > 0) sales = ytd + (repFy - repPrior) * (prior.val / repPrior);
      }
    }
  }
  return {
    name: main.name, date: main.date, ...(main.approx ? { approx: true } : {}), price: main.price || null, others: deals.slice(1).filter((d, i, l) => d.price > 0.25 * main.price && d.name && d.name !== main.name && l.findIndex((x) => x.name === d.name) === i).map((d) => ({ name: d.name, date: d.date })).slice(0, 3),
    added, addedFrom: how, partial, growth, proFormaSales: sales && sales > ttm.revenue * 0.98 ? { value: sales, reported: ttm.revenue, end: ttm.end } : null,
  };
}

// Whether the filings are worth reading: money paid for businesses, pro forma
// sales, or a jump in quarterly sales in the last nine quarters.
export function mayHaveDeal(cf, rows, today) {
  const since = new Date(t(today) - (DEAL_YEARS + 0.3) * 365.25 * DAY).toISOString().slice(0, 10);
  const g = cf?.facts?.["us-gaap"] || {};
  const usd = (tag) => (g[tag]?.units?.USD || []).filter((f) => f.end >= since);
  if (usd(PF).length || usd(SINCE).length) return true;
  const revenue = rows.filter((r) => r.period_type === "FY" && r.revenue > 0).sort((a, b) => (a.period_end < b.period_end ? 1 : -1))[0]?.revenue;
  if (!(revenue > 0)) return false;
  for (const tag of ["PaymentsToAcquireBusinessesNetOfCashAcquired", "PaymentsToAcquireBusinessesGross", "BusinessCombinationConsiderationTransferred1"]) if (usd(tag).some((f) => f.val > 0.05 * revenue)) return true;
  const q = oneRowPerQuarter(rows).filter((r) => r.revenue > 0).reverse().slice(0, 13);
  for (const r of q.slice(0, 9)) { const p = q.find((x) => near(x.period_end, yearBefore(r.period_end), 20)); if (p && r.revenue / p.revenue > 1.2) return true; }
  return false;
}

// Reads the latest 10-Q and 10-K for a deal, only when mayHaveDeal says so.
export async function readDeal(sec, cik, sub, cf, extracted, today) {
  const rows = extracted.periods.filter((p) => p.values.revenue).map((p) => ({ period_type: p.type, period_end: p.end, revenue: p.values.revenue.value }));
  const ttm = rows.find((r) => r.period_type === "TTM");
  if (!ttm || !mayHaveDeal(cf, rows, today)) return null;
  const r = sub.filings.recent;
  const at = (re) => r.form.findIndex((f) => re.test(f));
  const ids = [...new Set([at(/^10-[KQ]$/), at(/^10-K$/)])].filter((i) => i >= 0 && r.primaryDocument[i]);
  const facts = [], effective = new Map();
  for (const i of ids) {
    const xml = await sec.document(instanceUrl(cik, r.accessionNumber[i], r.primaryDocument[i]));
    if (!xml) continue;
    facts.push(...instanceFacts(xml));
    for (const [k, v] of closingDates(xml)) if (!effective.has(k)) effective.set(k, v);
  }
  return dealEffect({ facts, rows, ttm: { end: ttm.period_end, revenue: ttm.revenue }, today, effective, filer: sub.name });
}
