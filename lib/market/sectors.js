// Industry and sector groups from SEC SIC codes, and percentile statistics
// for each group.
//
// Each SIC code maps to an industry, and each industry to one of 11 broad
// sectors. Ranges are checked in order and the first match wins, so specific
// codes (e.g. 2834 pharmaceuticals) come before the broad range around them.

export const SECTORS = [
  "Energy", "Materials", "Industrials", "Consumer Discretionary", "Consumer Staples", "Health Care",
  "Financials", "Information Technology", "Communication Services", "Utilities", "Real Estate", "Other",
];

// [fromSic, toSic, industry, sector]
const SIC_RANGES = [
  [100, 999, "Agriculture", "Consumer Staples"],
  [1000, 1099, "Metals & Mining", "Materials"],
  [1200, 1299, "Coal", "Energy"],
  [1300, 1311, "Oil & Gas Exploration & Production", "Energy"],
  [1381, 1389, "Energy Equipment & Services", "Energy"],
  [1300, 1399, "Oil & Gas Exploration & Production", "Energy"],
  [1400, 1499, "Metals & Mining", "Materials"],
  [1531, 1531, "Homebuilding", "Consumer Discretionary"],
  [1500, 1799, "Construction & Engineering", "Industrials"],
  [2080, 2086, "Beverages", "Consumer Staples"],
  [2000, 2099, "Food Products", "Consumer Staples"],
  [2100, 2199, "Tobacco", "Consumer Staples"],
  [2200, 2399, "Apparel & Textiles", "Consumer Discretionary"],
  [2400, 2499, "Paper & Forest Products", "Materials"],
  [2500, 2599, "Household Durables", "Consumer Discretionary"],
  [2600, 2699, "Paper & Packaging", "Materials"],
  [2700, 2799, "Publishing & Media", "Communication Services"],
  [2833, 2836, "Pharmaceuticals & Biotechnology", "Health Care"],
  [2840, 2844, "Household & Personal Products", "Consumer Staples"],
  [2800, 2899, "Chemicals", "Materials"],
  [2900, 2999, "Oil & Gas Refining", "Energy"],
  [3000, 3099, "Chemicals", "Materials"],
  [3100, 3199, "Apparel & Textiles", "Consumer Discretionary"],
  [3200, 3299, "Building Materials", "Materials"],
  [3300, 3399, "Metals & Mining", "Materials"],
  [3400, 3499, "Industrial Machinery", "Industrials"],
  [3570, 3579, "Computer Hardware", "Information Technology"],
  [3500, 3599, "Industrial Machinery", "Industrials"],
  [3630, 3639, "Household Durables", "Consumer Discretionary"],
  [3651, 3652, "Household Durables", "Consumer Discretionary"],
  [3660, 3669, "Communications Equipment", "Information Technology"],
  [3670, 3679, "Semiconductors & Electronic Components", "Information Technology"],
  [3600, 3699, "Electrical Equipment", "Industrials"],
  [3710, 3716, "Automobiles & Parts", "Consumer Discretionary"],
  [3720, 3729, "Aerospace & Defense", "Industrials"],
  [3760, 3769, "Aerospace & Defense", "Industrials"],
  [3812, 3812, "Aerospace & Defense", "Industrials"],
  [3730, 3749, "Industrial Machinery", "Industrials"],
  [3750, 3799, "Automobiles & Parts", "Consumer Discretionary"],
  [3841, 3851, "Medical Devices & Supplies", "Health Care"],
  [3800, 3899, "Electronic Instruments", "Information Technology"],
  [3900, 3999, "Leisure Products", "Consumer Discretionary"],
  [4510, 4529, "Airlines", "Industrials"],
  [4600, 4699, "Oil & Gas Midstream", "Energy"],
  [4000, 4799, "Transportation & Logistics", "Industrials"],
  [4830, 4841, "Media & Entertainment", "Communication Services"],
  [4800, 4899, "Telecommunication Services", "Communication Services"],
  [4950, 4959, "Waste Management", "Industrials"],
  [4900, 4999, "Utilities", "Utilities"],
  [5122, 5122, "Health Care Distribution & Services", "Health Care"],
  [5140, 5149, "Food Distribution", "Consumer Staples"],
  [5000, 5199, "Distributors", "Industrials"],
  [5400, 5499, "Food & Drug Retail", "Consumer Staples"],
  [5912, 5912, "Food & Drug Retail", "Consumer Staples"],
  [5810, 5813, "Restaurants", "Consumer Discretionary"],
  [5961, 5961, "Internet & Direct Retail", "Consumer Discretionary"],
  [5200, 5999, "Retail", "Consumer Discretionary"],
  [6000, 6099, "Banks", "Financials"],
  [6100, 6199, "Consumer Finance & Lending", "Financials"],
  [6200, 6299, "Capital Markets", "Financials"],
  // Health plans (UnitedHealth, Elevance, Cigna, Humana) are health care
  // companies for peer comparison, not insurers.
  [6324, 6324, "Managed Health Care", "Health Care"],
  [6300, 6411, "Insurance", "Financials"],
  [6500, 6599, "Real Estate Services", "Real Estate"],
  [6798, 6798, "REITs", "Real Estate"],
  [6700, 6799, "Diversified Financials", "Financials"],
  [7000, 7099, "Hotels & Leisure", "Consumer Discretionary"],
  [7200, 7299, "Consumer Services", "Consumer Discretionary"],
  [7310, 7319, "Media & Entertainment", "Communication Services"],
  [7370, 7379, "Software & IT Services", "Information Technology"],
  [7300, 7399, "Business Services", "Industrials"],
  [7500, 7599, "Consumer Services", "Consumer Discretionary"],
  // Miscellaneous repair services (Team Inc: industrial inspection and repair).
  [7600, 7699, "Business Services", "Industrials"],
  [7800, 7899, "Media & Entertainment", "Communication Services"],
  [7900, 7999, "Hotels & Leisure", "Consumer Discretionary"],
  [8000, 8099, "Health Care Providers & Services", "Health Care"],
  [8200, 8299, "Consumer Services", "Consumer Discretionary"],
  [8731, 8731, "Pharmaceuticals & Biotechnology", "Health Care"],
  [8711, 8711, "Construction & Engineering", "Industrials"],
  [8000, 8999, "Business Services", "Industrials"],
];

export function classifySic(sic) {
  const n = Number(sic);
  if (!Number.isFinite(n) || n <= 0) return { industry: "Other", sector: "Other" };
  const hit = SIC_RANGES.find(([lo, hi]) => n >= lo && n <= hi);
  return hit ? { industry: hit[2], sector: hit[3] } : { industry: "Other", sector: "Other" };
}

// Banks, other lenders and insurers: EV-based multiples and ROIC don't apply.
//   6000–6199  depository institutions and other credit institutions
//   6300–6411  insurance carriers and agents, except 6324 (health plans)
export function isFinancialSic(sic) {
  const n = Number(sic);
  if (n === 6324) return false;
  return (n >= 6000 && n <= 6199) || (n >= 6300 && n <= 6411);
}

// ── Manual overrides ─────────────────────────────────────────────
// SIC codes describe what a company registered as, which can be wrong for
// peer comparison (Walmart is "variety stores", Disney "amusement parks").
// pipeline/sector-overrides.json sets the industry and sector by CIK; it
// doesn't change the is_financial flag.

// { overrides: [{ cik, ticker, industry, sector, reason }] } → Map(cik → { industry, sector })
export function loadSectorOverrides(json) {
  const map = new Map();
  for (const o of json?.overrides || []) {
    if (!SECTORS.includes(o.sector)) throw new Error(`Unknown sector "${o.sector}" for ${o.ticker} in sector-overrides.json`);
    map.set(Number(o.cik), { industry: o.industry, sector: o.sector, ticker: o.ticker });
  }
  return map;
}

export function applySectorOverride(overrides, cik, group) {
  const o = overrides.get(Number(cik));
  return o ? { ...group, industry: o.industry, sector: o.sector, overridden: true } : group;
}

// ── Group statistics ─────────────────────────────────────────────

// Metrics summarized per group. `positiveOnly`: zero or negative values are
// meaningless for that metric (a negative P/E, or EV/EBITDA on negative
// EBITDA) and are left out.
export const STAT_METRICS = {
  pe: { positiveOnly: true },
  ev_ebitda: { positiveOnly: true },
  ev_sales: { positiveOnly: true },
  gross_margin: {},
  operating_margin: {},
  net_margin: {},
  roic: {},
  revenue_growth: {},
  // Free cash flow ÷ revenue, last twelve months (the Moat page's strip).
  fcf_margin: {},
  // 5-year average return on equity (traits.roeAvg5); the long-run ROE in the
  // residual income model (justified P/B).
  roe_5y: {},
};

// Minimum companies with valid data for an industry's statistic to be used.
export const MIN_INDUSTRY_COMPANIES = 8;

// Percentile with linear interpolation between closest ranks (the same as
// Excel's PERCENTILE.INC and NumPy's default). `sorted` must be ascending.
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// Operating margin and sales growth across the peers a multiple came from:
// the 10th, 50th and 90th percentiles, so a company far outside its peers
// can be told apart (lib/valuation/fitAdjust.js). Needs at least
// MIN_PROFILE_PEERS values; rows carry the figures in r.fund or directly.
export const PROFILE_METRICS = ["operating_margin", "revenue_growth"];
export const MIN_PROFILE_PEERS = 5;
export function peerProfile(rows) {
  const out = {};
  for (const k of PROFILE_METRICS) {
    const v = (rows || []).map((r) => r?.fund?.[k] ?? r?.[k]).filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
    if (v.length >= MIN_PROFILE_PEERS) out[k] = { p10: percentile(v, 0.1), median: percentile(v, 0.5), p90: percentile(v, 0.9), n: v.length };
  }
  return Object.keys(out).length ? out : null;
}

export function validStatValue(metric, v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  return STAT_METRICS[metric]?.positiveOnly ? v > 0 : true;
}

// rows: [{ industry, sector, ...metric values }] →
// [{ level, group_name, metric, p25, median, p75, n }] for every industry and
// sector that has at least one valid value.
export function computeGroupStats(rows) {
  const buckets = new Map();
  const add = (level, name, metric, v) => {
    const key = `${level}|${name}|${metric}`;
    if (!buckets.has(key)) buckets.set(key, { level, group_name: name, metric, values: [] });
    buckets.get(key).values.push(v);
  };
  for (const r of rows) {
    for (const metric of Object.keys(STAT_METRICS)) {
      const v = r[metric];
      if (!validStatValue(metric, v)) continue;
      if (r.industry) add("industry", r.industry, metric, v);
      if (r.sector) add("sector", r.sector, metric, v);
    }
  }
  return [...buckets.values()].map(({ values, ...rest }) => {
    const sorted = values.sort((a, b) => a - b);
    return { ...rest, p25: percentile(sorted, 0.25), median: percentile(sorted, 0.5), p75: percentile(sorted, 0.75), n: sorted.length };
  });
}

// The comparison group for one company and metric: its industry when that
// industry has at least MIN_INDUSTRY_COMPANIES valid values, otherwise its
// sector.
export function resolveBenchmark(stats, { industry, sector }, metric, minN = MIN_INDUSTRY_COMPANIES) {
  const find = (level, name) => stats.find((s) => s.level === level && (s.of ?? s.group_name) === name && s.metric === metric);
  const ind = find("industry", industry);
  if (ind && ind.n >= minN) return ind;
  return find("sector", sector) || null;
}
