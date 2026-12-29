// Default discount rates per company, from Aswath Damodaran's US industry
// cost of capital table (lib/valuation/damodaran/, built by
// scripts/fetch-damodaran.mjs), adjusted for the company's own debt using
// its SEC balance sheet. No Finnhub data (no prices, no market caps) is used.
//
// Steps:
//   1. Damodaran industry: the one he lists the ticker under; otherwise the
//      one mapped from our industry below. A group with fewer than 10
//      companies is too small for a stable average, so his US market average
//      is used instead.
//   2. The company's debt share, D ÷ (D + E), estimated without prices:
//      value of the business ≈ the industry's EV/EBITDA × the company's
//      EBITDA (SEC, last twelve months); equity ≈ that − debt + cash.
//   3. Cost of equity: his industry beta is unlevered at the industry's debt
//      share and relevered at the company's (Hamada, 25% marginal tax), then
//      risk-free rate + beta × equity risk premium, his inputs. For lenders
//      and insurers debt is part of the business, so his cost of equity is
//      used as is.
//   4. Cost of capital (WACC): cost of equity and his industry after-tax
//      cost of debt, weighted by the company's debt share.
// With the industry's own debt share, steps 3–4 give exactly his numbers.

import { isMidstream } from "./midstream.js";
import { sellsAtMarketPrices } from "./marketPower.js";
import SNAPSHOT from "./damodaran/us-2026-01.json" with { type: "json" };
import TICKERS from "./damodaran/us-tickers-2026-01.json" with { type: "json" };

export const DAMODARAN = SNAPSHOT;
export const MIN_GROUP_FIRMS = 10;
export const RATE_BOUNDS = [0.05, 0.16];
const MAX_DEBT_SHARE = 0.8;

// Groups whose debt is part of how they make money (deposits, policy
// reserves, loans funded with borrowing), so it isn't unlevered.
export const OPERATING_DEBT_GROUPS = new Set([
  "Bank (Money Center)", "Banks (Regional)", "Brokerage & Investment Banking",
  "Financial Svcs. (Non-bank & Insurance)", "Insurance (General)", "Insurance (Life)",
  "Insurance (Prop/Cas.)", "Investments & Asset Management", "Reinsurance",
]);

// Our industry (lib/market/sectors.js) → Damodaran's closest US industry.
// Used only when he doesn't list the ticker itself.
export const INDUSTRY_MAP = {
  "Aerospace & Defense": "Aerospace/Defense",
  "Agriculture": "Farming/Agriculture",
  "Airlines": "Air Transport",
  "Apparel & Textiles": "Apparel",
  "Automobiles & Parts": "Auto Parts",
  "Banks": "Banks (Regional)",
  "Beverages": "Beverage (Soft)",
  "Building Materials": "Building Materials",
  "Business Services": "Business & Consumer Services",
  "Capital Markets": "Brokerage & Investment Banking",
  "Chemicals": "Chemical (Specialty)",
  "Coal": "Coal & Related Energy",
  "Communications Equipment": "Telecom. Equipment",
  "Computer Hardware": "Computers/Peripherals",
  "Construction & Engineering": "Engineering/Construction",
  "Consumer Finance & Lending": "Financial Svcs. (Non-bank & Insurance)",
  "Consumer Services": "Business & Consumer Services",
  "Consumer Staples Retail": "Retail (Grocery and Food)",
  "Distributors": "Retail (Distributors)",
  "Diversified Financials": "Investments & Asset Management",
  "Electrical Equipment": "Electrical Equipment",
  "Electronic Instruments": "Electronics (General)",
  "Energy Equipment & Services": "Oilfield Svcs/Equip.",
  "Financial Data & Exchanges": "Information Services",
  "Food & Drug Retail": "Retail (Grocery and Food)",
  "Food Distribution": "Food Wholesalers",
  "Food Products": "Food Processing",
  "Health Care Distribution & Services": "Healthcare Support Services",
  "Health Care Providers & Services": "Hospitals/Healthcare Facilities",
  "Homebuilding": "Homebuilding",
  "Hotels & Leisure": "Hotel/Gaming",
  "Household & Personal Products": "Household Products",
  "Household Durables": "Furn/Home Furnishings",
  "Industrial Automation": "Machinery",
  "Industrial Machinery": "Machinery",
  "Insurance": "Insurance (Prop/Cas.)",
  "Integrated Oil & Gas": "Oil/Gas (Integrated)",
  "Interactive Media & Services": "Software (Internet)",
  "Internet & Direct Retail": "Retail (Special Lines)",
  "Leisure Products": "Recreation",
  "Life Sciences Tools & Services": "Healthcare Products",
  "Managed Health Care": "Healthcare Support Services",
  "Media & Entertainment": "Entertainment",
  "Medical Devices & Supplies": "Healthcare Products",
  "Metals & Mining": "Metals & Mining",
  "Oil & Gas Exploration & Production": "Oil/Gas (Production and Exploration)",
  "Oil & Gas Midstream": "Oil/Gas Distribution",
  "Oil & Gas Refining": "Oil/Gas (Integrated)",
  "Paper & Forest Products": "Paper/Forest Products",
  "Paper & Packaging": "Packaging & Container",
  "Pharmaceuticals & Biotechnology": "Drugs (Biotechnology)",
  "Publishing & Media": "Publishing & Newspapers",
  "Real Estate Services": "Real Estate (Operations & Services)",
  "REITs": "R.E.I.T.",
  "Restaurants": "Restaurant/Dining",
  "Retail": "Retail (Special Lines)",
  "Semiconductors & Electronic Components": "Semiconductor",
  "Software & IT Services": "Software (System & Application)",
  "Telecommunication Services": "Telecom. Services",
  "Tobacco": "Tobacco",
  "Transaction & Payment Processing": "Financial Svcs. (Non-bank & Insurance)",
  "Transportation & Logistics": "Transportation",
  "Utilities": "Utility (General)",
  "Waste Management": "Environmental & Waste Services",
};

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pct1 = (v) => `${(v * 100).toFixed(1).replace(/^-(?=0\.0$)/, "")}%`;
const pct0 = (v) => `${Math.round(v * 100)}%`;

export function sourceLabel(snapshot = SNAPSHOT) {
  return `Damodaran, ${snapshot.source.label}`;
}

// Exchange operators share one group. Damodaran lists ICE, CME, NDAQ and
// MIAX under Financial Svcs. (Non-bank & Insurance); CBOE isn't in his list,
// and our industry map would put it under Brokerage & Investment Banking.
export const EXCHANGE_GROUP = "Financial Svcs. (Non-bank & Insurance)";
export const EXCHANGES = new Set(["ICE", "CME", "NDAQ", "CBOE", "MIAX"]);

// Which of Damodaran's groups a company is measured against, and why.
export function damodaranGroup({ ticker, industry, is_financial, cik, sic }, snapshot = SNAPSHOT, tickers = TICKERS.tickers) {
  if (EXCHANGES.has(ticker) && snapshot.industries[EXCHANGE_GROUP]?.firms >= MIN_GROUP_FIRMS) {
    return { name: EXCHANGE_GROUP, matchedBy: tickers[ticker] === EXCHANGE_GROUP ? "ticker" : "exchange", row: snapshot.industries[EXCHANGE_GROUP] };
  }
  if (sellsAtMarketPrices({ cik })) {
    const name = "Total Market (without financials)";
    return { name, matchedBy: "market", row: snapshot.market[name], marketPower: true };
  }
  const listed = tickers[ticker];
  // Pipelines sit under Utilities by SIC code (4922: Enterprise Products),
  // whose beta is far lower.
  const mapped = INDUSTRY_MAP[isMidstream({ cik, sic }) ? "Oil & Gas Midstream" : industry];
  const candidates = [
    listed && { name: listed, matchedBy: "ticker" },
    mapped && mapped !== listed && { name: mapped, matchedBy: "industry" },
  ].filter(Boolean);
  for (const c of candidates) {
    const row = snapshot.industries[c.name];
    if (row && row.firms >= MIN_GROUP_FIRMS) return { ...c, row };
  }
  const name = is_financial ? "Total Market" : "Total Market (without financials)";
  const small = candidates.find((c) => snapshot.industries[c.name]);
  return { name, matchedBy: "market", row: snapshot.market[name], tooSmall: small ? { name: small.name, firms: snapshot.industries[small.name].firms } : null };
}

// The company's debt ÷ (debt + equity), estimated from SEC figures and the
// group's EV/EBITDA. null when it can't be estimated (no positive EBITDA,
// no debt figure, or no multiple for the group).
export function companyDebtShare(m = {}, evEbitda) {
  const debt = m.total_debt;
  const ebitda = m.ebitda_ttm;
  if (!ok(debt) || debt < 0 || !(ebitda > 0) || !(evEbitda > 0)) return null;
  // Cash and investments, as subtracted in enterprise value (Damodaran's EV = market cap + debt − cash).
  const cash = ok(m.cash_and_investments) ? m.cash_and_investments : ok(m.cash) ? m.cash : 0;
  const equity = evEbitda * ebitda - debt + cash;
  if (!(equity > 0)) return MAX_DEBT_SHARE;
  return clamp(debt / (debt + equity), 0, MAX_DEBT_SHARE);
}

// Cost of equity and cost of capital for one company.
// c: { ticker, name, industry, is_financial, m } (m = company_metrics row).
export function discountRates(c, snapshot = SNAPSHOT, tickers = TICKERS.tickers) {
  const g = damodaranGroup(c, snapshot, tickers);
  const row = g.row;
  const t = snapshot.marginalTax;
  // Debt that is part of the business (lenders, insurers): his cost of
  // equity is used as is, without unlevering.
  const operatingDebt = OPERATING_DEBT_GROUPS.has(g.name) || (g.matchedBy === "market" && !!c.is_financial);
  const industryDebt = row.debtWeight;
  // Banks and insurers keep the group's cost of capital (DCF doesn't apply to them).
  const own = c.is_financial ? null : companyDebtShare(c.m, row.evEbitda);
  const debtShare = own ?? industryDebt;
  const debtCostAfterTax = row.costOfDebt * (1 - t);

  let beta = row.beta;
  if (!operatingDebt && own !== null) {
    const unlevered = row.beta / (1 + (1 - t) * (industryDebt / (1 - industryDebt)));
    beta = unlevered * (1 + (1 - t) * (debtShare / (1 - debtShare)));
  }
  const costOfEquityRaw = operatingDebt || own === null ? row.costOfEquity : snapshot.riskFree + beta * snapshot.equityRiskPremium;
  // A non-lender in a lending group whose own debt share is unknown: the
  // group's cost of capital is pulled down by money its lenders borrow to
  // lend out (Financial Svcs.: 73% debt, 5.0%), which says nothing about an
  // exchange or a data company. Its cost of equity is used instead, as for a
  // company with little debt.
  const lenderAverage = operatingDebt && own === null && !c.is_financial;
  const waccRaw = lenderAverage ? row.costOfEquity : own === null ? row.costOfCapital : (1 - debtShare) * costOfEquityRaw + debtShare * debtCostAfterTax;
  const costOfEquity = clamp(costOfEquityRaw, ...RATE_BOUNDS);
  const wacc = clamp(waccRaw, ...RATE_BOUNDS);
  const ctx = { own, industryDebt, operatingDebt, lenderAverage, snapshot };

  return {
    source: { ...snapshot.source, citation: sourceLabel(snapshot) },
    group: g.name, matchedBy: g.matchedBy, tooSmall: g.tooSmall ?? null, groupFirms: row.firms,
    industryCostOfEquity: row.costOfEquity, industryWacc: row.costOfCapital,
    industryDebtShare: industryDebt, debtShare: lenderAverage ? 0 : debtShare, debtShareEstimated: own !== null, operatingDebt, lenderAverage,
    beta, riskFree: snapshot.riskFree, equityRiskPremium: snapshot.equityRiskPremium, debtCostAfterTax, debtCostPreTax: row.costOfDebt,
    costOfEquity, wacc,
    clamped: { costOfEquity: costOfEquity !== costOfEquityRaw, wacc: wacc !== waccRaw },
    reasons: {
      costOfEquity: rateReason("costOfEquity", costOfEquity, costOfEquityRaw, c, g, ctx),
      wacc: rateReason("wacc", wacc, waccRaw, c, g, ctx),
    },
  };
}

// A raw rate shown next to the bounded one: two decimals when one would
// make them look the same (4.98% vs 5.0%).
const rawPct = (raw, value) => (pct1(raw) === pct1(value) ? `${(raw * 100).toFixed(2)}%` : pct1(raw));

// One plain-English sentence on where a rate came from, e.g.
// "6.3%, based on the Beverage (Soft) industry average cost of capital (Damodaran, January 2026), adjusted for KO's debt: …"
function rateReason(kind, value, raw, c, g, { own, industryDebt, operatingDebt, lenderAverage, snapshot }) {
  // A non-lender in a lending group: its WACC is built from the group's cost
  // of equity and the company's own debt, not the group's cost of capital.
  const blended = kind === "wacc" && operatingDebt && !c.is_financial;
  const what = kind === "wacc" && !blended ? "cost of capital" : "cost of equity";
  const src = sourceLabel(snapshot);
  const market = g.matchedBy === "market";
  const group = market ? "the market" : "the industry";
  const base = market
    ? `${pct1(value)}, based on the US market average ${what} (${src}), ` +
      (g.marketPower ? "because it sells most of its power at market prices, and his power group is mostly regulated utilities, whose income is steadier" : g.tooSmall ? `because his ${g.tooSmall.name} group has only ${g.tooSmall.firms} companies` : "because no matching industry was found")
    : `${pct1(value)}, based on the ${g.name} industry average ${what} (${src}${g.matchedBy === "ticker" ? `, the industry he places ${c.ticker} in` : g.matchedBy === "exchange" ? `, the industry he places the other exchange operators in` : ""})`;
  const debtText = own === null ? "" : `about ${pct0(own)} of its estimated value, against ${pct0(industryDebt)} for ${group}`;
  let adjust;
  if (c.is_financial) {
    adjust = ". Not adjusted for debt, because borrowing is part of how banks and insurers do business";
  } else if (lenderAverage) {
    adjust = kind === "wacc"
      ? `. ${c.ticker}'s debt share can't be estimated (its debt or EBITDA isn't reported, or EBITDA isn't positive), and that group's average cost of capital is pulled down by money its lenders borrow to lend out, so the cost of equity is used, as for a company with little debt`
      : ". Not adjusted for debt, because much of that group's debt is money it lends out rather than borrowing to fund the business";
  } else if (own === null) {
    adjust = ". Not adjusted for the company's debt, because its debt share can't be estimated (its debt or EBITDA isn't reported, or EBITDA isn't positive)";
  } else if (operatingDebt) {
    adjust = kind === "wacc"
      ? `, combined with its after-tax cost of debt in ${c.ticker}'s own proportions (debt ${debtText}). The group's cost of equity isn't adjusted for debt, because much of its debt is money it lends out`
      : ". Not adjusted for debt, because much of that group's debt is money it lends out rather than borrowing to fund the business";
  } else {
    adjust = `, adjusted for ${c.ticker}'s debt: ${debtText}`;
  }
  const bound = value !== raw ? ` The calculation gives ${rawPct(raw, value)}; FinModel keeps rates between 5% and 16%.` : "";
  return `${base}${adjust}.${bound}`;
}
