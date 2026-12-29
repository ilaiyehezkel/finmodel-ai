// Revenue by part of the business, read from the inline XBRL tags in a 10-K
// (code only, no AI). Used to rank moat evidence by how much of the
// company's revenue it touches.
//
// A 10-K tags each revenue figure with a context: a period and, for a
// breakdown, one "dimension" (business segment, or product or service).
// We keep the latest full fiscal year, facts with exactly one dimension,
// and the company-wide total for the same year.
//
// Many filers also tag segment revenue with ConsolidationItemsAxis =
// OperatingSegmentsMember (NDAQ, SPGI). That marker is ignored; other
// consolidation members (eliminations, legal entities) are left out.
// A line inside a segment or product (a subsegment, or CME's clearing fees
// by asset class) counts as a product line.
//
// Exchanges that pay rebates to traders report "revenues less
// transaction-based expenses" as their revenue. When the filing tags that
// figure by segment, it's used instead of gross revenue: directly
// (us-gaap:RevenuesLessTransactionBasedExpenses), or as GrossProfit when the
// filing's cost of revenue is the rebates and fees passed on (NDAQ).

import { joinedName, plainText } from "../market/splitNames.js";

const GROSS = [
  "us-gaap:Revenues",
  "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
  "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax",
  "us-gaap:RevenuesNetOfInterestExpense",
];
const NET = "us-gaap:RevenuesLessTransactionBasedExpenses";
const GROSS_PROFIT = "us-gaap:GrossProfit";
const COST = ["us-gaap:CostOfGoodsAndServicesSold", "us-gaap:CostOfRevenue"];
const PASS_THROUGH = /rebate|transactionbased|brokerageclearance|section31|routingandclearance/i;
const AXES = { "us-gaap:StatementBusinessSegmentsAxis": "segment", "srt:ProductOrServiceAxis": "product" };
const SUB_AXES = new Set(["srt:SubsegmentsAxis", "us-gaap:SubsegmentsAxis", "us-gaap:DerivativeInstrumentRiskAxis"]);
const CONSOLIDATION = "srt:ConsolidationItemsAxis";
const MIN_SHARE = 0.005;

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;

// "ice:MortgageTechnologySegmentMember" → "Mortgage technology"
export function memberLabel(qname) {
  const local = String(qname).split(":").pop().replace(/Member$/, "").replace(/Segment$/, "");
  const words = local.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/\bAnd\b/g, "and").trim();
  return joinedName(words.charAt(0).toUpperCase() + words.slice(1).toLowerCase().replace(/\b(us|u s|otc|fx|etf|mbs|sofr|cds|ice|nyse|eu|uk)\b/g, (m) => m.toUpperCase().replace(" ", ".")));
}

// The company's own names for its members, from the filing's label file
// (*_lab.xml, or the .xsd when the filing keeps its labels in there): Map("cme:ClearingandtransactionfeesMember" → "Clearing and
// transaction fees").
export function parseLabels(xml) {
  const out = new Map();
  const x = String(xml || "");
  if (!x) return out;
  const locs = new Map();
  for (const m of x.matchAll(/<(?:link:)?loc\b[^>]*>/gi)) {
    const href = m[0].match(/xlink:href="[^"#]*#([^"]+)"/)?.[1];
    const label = m[0].match(/xlink:label="([^"]+)"/)?.[1];
    if (href && label) locs.set(label, href.replace("_", ":"));
  }
  const texts = new Map();
  for (const m of x.matchAll(/<(?:link:)?label\b([^>]*)>([\s\S]*?)<\/(?:link:)?label>/gi)) {
    const id = m[1].match(/xlink:label="([^"]+)"/)?.[1];
    const role = m[1].match(/xlink:role="([^"]+)"/)?.[1] || "";
    if (!id || !/\/role\/(label|terseLabel)$/.test(role)) continue;
    const text = plainText(m[2].replace(/<[^>]+>/g, "")).replace(/\s*\[Member\]\s*$/i, "").trim();
    if (!texts.has(id) || /terseLabel$/.test(role)) texts.set(id, text);
  }
  for (const m of x.matchAll(/<(?:link:)?labelArc\b[^>]*>/gi)) {
    const from = m[0].match(/xlink:from="([^"]+)"/)?.[1];
    const to = m[0].match(/xlink:to="([^"]+)"/)?.[1];
    const q = locs.get(from);
    const t = texts.get(to);
    if (q && t && !out.has(q)) out.set(q, t);
  }
  return out;
}

// A label written as one word ("MarketData") gets its spaces back; names
// spelled that way (iPhone, MedTech) keep theirs.
const niceLabel = (l) => (!l ? null : !/\s/.test(l) && /[a-z][A-Z]/.test(l) ? memberLabel(l) : l);

function contexts(html) {
  const out = new Map();
  const re = /<xbrli:context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/xbrli:context>/gi;
  for (const m of html.matchAll(re)) {
    const body = m[2];
    const dims = [...body.matchAll(/<xbrldi:explicitMember\b[^>]*dimension="([^"]+)"[^>]*>\s*([^<\s]+)\s*</gi)].map((d) => ({ axis: d[1], member: d[2] }));
    const typed = /<xbrldi:typedMember/i.test(body);
    const start = body.match(/<xbrli:startDate>\s*([\d-]+)/i)?.[1] || null;
    const end = body.match(/<xbrli:endDate>\s*([\d-]+)/i)?.[1] || null;
    out.set(m[1], { dims, typed, start, end });
  }
  return out;
}

function facts(html, names) {
  const out = [];
  const re = /<ix:nonFraction\b([^>]*)>([\s\S]*?)<\/ix:nonFraction>/gi;
  for (const m of html.matchAll(re)) {
    const attrs = m[1];
    const name = attrs.match(/\bname="([^"]+)"/)?.[1];
    if (!names.includes(name)) continue;
    const ctx = attrs.match(/\bcontextRef="([^"]+)"/)?.[1];
    const scale = Number(attrs.match(/\bscale="(-?\d+)"/)?.[1] || 0);
    const neg = /\bsign="-"/.test(attrs);
    const raw = m[2].replace(/<[^>]+>/g, "").replace(/[,\s$]/g, "");
    if (!/^\d+(\.\d+)?$/.test(raw)) continue;
    out.push({ name, ctx, value: Number(raw) * 10 ** scale * (neg ? -1 : 1) });
  }
  return out;
}

// { fiscalYearEnd, total, segments: [{ name, usd, share }], products: [...] }
// or null when the 10-K has no usable revenue tags. Shares are of the total;
// product lines can overlap (a subtotal and its parts), so they may add up
// to more than 100%.
export function segmentRevenue(html, labels = new Map()) {
  const h = String(html || "");
  if (!/<ix:nonFraction/i.test(h)) return null;
  const ctx = contexts(h);
  const all = facts(h, [...GROSS, NET, GROSS_PROFIT, ...COST]).map((f) => ({ ...f, c: ctx.get(f.ctx) }))
    .filter((f) => f.c && f.c.start && f.c.end && !f.c.typed && days(f.c.start, f.c.end) > 330)
    .map((f) => ({ ...f, dims: f.c.dims.filter((d) => !(d.axis === CONSOLIDATION && /:OperatingSegmentsMember$/.test(d.member))) }))
    .filter((f) => !f.dims.some((d) => d.axis === CONSOLIDATION));
  const revenueRows = all.filter((f) => GROSS.includes(f.name) || f.name === NET);
  if (!revenueRows.length) return null;
  const end = revenueRows.map((f) => f.c.end).sort().pop();
  const year = all.filter((f) => f.c.end === end);
  const brokenDown = (names) => year.some((f) => names.includes(f.name) && f.dims.length && kindOf(f.dims));
  const passThrough = year.some((f) => COST.includes(f.name) && f.dims.some((d) => PASS_THROUGH.test(d.member)));
  const [names, basis] = brokenDown([NET]) ? [[NET], "net"]
    : passThrough && brokenDown([GROSS_PROFIT]) ? [[GROSS_PROFIT], "net"]
      : [GROSS, "gross"];
  const rows = year.filter((f) => names.includes(f.name));
  // The total: the largest company-wide revenue figure for the year.
  const total = Math.max(0, ...rows.filter((f) => !f.dims.length).map((f) => f.value));
  if (!total) return null;
  // A segment tagged only through its subsegments (NDAQ's net revenue) is
  // their sum.
  const parts = new Map();
  for (const f of rows) {
    const k = kindOf(f.dims);
    if (!k?.parent) continue;
    const m = parts.get(k.parent) || new Map();
    m.set(k.member, Math.max(m.get(k.member) ?? -Infinity, f.value));
    parts.set(k.parent, m);
  }
  const pick = (kind) => {
    const by = new Map();
    for (const f of rows) {
      const k = kindOf(f.dims);
      if (!k || k.kind !== kind) continue;
      by.set(k.member, Math.max(by.get(k.member) ?? -Infinity, f.value));
    }
    if (kind === "segment") for (const [m, subs] of parts) if (!by.has(m)) by.set(m, [...subs.values()].reduce((t, v) => t + v, 0));
    return [...by].map(([m, usd]) => ({ name: niceLabel(labels.get(m)) || memberLabel(m), member: m, usd, share: usd / total }))
      .filter((s) => s.share >= MIN_SHARE && s.share <= 1.0001)
      .sort((a, b) => b.usd - a.usd);
  };
  const segments = pick("segment");
  const products = pick("product");
  if (!segments.length && !products.length) return null;
  return { fiscalYearEnd: end, total, basis, segments, products };
}

// What a fact's dimensions make it: a segment, a product line, or a line
// inside one (subsegment, asset class), which counts as a product line.
function kindOf(dims) {
  if (dims.length === 1 && AXES[dims[0].axis]) return { kind: AXES[dims[0].axis], member: dims[0].member };
  if (dims.length === 2) {
    const sub = dims.find((d) => SUB_AXES.has(d.axis));
    const parent = dims.find((d) => AXES[d.axis]);
    if (sub && parent) return { kind: "product", member: sub.member, parent: AXES[parent.axis] === "segment" ? parent.member : null };
  }
  return null;
}

// The breakdown as short lines for the AI ("Mortgage technology: 22% of revenue").
export function segmentLines(sr) {
  if (!sr) return [];
  const pct = (s) => `${Math.round(s.share * 100)}%`;
  const seg = sr.segments.length >= 2 ? sr.segments : [];
  return [
    ...seg.map((s) => `Segment: ${s.name}: ${pct(s)} of revenue`),
    ...sr.products.slice(0, 25).map((s) => `Product line: ${s.name}: ${pct(s)} of revenue`),
  ];
}
