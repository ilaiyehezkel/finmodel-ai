// Comparison figures for financial companies that don't lend or insure
// (Mastercard, Visa, PayPal, S&P Global, Moody's). When their industry has
// fewer than 8 companies, they were compared with the whole Financials
// sector, which is mostly banks and insurers. A bank's sales move with
// interest rates, so its growth says nothing about theirs, and the median
// jumped from 8.5% to 10.6% on 2026-12-27 only because more banks' sales
// could be read. They're compared with the sector's other companies that
// aren't banks, lenders or insurers.

import { computeGroupStats, MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { withoutHeld } from "../market/held.js";

export const NON_LENDERS = "financial companies that aren't banks, lenders or insurers";
const COLS = "cik, industry, is_financial, company_metrics(revenue_growth, gross_margin, operating_margin, net_margin, roic, fcf_ttm, revenue_ttm)";

export const comparesWithNonLenders = (co, stats) => co.sector === "Financials" && !co.is_financial
  && (stats || []).some((s) => s.level === "sector" && !(stats.find((i) => i.level === "industry" && i.metric === s.metric)?.n >= MIN_INDUSTRY_COMPANIES));

// The sector's statistics with the ones above in place of the mixed ones.
// `of` names the sector they stand in for (resolveBenchmark).
export function withNonLenders(stats, rows) {
  const flat = rows.filter((r) => !r.is_financial).map((r) => {
    const m = (Array.isArray(r.company_metrics) ? r.company_metrics[0] : r.company_metrics) || {};
    return { ...m, fcf_margin: Number.isFinite(m.fcf_ttm) && m.revenue_ttm > 0 ? m.fcf_ttm / m.revenue_ttm : null, sector: NON_LENDERS };
  });
  const own = computeGroupStats(flat).filter((s) => s.level === "sector" && s.n >= MIN_INDUSTRY_COMPANIES).map((s) => ({ ...s, of: "Financials" }));
  const have = new Set(own.map((s) => s.metric));
  return [...stats.filter((s) => !(s.level === "sector" && have.has(s.metric))), ...own];
}

export async function nonLenderStats(db, co, stats) {
  if (!comparesWithNonLenders(co, stats)) return stats;
  const { data, error } = await db.from("companies").select(COLS).eq("sector", "Financials").eq("is_financial", false).limit(1000);
  if (error) throw error;
  return withNonLenders(stats, await withoutHeld(db, data));
}
