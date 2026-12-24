// A company's industry and class where its SIC code misleads, applied when a
// company or peer is loaded and when the pipeline stores one, so a change
// here takes effect at once.
//
// Industry: pipeline/sector-overrides.json (by CIK).
//
// Class: securities firms and money managers whose balance sheet is mostly
// other people's money (customer cash, margin loans, trading positions,
// policyholders' savings). Their "debt" is raw material, so enterprise value,
// EBITDA and a sales-based cash flow forecast mean as little as for a bank,
// and they get the methods banks and insurers get. The rule, on the latest
// balance sheet: SIC 6200 or 6211 with assets of at least 5 times equity and
// 3 times a year's revenue; or SIC 6282 with a life insurer or annuity
// business of its own. Exchanges (CME, ICE) aren't in: the assets are
// clearing deposits, and the business earns fees. Nor are managers that only
// show their funds' assets (Ares, Blackstone).
// Checked against every company's stored balance sheet on 2026-12-24.

import OVERRIDES from "../../pipeline/sector-overrides.json" with { type: "json" };
import { loadSectorOverrides, applySectorOverride, isFinancialSic } from "./sectors.js";

export const BALANCE_SHEET_FIRMS = new Map([
  [886982, "GS: Goldman Sachs, assets 17 times equity"],
  [895421, "MS: Morgan Stanley, 14 times"],
  [316709, "SCHW: Charles Schwab, 10 times (owns banks)"],
  [1381197, "IBKR: Interactive Brokers, 39 times"],
  [720005, "RJF: Raymond James, 7 times (owns a bank)"],
  [720672, "SF: Stifel, 8 times (owns banks)"],
  [96223, "JEF: Jefferies, 8 times"],
  [1783879, "HOOD: Robinhood, 6 times"],
  [1592386, "VIRT: Virtu, 13 times"],
  [924805, "FRHC: Freedom Holding, 8 times (owns a bank and insurers)"],
  [913760, "SNEX: StoneX, 20 times (its revenue counts the full price of metals it trades)"],
  [2152623, "NAVI: Navient, 19 times (holds student loans)"],
  [820027, "AMP: Ameriprise, 37 times (annuities and a bank)"],
  [1404912, "KKR: 14 times (owns Global Atlantic, a life insurer)"],
  [1858681, "APO: Apollo, 31 times (owns Athene, a life insurer)"],
]);

// Shares on the cover of the latest report that nobody owns yet, taken out of
// the count while that cover is the latest one. Tesla's holds 423.7 million
// shares of its CEO's 2025 award, given back if the goals aren't met; its own
// diluted count (3,541 million) leaves them out.
// https://www.sec.gov/Archives/edgar/data/1318605/000162828026066775/tsla-20260930.htm
export const UNEARNED_SHARES = new Map([[1318605, { asOf: "2026-10-15", unearned: 423_743_904 }]]);

const INDUSTRY = loadSectorOverrides(OVERRIDES);

export const isFinancialCompany = ({ cik, sic }) => BALANCE_SHEET_FIRMS.has(Number(cik)) || isFinancialSic(sic);

// A companies row with the right industry, sector, class and share count.
export function correctClass(co) {
  if (!co) return co;
  const { industry, sector } = applySectorOverride(INDUSTRY, co.cik, { industry: co.industry, sector: co.sector });
  const is_financial = co.is_financial || BALANCE_SHEET_FIRMS.has(Number(co.cik));
  const u = UNEARNED_SHARES.get(Number(co.cik));
  const fixed = industry === co.industry && sector === co.sector && is_financial === co.is_financial ? co : { ...co, industry, sector, is_financial };
  return u && String(co.shares_as_of || "").slice(0, 10) === u.asOf && co.shares_outstanding > u.unearned ? { ...fixed, shares_outstanding: co.shares_outstanding - u.unearned } : fixed;
}
