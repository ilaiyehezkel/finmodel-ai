// Peer groups when a company's industry has too few companies for its own
// statistics.
//
// Normally (lib/market/sectors.js resolveBenchmark) the industry is used when
// it has at least 8 companies with valid data, and otherwise the sector. That
// fallback misleads when the industry is very different from its sector:
// payment processors placed in Financials would be compared with banks. An
// industry counts as very different when the company's own SIC code belongs
// to another sector (it was regrouped by hand in pipeline/sector-overrides.json).
// Then peers come from, in order:
//   1. a hand-picked group (peerGroups.js) that lists the company or its industry
//   2. companies with the same 4-digit SIC code
//   3. companies in the same 3-digit SIC group
// and the first with at least MIN_CUSTOM_PEERS valid values is used. If none
// has enough, the comparison methods for that metric don't fit the company.

import { classifySic, percentile, validStatValue, MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { PEER_GROUPS } from "./peerGroups.js";
import { FIT } from "./fit.js";
import { displayName } from "./companyName.js";

export const MIN_CUSTOM_PEERS = 5;
export const PEER_METRICS = ["pe", "ev_ebitda", "ev_sales"];
// Methods that compare with each peer statistic.
export const METHODS_BY_METRIC = { pe: ["pe", "forward-pe", "cycle-pe"], ev_ebitda: ["ev-ebitda"], ev_sales: ["ev-sales"] };

const SIC_NAMES = { 7389: "business services not elsewhere classified", 5331: "variety stores" };

// True when the company's SIC code maps to a different sector than the one
// it's grouped in.
export function industryUnlikeSector(c) {
  if (!c?.sic) return false;
  const own = classifySic(c.sic);
  return own.sector !== "Other" && own.sector !== c.sector;
}

export function manualGroupFor(c) {
  return PEER_GROUPS.find((g) => g.tickers.includes(c.ticker) || g.industries.includes(c.industry)) || null;
}

// Which metrics need a custom group: the industry has fewer than 8 valid
// values and is very different from its sector.
export function metricsNeedingPeers(c, stats) {
  if (!industryUnlikeSector(c)) return [];
  return PEER_METRICS.filter((metric) => {
    const ind = (stats || []).find((s) => s.level === "industry" && s.group_name === c.industry && s.metric === metric);
    return !(ind && ind.n >= MIN_INDUSTRY_COMPANIES);
  });
}

// Candidate groups in order: [{ kind, name, reason, rows: [{ ticker, name, sic, pe, ev_ebitda, ev_sales }] }]
export function candidateGroups(c, { manualRows = [], sic4Rows = [], sic3Rows = [] }) {
  const out = [];
  const manual = manualGroupFor(c);
  if (manual) out.push({ kind: "manual", name: manual.name, reason: manual.reason, rows: manualRows });
  const sicName = SIC_NAMES[c.sic] ? ` (${SIC_NAMES[c.sic]})` : "";
  out.push({
    kind: "sic4",
    name: `Companies with SIC code ${c.sic}${sicName}`,
    reason: `Its industry group has too few companies, and its sector (${c.sector}) is too different from its business, so it's compared with companies that report the same SEC industry code.`,
    rows: sic4Rows,
  });
  const lo = Math.floor(c.sic / 10) * 10;
  out.push({
    kind: "sic3",
    name: `Companies with SIC codes ${lo}–${lo + 9}`,
    reason: `Its industry group has too few companies, and its sector (${c.sector}) is too different from its business, so it's compared with companies in the closest group of SEC industry codes.`,
    rows: sic3Rows,
  });
  return out;
}

// Percentile statistic over a custom group, excluding the company itself.
export function customBenchmark(group, metric, selfTicker) {
  const peers = group.rows
    .filter((r) => r.ticker !== selfTicker && validStatValue(metric, r[metric]))
    .map((r) => ({ ticker: r.ticker, name: displayName(r.name), value: r[metric] }))
    .sort((a, b) => a.value - b.value);
  if (peers.length < MIN_CUSTOM_PEERS) return null;
  const sorted = peers.map((p) => p.value);
  return {
    level: "custom", kind: group.kind, group_name: group.name, reason: group.reason, metric,
    p25: percentile(sorted, 0.25), median: percentile(sorted, 0.5), p75: percentile(sorted, 0.75), n: peers.length, peers,
  };
}

export const NO_PEERS_REASON = "Its own industry has too few companies to compare with, its sector is too different from its business, and there's no group of at least 5 similar companies, so a peer multiple would be misleading.";

// { metric: benchmark | { none: true, reason } } for each metric that needs it.
export function resolvePeerGroups(c, stats, sources) {
  const out = {};
  const groups = candidateGroups(c, sources);
  for (const metric of metricsNeedingPeers(c, stats)) {
    let bench = null;
    for (const g of groups) {
      bench = customBenchmark(g, metric, c.ticker);
      if (bench) break;
    }
    out[metric] = bench || { none: true, reason: NO_PEERS_REASON };
  }
  return out;
}

// Comparison methods without a sensible peer group don't fit.
export function applyPeerFit(fit, peerGroups) {
  if (!fit || !peerGroups) return fit;
  const next = { ...fit };
  for (const [metric, g] of Object.entries(peerGroups)) {
    if (!g?.none) continue;
    for (const id of METHODS_BY_METRIC[metric]) {
      if (next[id]) next[id] = { label: "no", labelText: FIT.no, reason: g.reason };
    }
  }
  return next;
}
