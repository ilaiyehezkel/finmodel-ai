// Small building blocks shared by the methods (compute.js) and the checks
// (checks.js), kept apart so neither imports the other.

const ok = (v) => typeof v === "number" && Number.isFinite(v);

// Shares that make market cap / price consistent: for multi-class companies
// and ADSs this is the "price-equivalent" share count used for market cap.
export function equivalentShares(c) {
  return ok(c?.m?.market_cap) && c.m.market_cap > 0 && ok(c?.price) && c.price > 0 ? c.m.market_cap / c.price : null;
}

// Outside owners of subsidiaries come first, for every company
// (traits.owners, lib/market/partnerships.js). In a partnership the common
// units get only their share of the value when a general partner takes part of
// the profit, so the value is divided by units ÷ that share, and preferred
// units come first too.
export function sharesForValue(c) {
  const n = equivalentShares(c);
  const u = c?.traits?.owners?.unitShare;
  return n && ok(u) && u > 0.4 && u < 1 ? n / u : n;
}
export function priorClaims(c) {
  const p = c?.traits?.owners;
  return (ok(p?.minority) ? Math.max(0, p.minority) : 0) + (ok(p?.preferred) ? Math.max(0, p.preferred) : 0);
}

// Cash plus short-term investments and long-term marketable securities, as
// subtracted in enterprise value. Falls back to cash alone for rows written
// before those fields existed.
export function liquidAssets(m = {}) {
  return ok(m.cash_and_investments) ? m.cash_and_investments : m.cash ?? 0;
}

// Cash that already belongs to shareholders on the latest balance sheet:
//   - dividends declared but not yet paid at that date (SEC, DividendsPayable);
//   - dividends that went ex-dividend after that date, up to the price date
//     (c.dividendsAfterBalanceSheet, built on the server from the dividend
//     list): the closing price no longer includes them, but the balance
//     sheet cash still does. Those declared before the balance sheet date
//     are already in dividends payable when the company reports it, so they
//     count only when it doesn't.
// Costco: $13.3B special dividend declared 2026-11-10, owed on the
// 2026-11-22 balance sheet, ex-dividend 2026-11-24.
export function cashOwed(c) {
  const m = c?.m || {};
  const parts = [];
  if (ok(m.dividends_payable) && m.dividends_payable > 0) {
    parts.push({
      kind: "dividends_payable",
      amount: m.dividends_payable,
      label: `Dividends declared but not yet paid (balance sheet, ${m.balance_sheet_date ?? "latest"})`,
    });
  }
  for (const d of c?.dividendsAfterBalanceSheet || []) {
    if (!(d.amount > 0)) continue;
    parts.push({
      kind: "dividend_after_balance_sheet",
      amount: d.amount,
      label: `${d.type === "special" ? "Special dividend" : "Dividend"} of $${d.perShare.toFixed(2)} a share, ex-dividend ${d.exDate} (after the balance sheet date)`,
    });
  }
  return { total: parts.reduce((s, p) => s + p.amount, 0), parts };
}

// Cash and investments the equity bridge adds back: liquid assets less
// cash already owed to shareholders.
export function cashForValuation(c) {
  return liquidAssets(c?.m || {}) - cashOwed(c).total;
}

// Dividends with an ex-date after the balance sheet date and on or before
// the price date, as amounts for the whole company (per share × price-
// equivalent shares). `list` is the dividend list from the second source.
// When the company reports dividends payable, only dividends declared after
// the balance sheet date are new; otherwise every such dividend counts.
export function dividendsAfterBalanceSheet(c, list) {
  const bs = c?.m?.balance_sheet_date;
  const priceDate = c?.priceDate;
  const shares = equivalentShares(c);
  if (!bs || !priceDate || !shares || !Array.isArray(list)) return [];
  const payableKnown = ok(c.m.dividends_payable);
  return list
    .filter((d) => d.ex_date && d.ex_date > bs && d.ex_date <= priceDate && d.amount > 0 && (!d.currency || d.currency === "USD"))
    .filter((d) => !payableKnown || (d.declaration_date && d.declaration_date > bs))
    .map((d) => ({ exDate: d.ex_date, declared: d.declaration_date ?? null, perShare: d.amount, amount: d.amount * shares, type: d.type ?? null }));
}
