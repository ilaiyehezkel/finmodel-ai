// Derived metrics. Every formula here is documented in docs/market-data.md;
// keep the two in sync.
//
// A metric is null whenever an input is missing or the result would be
// meaningless (e.g. a margin on zero revenue, or a P/E on negative earnings).

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const val = (period, key) => (period?.values?.[key] ? period.values[key].value : null);

// Fundamentals-based metrics, from the TTM period, the latest two fiscal
// years and the most recent balance sheet. Price-based metrics are added by
// priceMetrics() whenever prices change.
//
// Cash, debt and equity come from the most recent balance sheet (the latest
// 10-Q or 10-K), not the fiscal year-end column; `balance_sheet_date` records
// which date that was.
export function fundamentalMetrics({ ttm, fyLatest, fyPrior, balanceSheet, isFinancial }) {
  const revenue = val(ttm, "revenue");
  const grossProfit = val(ttm, "gross_profit");
  const operatingIncome = val(ttm, "operating_income");
  const netIncome = val(ttm, "net_income");
  const dAndA = val(ttm, "d_and_a");
  const ocf = val(ttm, "operating_cash_flow");
  const capex = val(ttm, "capex");
  const incomeTax = val(ttm, "income_tax");
  const bs = balanceSheet || null;
  const cash = bs ? bs.cash?.value ?? null : val(ttm, "cash");
  const sti = bs ? bs.short_term_investments?.value ?? null : val(ttm, "short_term_investments");
  const ltms = bs ? bs.long_term_marketable_securities?.value ?? null : val(ttm, "long_term_marketable_securities");
  // Cash and liquid investments: what EV and the DCF bridge subtract.
  const cashAndInvestments = ok(cash) ? cash + (ok(sti) ? sti : 0) + (ok(ltms) ? ltms : 0) : null;
  const totalDebt = bs ? bs.total_debt?.value ?? null : val(ttm, "total_debt");
  const equity = bs ? bs.total_equity?.value ?? null : val(ttm, "total_equity");
  const dividendsPayable = bs ? bs.dividends_payable?.value ?? null : val(ttm, "dividends_payable");

  const m = {
    period_end: ttm?.end ?? null,
    revenue_ttm: revenue,
    gross_profit_ttm: grossProfit,
    operating_income_ttm: operatingIncome,
    net_income_ttm: netIncome,
    eps_ttm: val(ttm, "eps_diluted"),
    dividends_per_share_ttm: val(ttm, "dividends_per_share"),
    dividends_paid_ttm: val(ttm, "dividends_paid"),
    share_repurchases_ttm: val(ttm, "share_repurchases"),
    stock_issued_ttm: val(ttm, "stock_issued"),
    ebitda_ttm: ok(operatingIncome) && ok(dAndA) ? operatingIncome + dAndA : null,
    fcf_ttm: ok(ocf) && ok(capex) ? ocf - capex : null,
    balance_sheet_date: bs ? bs.date : ttm?.end ?? null,
    cash,
    short_term_investments: sti,
    long_term_marketable_securities: ltms,
    cash_and_investments: cashAndInvestments,
    total_debt: totalDebt,
    total_equity: equity,
    // Declared, not yet paid (see concepts.js); subtracted from cash in valuation.
    dividends_payable: dividendsPayable,
    gross_margin: ok(grossProfit) && ok(revenue) && revenue > 0 ? grossProfit / revenue : null,
    operating_margin: ok(operatingIncome) && ok(revenue) && revenue > 0 ? operatingIncome / revenue : null,
    net_margin: ok(netIncome) && ok(revenue) && revenue > 0 ? netIncome / revenue : null,
    roic: null,
    revenue_growth: null,
    fy_end: fyLatest?.end ?? null,
  };

  // ROIC = NOPAT / invested capital (not meaningful for banks and insurers).
  if (!isFinancial && ok(operatingIncome) && ok(incomeTax) && ok(netIncome) && ok(totalDebt) && ok(equity) && ok(cashAndInvestments)) {
    const pretax = netIncome + incomeTax;
    const investedCapital = totalDebt + equity - cashAndInvestments;
    if (pretax > 0 && investedCapital > 0) {
      const taxRate = Math.min(1, Math.max(0, incomeTax / pretax));
      m.roic = (operatingIncome * (1 - taxRate)) / investedCapital;
    }
  }

  // Revenue growth: latest fiscal year over the one before (consecutive years only).
  const rev1 = val(fyLatest, "revenue");
  const rev0 = val(fyPrior, "revenue");
  if (ok(rev1) && ok(rev0) && rev0 > 0 && fyLatest && fyPrior) {
    const gap = (Date.parse(fyLatest.end) - Date.parse(fyPrior.end)) / 86400000;
    if (gap >= 350 && gap <= 380) m.revenue_growth = rev1 / rev0 - 1;
  }
  return m;
}

// Price-based metrics. `fund` is the output of fundamentalMetrics().
//   marketCap   precomputed across share classes (lib/market/shareClasses.js);
//               otherwise price × sharesOutstanding (÷ adsRatio for ADSs)
//   multiClass  several share classes: P/E = market cap ÷ TTM net income,
//               because EPS is reported per class and may not be the priced one
//   adsRatio    ordinary shares per traded ADS: P/E = price ÷ (EPS × ratio)
//   warning     stored as valuation_flag (e.g. market cap far above the
//               public float); the metrics are still calculated
// Trailing EPS is used for P/E only when it agrees with net income: same
// sign, and net income ÷ EPS within 2× of shares outstanding. EPS summed
// across a reverse stock split mixes pre- and post-split figures (we saw
// +$8.9M EPS next to a net loss), which would give a P/E near zero.
export const EPS_SHARES_TOLERANCE = 2;
export function epsConsistent(fund, sharesOutstanding) {
  const eps = fund.eps_ttm;
  const ni = fund.net_income_ttm;
  if (!ok(eps) || eps === 0 || !ok(ni) || ni === 0 || Math.sign(eps) !== Math.sign(ni)) return false;
  if (!ok(sharesOutstanding) || sharesOutstanding <= 0) return true;
  const implied = ni / eps;
  return implied <= sharesOutstanding * EPS_SHARES_TOLERANCE && implied >= sharesOutstanding / EPS_SHARES_TOLERANCE;
}

export function priceMetrics(fund, { price, sharesOutstanding, marketCap = null, adsRatio = null, multiClass = false, warning = null, isFinancial }) {
  const out = { market_cap: null, enterprise_value: null, pe: null, ev_ebitda: null, ev_sales: null, dividend_yield: null, valuation_flag: warning };
  if (!ok(price) || price <= 0) return out;
  const ratio = ok(adsRatio) && adsRatio > 0 ? adsRatio : 1;
  if (ok(marketCap) && marketCap > 0) out.market_cap = marketCap;
  else if (ok(sharesOutstanding) && sharesOutstanding > 0) out.market_cap = (price * sharesOutstanding) / ratio;

  if (multiClass || !epsConsistent(fund, sharesOutstanding)) {
    if (ok(out.market_cap) && ok(fund.net_income_ttm) && fund.net_income_ttm > 0) out.pe = out.market_cap / fund.net_income_ttm;
  } else if (fund.eps_ttm > 0) {
    out.pe = price / (fund.eps_ttm * ratio);
  }

  // Dividend yield = dividends paid (last 12 months) ÷ market cap, which
  // works across share classes and ADSs; else dividends per share ÷ price.
  if (ok(fund.dividends_paid_ttm) && fund.dividends_paid_ttm > 0 && ok(out.market_cap) && out.market_cap > 0) {
    out.dividend_yield = fund.dividends_paid_ttm / out.market_cap;
  } else if (ok(fund.dividends_per_share_ttm) && fund.dividends_per_share_ttm > 0 && ratio === 1 && !multiClass) {
    out.dividend_yield = fund.dividends_per_share_ttm / price;
  }

  // Enterprise value isn't meaningful for banks and insurers (debt and cash
  // are their operating business), so it and the EV multiples stay null.
  // Cash includes short-term investments and long-term marketable securities.
  const liquid = ok(fund.cash_and_investments) ? fund.cash_and_investments : fund.cash;
  if (!isFinancial && ok(out.market_cap) && ok(fund.total_debt) && ok(liquid)) {
    out.enterprise_value = out.market_cap + fund.total_debt - liquid;
    if (out.enterprise_value > 0) {
      if (ok(fund.ebitda_ttm) && fund.ebitda_ttm > 0) out.ev_ebitda = out.enterprise_value / fund.ebitda_ttm;
      if (ok(fund.revenue_ttm) && fund.revenue_ttm > 0) out.ev_sales = out.enterprise_value / fund.revenue_ttm;
    }
  }
  return out;
}
