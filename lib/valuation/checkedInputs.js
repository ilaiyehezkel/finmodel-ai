// Figures the SEC's data gives wrong or leaves out for one company, checked
// by hand against the filing itself and replaced when the company is loaded.
// Only for a figure a rule can't get right: a note's figure tagged like the
// total, securities shown only in a note, preferred stock.
//
// checkedInputs.json: cik → { ticker, ttmEnd, ttm, m, fy, preferred, growth, sources }
//   ttm, m      figures for the 12 months to ttmEnd and the balance sheet then
//   fy          fiscal year → figures
//   preferred   preferred stock, subtracted like debt
//   growth      { rate, source }: growth without bought sales, for year 1
//   capex       { rate, source }: capital spending as a share of sales
//   dealSales   12 months' sales with a bought business in all of them
//   sources     [{ what, stored, url }]: every figure changed, what we had,
//               and the filing with the right one
// A correction applies only to the figures it was checked against: `ttm`,
// `m`, `preferred` and `growth` stop when newer figures arrive, and fiscal
// year figures stay with their year. Never a figure from anywhere but a
// filing, and never because of a price.

import LIST from "./checkedInputs.json" with { type: "json" };

export function correctInputs(cik, { m, ttm, fy }, list = LIST) {
  const e = list[String(Number(cik))];
  if (!e) return { m, ttm, fy, extra: null };
  const years = e.fy ? fy.map((r) => (e.fy[r.fiscal_year] ? { ...r, ...e.fy[r.fiscal_year] } : r)) : fy;
  if (e.ttmEnd !== ttm?.period_end) return { m, ttm, fy: years, extra: null };
  const t = { ...ttm, ...(e.ttm || {}) };
  const n = { ...m, ...(e.m || {}) };
  // Figures worked out from the ones replaced.
  const has = (o, ...ks) => ks.some((k) => o && k in o);
  if (has(e.ttm, "operating_income", "d_and_a", "revenue", "operating_cash_flow", "capex", "net_income", "gross_profit")) {
    const ok = Number.isFinite;
    for (const k of ["revenue", "operating_income", "net_income", "gross_profit"]) if (k in e.ttm) n[`${k}_ttm`] = t[k];
    n.ebitda_ttm = ok(t.operating_income) && ok(t.d_and_a) ? t.operating_income + t.d_and_a : null;
    n.fcf_ttm = ok(t.operating_cash_flow) && ok(t.capex) ? t.operating_cash_flow - t.capex : null;
    if (t.revenue > 0) {
      n.operating_margin = ok(t.operating_income) ? t.operating_income / t.revenue : null;
      n.net_margin = ok(t.net_income) ? t.net_income / t.revenue : null;
      if (ok(t.gross_profit)) n.gross_margin = t.gross_profit / t.revenue;
    }
  }
  return { m: n, ttm: t, fy: years, extra: { preferred: e.preferred ?? null, growth: e.growth ?? null, capex: e.capex ?? null, dealSales: e.dealSales ?? null, sources: e.sources || [] } };
}
