// Invested capital and return on invested capital, one definition for every
// page (Management, Moat, the DCF's terminal reinvestment, sector stats).
// Documented in docs/market-data.md; keep the two in sync.
//
// Invested capital = equity + debt (+ operating leases on the Moat page)
//                    − cash the business doesn't need to run.
//
// Only cash beyond what the business needs day to day is taken out:
//   - cash already owed to shareholders (dividends declared, not yet paid)
//     isn't the company's to invest, so it isn't spare cash either;
//   - operating cash, 2% of the year's sales, is the till money, store float
//     and bank balances a business runs on (the convention in McKinsey's
//     "Valuation", Koller, Goedhart and Wessels).
// Subtracting all cash made returns explode for cash-rich companies: Costco
// at 2026-11-22 held $23.2B of cash and investments, $13.3B of it a special
// dividend declared but unpaid, so equity + debt − all cash left $6.8B of
// capital and a 136% return.
//
// When what's left is zero or negative, a return on it is not meaningful
// (null), the same on every page.

export const OPERATING_CASH_SHARE = 0.02;

const ok = (v) => typeof v === "number" && Number.isFinite(v);

// Cash and investments beyond operating cash and cash owed to shareholders.
export function excessCash({ cashAndInvestments, revenue, owed = 0 }) {
  if (!ok(cashAndInvestments)) return null;
  const operating = ok(revenue) && revenue > 0 ? OPERATING_CASH_SHARE * revenue : 0;
  return Math.max(0, cashAndInvestments - (ok(owed) && owed > 0 ? owed : 0) - operating);
}

// { value, parts, missing } at one balance sheet date.
export function investedCapitalAt({ equity, debt, leases = 0, cashAndInvestments, revenue, owed = 0 }) {
  const excess = excessCash({ cashAndInvestments, revenue, owed });
  const parts = {
    equity, debt: ok(debt) ? debt : 0, leases: ok(leases) ? leases : 0,
    cashAndInvestments, owed: ok(owed) && owed > 0 ? owed : 0,
    operatingCash: ok(revenue) && revenue > 0 ? OPERATING_CASH_SHARE * revenue : 0, excessCash: excess,
  };
  if (!ok(equity)) return { value: null, parts, missing: "total equity" };
  if (excess === null) return { value: null, parts, missing: "cash" };
  return { value: equity + parts.debt + parts.leases - excess, parts };
}

// After-tax operating profit ÷ invested capital; null when either is
// missing or capital isn't positive.
export function returnOnCapital(nopat, capital) {
  return ok(nopat) && ok(capital) && capital > 0 ? nopat / capital : null;
}

// FinModel's headline ROIC from the last twelve months and the latest
// balance sheet (company_metrics.roic). Tax at the effective rate.
export function roicFromMetrics({ operatingIncome, netIncome, incomeTax, totalDebt, equity, cashAndInvestments, revenue, dividendsPayable }) {
  if (!ok(operatingIncome) || !ok(incomeTax) || !ok(netIncome) || !ok(totalDebt) || !ok(equity) || !ok(cashAndInvestments)) return null;
  const pretax = netIncome + incomeTax;
  if (!(pretax > 0)) return null;
  const taxRate = Math.min(1, Math.max(0, incomeTax / pretax));
  const ic = investedCapitalAt({ equity, debt: totalDebt, cashAndInvestments, revenue, owed: dividendsPayable });
  return returnOnCapital(operatingIncome * (1 - taxRate), ic.value);
}
