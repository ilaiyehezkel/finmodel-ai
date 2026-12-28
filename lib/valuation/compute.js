// Valuation methods, run on a company loaded by lib/valuation/data.js.
//
// Every method returns a result in the same shape (see makeResult), so the
// result screen, the summary chart, saving and Excel export treat them alike.
// Formulas are documented in docs/valuation.md.

import { resolveBenchmark, percentile, MIN_INDUSTRY_COMPANIES } from "../market/sectors.js";
import { computeDCF, computeSensitivity, validateAssumptions, spreadTooThin, terminalReinvestment } from "../dcf.js";
import { METHOD_BY_ID, FINANCIAL_SKIP_REASON } from "./content.js";
import { summarySentence, position, changeFromPrice, pct, price, multiple, money, closingPriceLabel, oneTimeHeadline, oneTimeNote } from "./wording.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

// equivalentShares, liquidAssets and the cash owed to shareholders live in
// basics.js (shared with the checks).
import { equivalentShares, sharesForValue, priorClaims, liquidAssets, cashOwed, cashForValuation } from "./basics.js";
import { isMidstream } from "./midstream.js";
import { isMemoryMaker, NOT_A_CYCLE, COMPARABLE_SINCE } from "./memoryMakers.js";
import { ttmItems, staleItems, yearItems, reviewedInputs, reviewedNote } from "./oneTimeItems.js";
import { activeDeal, dealSales, dealGap, yearsBefore } from "./deals.js";
import { dcfFarAbove, debtTakesValue, STILL_CHECKING, CHECKING_TEXT } from "./checkedDcf.js";
import { flags as traitFlags, payoutDivisor } from "./traits.js";
import { FIT } from "./fit.js";
import { resultChecks, flagsFor, hidingFlag } from "./checks.js";
export { equivalentShares, liquidAssets, cashOwed, cashForValuation };

// Total debt of 0: the latest balance sheet was read and has none. Debt that
// couldn't be read is null, and checks.js (debt_missing) hides every method
// that subtracts it.
const NO_DEBT_NOTE = "No debt on the latest balance sheet.";

// "Cash $36.3B + short-term investments $20.4B + long-term marketable securities $80.2B"
export function liquidAssetsNote(m = {}) {
  const parts = [`cash ${money(m.cash ?? 0)}`];
  if (ok(m.short_term_investments) && m.short_term_investments) parts.push(`short-term investments ${money(m.short_term_investments)}`);
  if (ok(m.long_term_marketable_securities) && m.long_term_marketable_securities) parts.push(`long-term marketable securities ${money(m.long_term_marketable_securities)}`);
  return parts.length > 1 ? parts.join(" + ") : undefined;
}

// Which statistic each comparison method uses.
export const COMPARISON = {
  pe: { stat: "pe", quantity: "net_income_ttm", basis: "equity", quantityLabel: "Net income (last 12 months)" },
  "ev-ebitda": { stat: "ev_ebitda", quantity: "ebitda_ttm", basis: "ev", quantityLabel: "EBITDA (last 12 months)" },
  "ev-sales": { stat: "ev_sales", quantity: "revenue_ttm", basis: "ev", quantityLabel: "Revenue (last 12 months)" },
  pb: { stat: "pb", quantity: "total_equity", basis: "equity", quantityLabel: "Book value (total equity)" },
};

const EV_METHODS = new Set(["dcf", "reverse-dcf", "forward-pe", "ev-ebitda", "ev-sales"]);

// Utilities, REITs and pipeline companies whose capital spending took more
// than 80% of the cash their operations brought in over the last twelve
// months: they are building (plants and grid, property, pipelines), and what
// little cash is left, or the gap paid with new debt and shares, says little
// about what they own. A utility earns a return regulators set on what it
// builds, a REIT is valued from its rents and property, and a pipeline earns
// fees for decades: a sales-based cash flow forecast captures none of them,
// so the DCF and reverse DCF don't fit (Duke and NextEra gave $118 and $7
// from the same kind of figures). Operating cash flow of zero or less has no
// such share; fitAdjust.js negativeCashReason covers it.
// { kind, ocf, capex, reason } or null.
export const BUILDER_CAPEX_SHARE = 0.8;
export const BUILDER_INDUSTRIES = { Utilities: "utility", REITs: "reit" };
const BUILDERS = {
  utility: {
    over: "It's a regulated utility building more than its operations pay for", most: "It's a regulated utility putting more than 80% of the cash from its operations into building",
    gap: "the gap is paid with new debt and shares", why: "Regulators let it earn a set return on what it builds, which a sales-based cash flow forecast doesn't capture",
  },
  reit: {
    over: "It's a real estate investment trust buying and building more property than its operations pay for", most: "It's a real estate investment trust putting more than 80% of the cash from its operations into buying and building property",
    gap: "the gap is paid with new debt and shares", why: "REITs are usually valued from their rental income and property values, which a sales-based cash flow forecast doesn't capture",
  },
  midstream: {
    over: "It moves, stores or processes oil and gas, and it's building more than its operations pay for", most: "It moves, stores or processes oil and gas, and it's putting more than 80% of the cash from its operations into building",
    gap: "the gap has to be paid some other way, such as with new debt", why: "What it builds is meant to earn fees for decades, which a sales-based cash flow forecast doesn't capture",
  },
};
export function buildingCashDrain(c) {
  const kind = isMidstream(c || {}) ? "midstream" : BUILDER_INDUSTRIES[c?.industry];
  if (!kind) return null;
  const t = c.ttm || {};
  const ocf = t.operating_cash_flow;
  const capex = t.capex;
  if (!(ocf > 0) || !(capex > BUILDER_CAPEX_SHARE * ocf)) return null;
  const w = BUILDERS[kind];
  const figures = `${money(capex)} of capital spending against ${money(ocf)} of cash from operations over the last 12 months`;
  // Free cash flow is negative only when spending is above operating cash.
  const lead = capex > ocf ? `${w.over} (${figures}), so its free cash flow is negative and ${w.gap}.` : `${w.most} (${figures}), so little free cash flow is left.`;
  return { kind, ocf, capex, reason: `${lead} ${w.why}, so a DCF from these figures says little about it.` };
}

// Can this method run for this company? { ok, reason }
export function methodAvailability(c, methodId) {
  const m = c.m || {};
  if (c.is_financial && EV_METHODS.has(methodId)) return { ok: false, reason: FINANCIAL_SKIP_REASON };
  if (!c.is_financial && methodId === "pb") {
    return { ok: false, reason: "Price-to-book is used here only for banks and insurers, whose net worth is mostly money and investments valued close to their real worth." };
  }
  if (!c.is_financial && methodId === "justified-pb") {
    return { ok: false, reason: "Justified price-to-book is used here only for banks and insurers, whose net worth is mostly money and investments valued close to their real worth." };
  }
  if (!(c.price > 0)) return { ok: false, reason: c.priceNote || "There's no current share price for this company yet, so a share-price range can't be compared with it." };
  // Utilities, REITs and pipelines putting most of their cash into building.
  if (methodId === "dcf" || methodId === "reverse-dcf") {
    const drain = buildingCashDrain(c);
    if (drain) return { ok: false, reason: drain.reason, fit: "no" };
  }
  // A red flag on a clearly broken input (lib/valuation/checks.js).
  const hide = hidingFlag(c, methodId);
  if (hide) return { ok: false, reason: hide.message, flag: hide.code };
  if (!equivalentShares(c)) return { ok: false, reason: "The number of shares outstanding isn't available, so a value per share can't be calculated." };
  if (["dcf", "reverse-dcf", "forward-pe"].includes(methodId)) {
    // Bought sales counted for part of a year against all of the debt.
    const gap = dealGap(c);
    if (gap) return { ok: false, reason: gap, flag: null };
    if (isMemoryMaker(c) && !cycleAverages(c)) {
      const n = (c.fy || []).filter((r) => ok(r.revenue) && r.revenue > 0).length;
      return { ok: false, reason: `It makes memory chips, whose prices and profits swing between losses and records. Projecting from today's profits would assume they last, so this method averages a full cycle of at least ${CYCLE_MIN_YEARS} years, and only ${n} years of its results are available.` };
    }
  }
  if (methodId === "pe" && m.core_earnings?.adjusted && !(m.core_earnings.value > 0)) {
    return { ok: false, reason: `Without one-time items, earnings over the last twelve months aren't positive (net income of ${money(m.core_earnings.reported)} included ${money(m.core_earnings.oneTime)} from outside the business), so a P/E can't give a meaningful value. Try EV/Sales or DCF instead.` };
  }
  if (methodId === "pe" && !m.core_earnings?.adjusted && !(m.net_income_ttm > 0)) {
    return {
      ok: false,
      reason: "This company had no profit (or a loss) over the last twelve months, so a P/E can't be calculated: dividing the price by zero or negative profit doesn't give a meaningful number. Try EV/Sales or DCF instead.",
    };
  }
  if (methodId === "ev-ebitda" && !(m.ebitda_ttm > 0)) {
    return { ok: false, reason: "EBITDA over the last twelve months isn't positive (or isn't reported), so EV/EBITDA can't give a meaningful value." };
  }
  if (methodId === "ev-sales" && !(m.revenue_ttm > 0)) return { ok: false, reason: "Revenue over the last twelve months isn't available." };
  if (methodId === "pb" && !(m.total_equity > 0)) return { ok: false, reason: "Book value (total equity) isn't available or isn't positive." };
  if (methodId === "ddm") {
    const d = currentDividend(c);
    if (!(d > 0)) {
      return { ok: false, reason: "This company hasn't paid a dividend over the last twelve months, so there are no dividends to value. Try another method." };
    }
  }
  if (methodId === "total-payout") {
    const t = c.traits || {};
    const base = payoutBase(t);
    if (!ok(base)) {
      return { ok: false, reason: "Three years of dividend and buyback figures aren't available for this company yet, so there's no payout to start from." };
    }
    if (!(base > 0)) {
      return { ok: false, reason: "Over the last three years this company hasn't returned cash to shareholders overall (new shares issued offset any buybacks and dividends), so there's nothing to value. Try another method." };
    }
  }
  if (methodId === "justified-pb") {
    if (!(m.total_equity > 0)) return { ok: false, reason: "Book value (total equity) isn't available or isn't positive." };
    const t = c.traits || {};
    if (!ok(t.roeAvg5) || !(t.roeYears >= 3)) return { ok: false, reason: "At least three years of return on equity are needed, and they aren't available for this company." };
  }
  if (methodId === "cycle-pe" && !(m.revenue_ttm > 0)) return { ok: false, reason: "Revenue over the last twelve months isn't available." };
  if (["dcf", "reverse-dcf", "forward-pe"].includes(methodId) && !(m.revenue_ttm > 0)) {
    return { ok: false, reason: "Revenue over the last twelve months isn't available, so there is no starting point for the projection." };
  }
  return { ok: true, reason: null };
}

// ── Peer statistics ──────────────────────────────────────────────

// ", from Narwhal API closing prices on 2026-12-18" (or a span of dates).
function closeDatesText(d) {
  if (!d?.from) return "";
  return d.from === d.to ? `, from Narwhal API closing prices on ${d.from}` : `, from Narwhal API closing prices from ${d.from} to ${d.to}`;
}

// Percentiles of a peer list (used for price-to-book, which has no stored
// statistic, and to show the peer list behind stored statistics).
export function peerStats(values) {
  const sorted = values.filter((v) => ok(v) && v > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return { p25: percentile(sorted, 0.25), median: percentile(sorted, 0.5), p75: percentile(sorted, 0.75), n: sorted.length };
}

// The peer group statistic for a method: industry when it has at least 8
// companies with valid data, otherwise the sector.
export function benchmarkFor(c, methodId, peers = null) {
  const spec = COMPARISON[methodId === "forward-pe" ? "pe" : methodId];
  // Price-to-book: the statistic built with the company (data.js), or, when
  // given, peer lists.
  if (methodId === "pb" && !peers) return resolveBenchmark(c.stats || [], c, "pb");
  if (methodId === "pb") {
    const ind = peerStats((peers?.industry || []).map((p) => p.value));
    if (ind && ind.n >= MIN_INDUSTRY_COMPANIES) return { ...ind, level: "industry", group_name: c.industry, metric: "pb" };
    const sec = peerStats((peers?.sector || []).map((p) => p.value));
    return sec ? { ...sec, level: "sector", group_name: c.sector, metric: "pb" } : null;
  }
  const custom = c.peerGroups?.[spec.stat];
  if (custom) return custom.none ? null : custom;
  return resolveBenchmark(c.stats || [], c, spec.stat);
}

// How a peer group was chosen, in a few words.
export function peerLevelText(b) {
  if (!b) return "";
  if (b.level === "custom") return b.kind === "manual" ? "similar companies picked by hand" : "similar companies matched by industry code";
  return b.level;
}

// Why there's no peer statistic for a method.
export const PEER_PRICES_MISSING = "The share prices of similar companies couldn't all be loaded right now, so there's no peer comparison. Please try again later.";

export function noPeersReason(c, methodId) {
  const spec = COMPARISON[methodId === "forward-pe" || methodId === "cycle-pe" ? "pe" : methodId];
  if (c.peerPricesMissing) return c.peerPricesNote || PEER_PRICES_MISSING;
  return c.peerGroups?.[spec?.stat]?.reason || "There isn't enough peer data in this company's industry or sector to compare with.";
}

// ── Result shape ─────────────────────────────────────────────────

// Every range brackets its base: low ≤ base ≤ high, and the full band
// contains the range. A skewed grid (its 25th–75th percentiles on one side
// of the centre cell) is widened to the base rather than shown lopsided.
export function bracketBase({ low, base, high, fullLow, fullHigh }) {
  const out = { low, base, high, fullLow, fullHigh };
  if (ok(base)) {
    if (ok(low) && low > base) out.low = base;
    if (ok(high) && high < base) out.high = base;
  }
  if (ok(fullLow) && ok(out.low) && fullLow > out.low) out.fullLow = out.low;
  if (ok(fullHigh) && ok(out.high) && fullHigh < out.high) out.fullHigh = out.high;
  return out;
}

export function makeResult(c, methodId, fields) {
  const meta = METHOD_BY_ID[methodId];
  const r = {
    method: methodId,
    methodName: meta.name,
    ticker: c.ticker,
    companyName: c.name,
    sector: c.sector,
    industry: c.industry,
    price: c.price,
    priceTime: c.priceTime ?? null,
    priceDate: c.priceDate ?? null,
    low: null, base: null, high: null, fullLow: null, fullHigh: null,
    inputs: [],
    warnings: [],
    alternative: null,
    benchmark: null,
    extra: {},
    usedAI: false,
    fit: c.fit?.[methodId] ?? null,
    createdAt: new Date().toISOString(),
    ...fields,
  };
  Object.assign(r, bracketBase(r));
  // Red flags: the company's data checks for this method, then this
  // result's own (value far from the price, DCF cash flow far from actual).
  if (!r.unavailable) r.flags = [...flagsFor(c, methodId), ...resultChecks(c, r)];
  // A result to check is never a best fit.
  if (r.flags?.length && r.fit?.label === "best") r.fit = flaggedFit();
  if (ok(r.low) && ok(r.high)) {
    r.position = position(r.price, r.low, r.high);
    r.changeLow = changeFromPrice(r.price, r.low);
    r.changeHigh = changeFromPrice(r.price, r.high);
    r.summary = summarySentence({ companyName: c.name, methodName: meta.name, currentPrice: r.price, low: r.low, high: r.high });
  }
  r.sources = sources(c, r);
  return r;
}

export const flaggedFit = () => ({ label: "caution", labelText: FIT.caution, reason: "Something about this result needs checking (see \"Check this result\"), so rely on it less." });

export function unavailableResult(c, methodId, reason) {
  return makeResult(c, methodId, { unavailable: true, reason, summary: reason });
}

function sources(c, r) {
  const m = c.m || {};
  const out = [
    { label: "Financial statements", detail: `SEC 10-K and 10-Q filings; last twelve months to ${m.period_end ?? "—"}, balance sheet as of ${m.balance_sheet_date ?? "—"}` },
    { label: "Share price", detail: c.priceDate ? `${closingPriceLabel(c.priceDate)} ${c.priceNote ? "" : " (previous trading day)"}. Data by Narwhal API (https://narwhalapi.com)${c.priceNote ? `. ${c.priceNote}` : ""}` : "No share price" },
    { label: "Shares outstanding", detail: "Latest SEC filing cover page" },
  ];
  if (r.benchmark) {
    out.push({
      label: "Peer statistics",
      detail: `${r.benchmark.n} companies in ${r.benchmark.group_name} (${peerLevelText(r.benchmark)})${closeDatesText(r.benchmark.close_dates)}`,
    });
  }
  if (r.extra?.assumptionSource) out.push({ label: "Forward assumptions", detail: r.extra.assumptionSource });
  return out;
}

// ── Comparison methods (P/E, EV/EBITDA, EV/Sales, P/B) ────────────

// Implied share price for a multiple applied to a quantity.
//   equity basis (P/E, P/B): equity value = multiple × quantity
//   EV basis: equity value = multiple × quantity − total debt + cash and investments
//   share price = equity value ÷ price-equivalent shares (floored at 0)
export function impliedPrice(mult, quantity, { basis, debt = 0, cash = 0, shares }) {
  if (!ok(mult) || !ok(quantity) || !(shares > 0)) return null;
  const equity = basis === "ev" ? mult * quantity - debt + cash : mult * quantity;
  return Math.max(equity, 0) / shares;
}

export function runComparison(c, methodId, { peers } = {}) {
  const avail = methodAvailability(c, methodId);
  if (!avail.ok) return unavailableResult(c, methodId, avail.reason);
  const spec = COMPARISON[methodId];
  const bench = benchmarkFor(c, methodId, peers);
  if (!bench) return unavailableResult(c, methodId, noPeersReason(c, methodId));
  const m = c.m;
  const shares = sharesForValue(c);
  // P/E: earnings without one-time items when they were found
  // (lib/market/coreEarnings.js), the same rule the peers' P/Es use.
  const core = methodId === "pe" && m.core_earnings?.adjusted ? m.core_earnings : null;
  const quantity = core ? core.value : m[spec.quantity];
  const quantityLabel = core ? "Earnings without one-time items (last 12 months)" : spec.quantityLabel;
  const ctx = { basis: spec.basis, debt: (m.total_debt ?? 0) + priorClaims(c), cash: cashForValuation(c), shares };
  const owed = cashOwed(c);
  const companyMultiple = methodId === "pb" ? m.market_cap / m.total_equity : m[spec.stat];

  const inputs = [
    core
      ? { label: quantityLabel, value: money(quantity), note: oneTimeNote(core) }
      : { label: spec.quantityLabel, value: money(quantity), ...(methodId === "pe" && m.core_earnings?.checked ? { note: "No large one-time items found: net income is within half of operating profit less interest, after tax. Similar companies' P/Es use the same rule." } : {}) },
    ...(spec.basis === "ev"
      ? [
        { label: "Total debt", value: money(m.total_debt ?? 0), note: m.total_debt === 0 ? NO_DEBT_NOTE : leaseDateNote(c) ?? undefined },
        ...claimInputs(c),
        ...(owed.total > 0
          ? [
            { label: "Cash and investments on the balance sheet", value: money(liquidAssets(m)), note: liquidAssetsNote(m) },
            ...owed.parts.map((p) => ({ label: `Less: ${p.label}`, value: money(-p.amount), note: "Already owed to shareholders, so it doesn't add to the value of the shares." })),
            { label: "Cash and investments", value: money(ctx.cash) },
          ]
          : [{ label: "Cash and investments", value: money(ctx.cash), note: liquidAssetsNote(m) }]),
      ]
      : []),
    sharesInput(c, shares),
    { label: `Similar companies' ${labelFor(methodId)}: low / middle / high`, value: `${multiple(bench.p25)} / ${multiple(bench.median)} / ${multiple(bench.p75)}`, note: "Low and high leave out the top and bottom quarter of similar companies." },
    { label: `This company's ${labelFor(methodId)}`, value: multiple(companyMultiple), ...(core ? { note: `${oneTimeHeadline(core)}. ${core.reported > 0 && m.market_cap > 0 ? `On net income as reported, the P/E would be ${multiple(m.market_cap / core.reported)}.` : "Net income as reported wasn't positive."}` } : {}) },
  ];

  const fields = {
    low: impliedPrice(bench.p25, quantity, ctx),
    base: impliedPrice(bench.median, quantity, ctx),
    high: impliedPrice(bench.p75, quantity, ctx),
    benchmark: bench,
    inputs,
    extra: { quantity, quantityLabel, basis: spec.basis, debt: ctx.debt, cash: ctx.cash, shares, companyMultiple, coreEarnings: core },
  };

  // At the middle peer multiple the business is worth less than the
  // company's net debt: a $0 value says nothing, so none is shown
  // (McDonald's and Union Pacific against lower-multiple peers).
  if (spec.basis === "ev" && !(fields.base > 0)) {
    return unavailableResult(c, methodId,
      `At the middle ${labelFor(methodId)} of similar companies (${multiple(bench.median)}), the business would be worth less than its net debt, so this method gives no value per share. This company's own ${labelFor(methodId)} is ${multiple(companyMultiple)}: the market values it very differently from these companies.`);
  }

  if (methodId === "pe") {
    const ot = oneTimeCheck(c, { companyPe: m.pe, peerMedianPe: bench.median });
    fields.warnings = ot.warnings;
    fields.alternative = operatingAlternative(ot, bench, ctx);
  }
  return makeResult(c, methodId, fields);
}

// The P/E range recalculated with operating income after tax in place of
// net income, shown when one-time items are likely.
export function operatingAlternative(ot, bench, ctx) {
  if (!ot.warnings.length || !(ot.operatingEarnings > 0)) return null;
  return {
    label: "Using operating income after tax instead of net income",
    explanation: `Operating income is profit from the main business, before interest and one-off items. After an estimated ${pct(ot.taxRate)} tax, it shows what the P/E range would look like without the unusual items.`,
    quantity: ot.operatingEarnings,
    taxRate: ot.taxRate,
    low: impliedPrice(bench.p25, ot.operatingEarnings, ctx),
    base: impliedPrice(bench.median, ot.operatingEarnings, ctx),
    high: impliedPrice(bench.p75, ot.operatingEarnings, ctx),
  };
}

const labelFor = (methodId) => ({ pe: "P/E", "forward-pe": "P/E", "ev-ebitda": "EV/EBITDA", "ev-sales": "EV/Sales", pb: "P/B" }[methodId]);

// ── One-time items ───────────────────────────────────────────────

export const ONE_TIME_RATIO_HIGH = 1.5;
export const ONE_TIME_RATIO_LOW = 0.5;
export const PE_OUTLIER_FACTOR = 3;
export const STATUTORY_TAX = 0.21;

// Signs that the last twelve months of profit are distorted by one-time
// items. Compares net income with operating income after tax:
//   operating income after tax = operating income × (1 − effective tax rate)
//   effective tax rate = income tax ÷ (net income + income tax), 0–35%,
//   else the 21% US federal rate
// More than 1.5× → large gains outside the main business; less than 0.5× →
// large one-time costs. Also flags a P/E more than 3× above or below the
// peer median.
export function oneTimeCheck(c, { companyPe, peerMedianPe }) {
  const m = c.m || {};
  const ni = m.net_income_ttm;
  const oi = m.operating_income_ttm;
  const tax = c.ttm?.income_tax ?? null;
  const pretax = ok(ni) && ok(tax) ? ni + tax : null;
  const taxRate = pretax > 0 ? Math.min(0.35, Math.max(0, tax / pretax)) : STATUTORY_TAX;
  const operatingEarnings = ok(oi) ? oi * (1 - taxRate) : null;
  const warnings = [];

  if (operatingEarnings > 0 && ok(ni)) {
    const ratio = ni / operatingEarnings;
    if (ratio > ONE_TIME_RATIO_HIGH) {
      warnings.push({
        kind: "gains",
        text: "This company's recent profit includes large gains from outside its main business (for example from investments or asset sales), so its P/E may look lower than its business alone would suggest.",
        detail: `Net income of ${money(ni)} is ${ratio.toFixed(1)}× its operating income after tax of ${money(operatingEarnings)}.`,
      });
    } else if (ratio < ONE_TIME_RATIO_LOW) {
      warnings.push({
        kind: "costs",
        text: "This company's recent profit was reduced by large one-time costs (such as write-downs, legal charges or restructuring), so its P/E may look higher than its business alone would suggest.",
        detail: `Net income of ${money(ni)} is only ${ratio.toFixed(2)}× its operating income after tax of ${money(operatingEarnings)}.`,
      });
    }
  }
  if (ok(companyPe) && companyPe > 0 && ok(peerMedianPe) && peerMedianPe > 0) {
    if (companyPe > PE_OUTLIER_FACTOR * peerMedianPe || companyPe < peerMedianPe / PE_OUTLIER_FACTOR) {
      const higher = companyPe > peerMedianPe;
      warnings.push({
        kind: "outlier",
        text: `This company's P/E of ${multiple(companyPe)} is more than three times ${higher ? "higher" : "lower"} than the typical similar company (${multiple(peerMedianPe)}). That often means its profit over the last year was unusually ${higher ? "low" : "high"}, so the P/E estimate may be less reliable.`,
      });
    }
  }
  return { warnings, operatingEarnings, taxRate };
}

// ── DCF ──────────────────────────────────────────────────────────

// Revenue history from fiscal-year rows (ascending by period end).
export function revenueHistory(c) {
  const fys = (c.fy || []).filter((r) => ok(r.revenue) && r.revenue > 0);
  const growth = [];
  for (let i = 1; i < fys.length; i++) growth.push({ year: fys[i].fiscal_year, growth: fys[i].revenue / fys[i - 1].revenue - 1 });
  const cagr = (years) => {
    if (fys.length < years + 1) return null;
    const last = fys[fys.length - 1].revenue;
    const first = fys[fys.length - 1 - years].revenue;
    return first > 0 ? Math.pow(last / first, 1 / years) - 1 : null;
  };
  return { fys, growth, cagr5: cagr(5), cagr10: cagr(10) };
}

// Sales growth over the last 12 months: the latest four quarters' revenue
// against the four before (quarterly filings, 12 to 16 weeks apart, the
// latest ending where the last-12-months figures end). A fourth quarter
// that isn't stored is the fiscal year less its three quarters (Costco
// files 10-Qs for its first three quarters only). Null when eight such
// quarters aren't available. { rate, from, to, priorTo }.
const DAY = 86400000;
export const QUARTER_DAYS = [77, 119];
export function recentGrowth(quarters = [], ttm = {}, fy = []) {
  const qs = quarters.filter((r) => ok(r.revenue) && r.revenue > 0 && r.period_end);
  const have = new Set(qs.map((r) => r.period_end));
  for (const y of fy) {
    if (!(ok(y.revenue) && y.revenue > 0 && y.period_end) || have.has(y.period_end)) continue;
    const end = Date.parse(y.period_end);
    const inside = qs.filter((r) => Date.parse(r.period_end) < end && Date.parse(r.period_end) > end - 340 * DAY);
    if (inside.length !== 3) continue;
    const q4 = y.revenue - inside.reduce((s, r) => s + r.revenue, 0);
    if (q4 > 0) qs.push({ period_end: y.period_end, revenue: q4 });
  }
  const q = qs.sort((a, b) => a.period_end.localeCompare(b.period_end)).slice(-8);
  if (q.length < 8) return null;
  for (let i = 1; i < q.length; i++) {
    const days = (Date.parse(q[i].period_end) - Date.parse(q[i - 1].period_end)) / DAY;
    if (!(days >= QUARTER_DAYS[0] && days <= QUARTER_DAYS[1])) return null;
  }
  if (ttm?.period_end && q[7].period_end !== ttm.period_end) return null;
  const sum = (rows) => rows.reduce((s, r) => s + r.revenue, 0);
  const before = sum(q.slice(0, 4));
  return { rate: sum(q.slice(4)) / before - 1, from: q[4].period_end, to: q[7].period_end, priorTo: q[3].period_end };
}

// Oil, gas and other energy, chemicals, metals and mining: sales and
// margins follow commodity prices. With companies already flagged
// cyclical (traits.js), the DCF uses averages over a full cycle.
export const CYCLICAL_SECTORS = ["Energy"];
export const CYCLICAL_INDUSTRIES = ["Chemicals", "Metals & Mining"];
// Pipelines and other midstream companies are left out: they charge fees for
// moving oil and gas, so their sales follow commodity prices (which they
// pass on) while their profit doesn't (assumptions.js uses their profit's
// growth). Memory chip makers are always in (memoryMakers.js).
export function isCycleCompany(c) {
  if (isMidstream(c) || NOT_A_CYCLE.has(Number(c.cik))) return false;
  if (isMemoryMaker(c)) return true;
  return CYCLICAL_SECTORS.includes(c.sector) || CYCLICAL_INDUSTRIES.includes(c.industry) || !!(c.traits && traitFlags(c.traits).cyclical);
}

// A full cycle: the last 10 fiscal years, at least CYCLE_MIN_YEARS (7).
//   growth: the trend through the yearly sales (a straight line through the
//     logarithm of sales), so neither a low first year (2020) nor a high
//     last year sets it;
//   trendRevenue: that trend line's sales at the end of the last 12 months,
//     the starting sales, so the projection starts from neither a peak nor
//     a low;
//   ebitdaMargin: the average of each year's (operating profit + D&A) ÷ sales.
// Null when fewer than 7 years are available.
// Years before a large part of the company left aren't the same business
// (COMPARABLE_SINCE, memoryMakers.js). A list, not a rule: a fall of 40% that
// never comes back is also what a fertilizer maker after a price peak, a
// chip maker after a shortage or a vaccine maker after an epidemic shows.
export function sinceSplit(rows, c) {
  const from = COMPARABLE_SINCE.get(Number(c.cik))?.year;
  return from ? rows.filter((r) => r.fiscal_year >= from) : rows;
}

// A year's EBITDA margin for the average. A year with negative EBITDA in
// which operations still brought in cash had a write-down, which isn't money
// paid out (Devon 2015: $20.7B written off, $5.4B of cash coming in; also
// Diamondback, Baker Hughes and Occidental in 2020). It counts at its
// operating cash flow, so the weak year stays in the average.
export function yearEbitdaMargin(c, r) {
  const ebitda = r.operating_income + yearItems(c, r.fiscal_year) + r.d_and_a;
  return (ebitda < 0 && r.operating_cash_flow > 0 ? r.operating_cash_flow : ebitda) / r.revenue;
}

export function cycleAverages(c) {
  const rows = sinceSplit((c.fy || []).filter((r) => ok(r.revenue) && r.revenue > 0 && r.period_end).slice(-10), c);
  if (rows.length < CYCLE_MIN_YEARS) return null;
  // Sales bought in a recent large deal aren't growth: the trend uses the
  // years before it, and the starting sales are the combined ones.
  const deal = activeDeal(c);
  const own = deal ? yearsBefore(c, deal).slice(-10) : rows;
  const trend = own.length >= CYCLE_MIN_YEARS - 2 ? own : rows;
  const xs = trend.map((r) => Date.parse(r.period_end) / (365.25 * DAY));
  const ys = trend.map((r) => Math.log(r.revenue));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  const endDate = c.ttm?.period_end || rows.at(-1).period_end;
  const trendRevenue = Math.exp(my + slope * (Date.parse(endDate) / (365.25 * DAY) - mx));
  const margins = rows.filter((r) => ok(r.operating_income) && ok(r.d_and_a)).filter((r) => r.d_and_a < r.revenue).map((r) => yearEbitdaMargin(c, r));
  return {
    years: rows.length, firstYear: rows[0].fiscal_year, lastYear: rows.at(-1).fiscal_year,
    growth: Math.exp(slope) - 1, trendRevenue, endDate, deal: deal && trend === own ? deal : null, trendFirst: trend[0].fiscal_year, trendLast: trend.at(-1).fiscal_year,
    ebitdaMargin: margins.length >= CYCLE_MIN_YEARS ? margins.reduce((a, b) => a + b, 0) / margins.length : null,
    marginYears: margins.length,
  };
}

// The base year for the DCF: real latest figures. Net debt and shares come
// from the latest balance sheet and the price-equivalent share count.
export function dcfBase(c) {
  const reviewed = reviewedInputs(c);
  if (reviewed) return { companyName: c.name, ...reviewed.base, sharesOutstanding: reviewed.base.sharesOutstanding ?? sharesForValue(c) };
  const m = c.m || {};
  // A cycle company starts from its trend sales, not one year's.
  const cycle = isCycleCompany(c) ? cycleAverages(c) : null;
  return {
    companyName: c.name,
    baseRevenue: dealSales(c)?.value ?? (cycle ? cycle.trendRevenue : m.revenue_ttm),
    netDebt: (m.total_debt ?? 0) + priorClaims(c) - cashForValuation(c),
    sharesOutstanding: sharesForValue(c),
    // Working capital grows with sales, not with the size of the company.
    nwcBasis: "growth",
  };
}

// Low and high from a sensitivity grid: the 25th and 75th percentiles of
// every valid cell, so one extreme corner doesn't set the range. The full
// corner-to-corner span is kept as fullLow / fullHigh ("Full range of
// scenarios"). Negative values count as 0.
export const GRID_PERCENTILES = { low: 0.25, high: 0.75 };
export function gridRange(values) {
  const v = values.filter(ok).map((x) => Math.max(0, x)).sort((a, b) => a - b);
  if (!v.length) return { low: null, high: null, fullLow: null, fullHigh: null };
  return { low: percentile(v, GRID_PERCENTILES.low), high: percentile(v, GRID_PERCENTILES.high), fullLow: v[0], fullHigh: v[v.length - 1] };
}

// Low/base/high from the 5×5 sensitivity grid (WACC ±2 points, terminal
// growth ±1 point around the base case).
export function dcfRange(assumptions) {
  const a = validateAssumptions(assumptions);
  const computed = computeDCF(a);
  const sens = computeSensitivity(a);
  const cells = sens.grid.flat().filter((cell) => !cell.error && ok(cell.price)).map((cell) => cell.price);
  if (!computed.terminalValid || !cells.length) return { computed, sens, low: null, base: null, high: null, fullLow: null, fullHigh: null };
  return { computed, sens, ...gridRange(cells), base: Math.max(0, computed.impliedSharePrice) };
}

export const FAR_ABOVE_REASON = `${CHECKING_TEXT} A result this far from the closing price usually means a figure behind it is wrong.`;
export const debtTakesReason = (ev, debt) => `With these assumptions the whole business is worth about ${money(ev)}, and what it owes, after its cash, is ${money(debt)}. Debt takes nearly all of the value, so a small change in the forecast would double the value of the shares or wipe it out, and no number is shown.`;

export function runDcf(c, { assumptions, reasons = {}, source = "history", growthStart = null }) {
  const avail = methodAvailability(c, "dcf");
  if (!avail.ok) return unavailableResult(c, "dcf", avail.reason);
  const a = validateAssumptions({ ...assumptions, ...dcfBase(c) });
  const { computed, low, base, high, fullLow, fullHigh } = dcfRange(a);
  if (!computed.terminalValid) {
    return unavailableResult(c, "dcf", "With these assumptions the discount rate (WACC) isn't above long-term growth, so the long-term value can't be calculated. Raise WACC or lower terminal growth.");
  }
  if (!(base > 0)) {
    return unavailableResult(c, "dcf", NO_CASH_REASON);
  }
  const reviewed = reviewedInputs(c);
  if (STILL_CHECKING.has(Number(c.cik)) || (staleItems(c) && !reviewed)) return unavailableResult(c, "dcf", CHECKING_TEXT);
  if (debtTakesValue({ enterpriseValue: computed.enterpriseValue, netDebt: a.netDebt })) {
    return { ...unavailableResult(c, "dcf", debtTakesReason(computed.enterpriseValue, a.netDebt)), debtTakesValue: true };
  }
  // Far above the price: hidden until checked, never changed.
  const far = dcfFarAbove(c, base);
  if (far) {
    return makeResult(c, "dcf", { unavailable: true, reason: FAR_ABOVE_REASON, summary: FAR_ABOVE_REASON, flags: [{ code: "dcf_far_above_price", severity: "hide", methods: ["dcf"], message: `DCF base ${price(base)} is ${far.ratio.toFixed(1)} times the closing price of ${price(c.price)}: hidden until checked.`, details: far }] });
  }
  return makeResult(c, "dcf", {
    low, base, high, fullLow, fullHigh,
    usedAI: source === "ai",
    inputs: [...assumptionInputs(a, reasons, c, growthStart), ...(reviewed ? reviewed.inputs : [...oneTimeInputs(c), ...bridgeInputs(c)])],
    extra: {
      ...(reviewed ? { reviewedNote: reviewedNote(reviewed) } : {}),
      assumptions: a, reasons, assumptionSource: assumptionSourceText(source), enterpriseValue: computed.enterpriseValue, year1Fcf: computed.years[0]?.ufcf ?? null,
      terminalFcf: computed.terminalFcf, terminalReinvestment: computed.terminalReinvestment,
      priceGap: priceGap(c, a, base), ownedStock: ownedStock(c, a.sharesOutstanding),
      growthStart: growthStart && Math.abs(growthStart.rate - a.revenueGrowth[0]) < 1e-9 ? growthStart : null,
      ...farFuture(a, computed),
    },
  });
}

// When most of the value comes from after the forecast years (the terminal
// value is over 75% of the present value of the business), the base moves a
// lot with the discount rate: the base with the rate 1 point higher and
// 1 point lower is shown next to it. { terminalShare, rateSensitivity }.
export const FAR_FUTURE_SHARE = 0.75;
export const RATE_STEP = 0.01;
export function farFuture(a, computed) {
  const total = computed.sumPV + computed.pvTerminalValue;
  const terminalShare = total > 0 && ok(computed.pvTerminalValue) ? computed.pvTerminalValue / total : null;
  if (!(terminalShare > FAR_FUTURE_SHARE)) return { terminalShare, rateSensitivity: null };
  const at = (wacc) => {
    const k = computeDCF({ ...a, wacc });
    return k.terminalValid && ok(k.impliedSharePrice) ? Math.max(0, k.impliedSharePrice) : null;
  };
  return { terminalShare, rateSensitivity: { step: RATE_STEP, higherRate: a.wacc + RATE_STEP, lowerRate: a.wacc - RATE_STEP, higher: at(a.wacc + RATE_STEP), lower: at(a.wacc - RATE_STEP) } };
}

// Shares of other companies the company holds (traits.ownedStock,
// lib/market/statedSecurities.js): never in the value, but said in one line
// when they come to at least 0.5% of the price.
export const OWNED_STOCK_MIN = 0.005;
export function ownedStock(c, shares = sharesForValue(c)) {
  const v = c?.traits?.ownedStock?.value;
  if (!(v > 0) || !(shares > 0) || c.is_financial) return null;
  const perShare = v / shares;
  return c.price > 0 && perShare >= OWNED_STOCK_MIN * c.price ? { value: v, perShare, date: c.traits.ownedStock.date ?? null } : null;
}
export const ownedStockSentence = (x) => (x ? `Not counted: about ${price(x.perShare)} per share of stock it owns in other companies.` : null);

export function farFutureSentence(extra) {
  const r = extra?.rateSensitivity;
  if (!r) return null;
  const share = `${Math.round(extra.terminalShare * 100)}%`;
  const lower = r.lower !== null ? `${price(r.lower)} at ${pct(r.lowerRate)}` : `no value can be calculated at ${pct(r.lowerRate)} (too close to long-term growth)`;
  const higher = r.higher !== null ? `${price(r.higher)} at ${pct(r.higherRate)}` : `no value at ${pct(r.higherRate)}`;
  const lead = extra.terminalShare > 1
    ? "All of this value comes from years far in the future (the forecast years' cash flow is negative in total), so small changes in the discount rate move it a lot."
    : `Most of this value (${share}) comes from years far in the future, so small changes in the discount rate move it a lot.`;
  return `${lead} With the discount rate 1 point lower the base would be ${lower}; 1 point higher, ${higher}.`;
}

// A DCF base under half the closing price, or more than double it: the
// growth the price implies with the same assumptions (a reverse DCF over 10
// years), shown next to the base so the gap reads as "the price assumes
// this much growth". Neither number is presented as the right one.
export const DCF_GAP_RATIO = 0.5;
export const DCF_GAP_HIGH_RATIO = 2;
export function priceGap(c, a, base) {
  if (!ok(c.price) || c.price <= 0 || !ok(base) || base <= 0) return null;
  const ratio = base / c.price;
  if (ratio >= DCF_GAP_RATIO && ratio <= DCF_GAP_HIGH_RATIO) return null;
  if (!(fcfMargin(a) > 0)) return null;
  const { growth, bound } = solveImpliedGrowth(a, c.price);
  if (growth === null) return null;
  const hist = revenueHistory(c);
  return { ratio, direction: ratio < DCF_GAP_RATIO ? "below" : "above", impliedGrowth: growth, bound, years: REVERSE_YEARS, cagr5: hist.cagr5 };
}

export function priceGapSentence(g) {
  if (!g) return null;
  const v = g.bound === "above" ? `more than ${pct(g.impliedGrowth)}` : g.bound === "below" ? `less than ${pct(g.impliedGrowth)}` : `about ${pct(g.impliedGrowth)}`;
  const hist = ok(g.cagr5) ? ` Sales grew ${pct(g.cagr5)} a year over the last five years.` : "";
  const size = g.ratio > 1 ? `${g.ratio.toFixed(1)} times the closing price` : `${Math.round(g.ratio * 100)}% of the closing price`;
  // A negative rate reads as shrinking sales, not "−5% growth".
  const assumes = g.impliedGrowth < 0 && g.bound === null
    ? `sales shrinking about ${pct(-g.impliedGrowth)} a year`
    : `${v} yearly sales growth`;
  return `This DCF base is ${size}. The current price assumes ${assumes} for ${g.years} years, with the margins, spending and discount rate shown here.${hist}`;
}

// How net debt is built: debt, cash, and any cash already owed to shareholders.
export function bridgeInputs(c) {
  const m = c.m || {};
  const owed = cashOwed(c);
  return [
    { label: "Total debt (borrowings and finance leases)", value: money(m.total_debt ?? 0), note: m.total_debt === 0 ? NO_DEBT_NOTE : `Balance sheet, ${m.balance_sheet_date ?? "latest"}. Operating leases aren't debt here: their rent is already counted in cash flow.` },
    { label: "Cash and investments on the balance sheet", value: money(liquidAssets(m)), note: liquidAssetsNote(m) },
    ...owed.parts.map((p) => ({ label: `Less: ${p.label}`, value: money(-p.amount), note: "Already owed to shareholders, so it doesn't add to the value of the shares." })),
    ...claimInputs(c),
  ];
}

// What outside owners and preferred units hold, and for partnerships why
// the value is divided by more units than there are.
function claimInputs(c) {
  const p = c.traits?.owners;
  return [
    ...(p?.minority > 0 ? [{ label: "Outside owners' part of subsidiaries", value: money(p.minority), note: "Subtracted like debt: this part of the business belongs to others." }] : []),
    ...(!p?.partnership && p?.preferred > 0 ? [{ label: "Preferred stock", value: money(p.preferred), note: "Subtracted like debt: its holders are paid before the common shares." }] : []),
    ...(p?.partnership && p?.preferred > 0 ? [{ label: "Preferred units", value: money(p.preferred), note: "Subtracted like debt: they are paid before the common units." }] : []),
  ];
}
function sharesInput(c, shares) {
  const n = equivalentShares(c);
  const p = c.traits?.owners;
  const whole = (v) => Math.round(v).toLocaleString("en-US");
  const split = c.splitAdjusted ? `Adjusted for its ${c.splitAdjusted.text} of ${c.splitAdjusted.effective} (company notice filed with the SEC), which its latest quarterly report doesn't include yet.` : null;
  if (n && shares > n * 1.001) return { label: "Number of units, adjusted for the general partner's share", value: whole(shares), note: `${whole(n)} common units, which get ${pct(p.unitShare)} of the profit (${p.how}${p.year ? `, year to ${p.year}` : ""}). The general partner gets the rest, so the value is divided by units ÷ ${pct(p.unitShare)}.${split ? ` ${split}` : ""}` };
  return { label: "Number of shares", value: whole(shares), ...(split ? { note: split } : {}) };
}

export function assumptionSourceText(source) {
  return source === "ai"
    ? "AI-suggested assumptions, from the company's own history and sector; every figure comes from SEC data"
    : "FinModel defaults based on the company's own history (no AI)";
}

function dealBase(c, a) {
  const s = dealSales(c), d = activeDeal(c);
  return s.proForma
    ? { label: "Starting sales (12 months, with the acquired business in all of them)", value: money(a.baseRevenue), note: `Pro forma sales from the company's filing: ${d.name || "the acquired business"} was bought on ${d.date}, and the last 12 months hold only part of a year of its sales (${money(c.m?.revenue_ttm)} reported). Its debt and shares are counted in full, so its sales are too.` }
    : { label: "Starting sales (last 12 months)", value: money(a.baseRevenue), note: `Actual sales, not the long-term trend, because ${d.name || "a large business"} was bought on ${d.date}.` };
}

// Finance leases the company states only at its year end, inside a debt
// figure from a later quarter (lib/market/yearEndLeases.js): say their date.
export function leaseDateNote(c) {
  const l = c?.traits?.financeLeases;
  if (!l?.asOf || !(l.value > 0) || l.date !== c.m?.balance_sheet_date) return null;
  const day = new Date(`${l.asOf}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `Debt includes ${money(l.value)} of finance leases as of ${day}, the latest date the company reports them. The rest is from the latest balance sheet.`;
}

function assumptionInputs(a, reasons, c = null, growthStart = null) {
  const cyc = c && isCycleCompany(c) ? cycleAverages(c) : null;
  const start = growthStart && Math.abs(growthStart.rate - a.revenueGrowth[0]) < 1e-9 ? growthStart : null;
  return [
    cyc
      ? dealSales(c) ? dealBase(c, a) : { label: `Starting sales (trend through fiscal ${cyc.firstYear}–${cyc.lastYear})`, value: money(a.baseRevenue), note: `The sales the trend through the last ${cyc.years} fiscal years gives for the 12 months to ${cyc.endDate}, so the projection starts from neither a peak nor a low. Actual sales over the last 12 months: ${money(c.m?.revenue_ttm)}.` }
      : dealSales(c)?.proForma ? dealBase(c, a) : { label: "Starting sales (last 12 months)", value: money(a.baseRevenue) },
    { label: "Projection length", value: `${a.revenueGrowth.length} years` },
    { label: "Starting growth (year 1)", value: pct(a.revenueGrowth[0]), note: start ? `From ${start.source}.` : "Set in these assumptions; the default starts from the company's own recent growth." },
    { label: `Sales growth, years 1–${a.revenueGrowth.length}`, value: a.revenueGrowth.map((g) => pct(g)).join(", "), note: reasons.revenueGrowth },
    { label: "Profit margin before interest, tax and wear (EBITDA margin)", value: pct(a.ebitdaMargin), note: reasons.ebitdaMargin },
    { label: "Tax rate", value: pct(a.taxRate), note: reasons.taxRate },
    { label: "Wear on equipment, D&A (% of sales)", value: pct(a.daPct), note: reasons.daPct },
    { label: a.capexFade && a.revenueGrowth.length > 5 ? "Spending on equipment, capex (% of sales, years 1–5; eases toward D&A by year 10)" : "Spending on equipment, capex (% of sales)", value: pct(a.capexPct), note: reasons.capexPct },
    { label: "Extra cash tied up day to day, working capital (% of each year's extra sales)", value: pct(a.nwcPct), note: reasons.nwcPct },
    { label: "Discount rate: what the company's money costs each year (WACC)", value: pct(a.wacc), note: reasons.wacc },
    { label: "Long-term growth after the forecast years (terminal growth)", value: pct(a.terminalGrowth), note: reasons.terminalGrowth },
    ...(a.terminalRoic ? [{ label: "Return on new investment after the forecast years (terminal reinvestment = growth ÷ this)", value: pct(a.terminalRoic), note: reasons.terminalRoic }] : []),
    { label: "Net debt (debt minus cash and investments, less cash owed to shareholders)", value: money(a.netDebt), ...(leaseDateNote(c) ? { note: leaseDateNote(c) } : {}) },
    sharesInput(c || {}, a.sharesOutstanding),
  ];
}

// Each one-time item left out of the margin, with the filing it's from.
export function oneTimeInputs(c) {
  return (ttmItems(c)?.items || []).map((i) => ({
    label: `Left out as one-time: ${i.name}`, value: money(i.amount),
    note: i.amount < 0 ? "A gain, taken out of the last twelve months' operating profit." : "A cost, added back to the last twelve months' operating profit.", url: i.url,
  }));
}

export const NO_CASH_REASON =
  "With these assumptions the projected cash flow isn't enough to cover the company's debt, so the DCF gives no positive value per share. " +
  "This often happens when a company is spending heavily or earning thin margins. Try adjusting the margin or capital spending to see what it would take.";

// Free cash flow as a share of revenue in the steady state the assumptions
// describe: the terminal year's (after-tax operating profit less growth ÷
// return on capital of it), or with no return on capital set, the last
// year's capex and working capital held forever.
export function fcfMargin(a) {
  const ebit = a.ebitdaMargin - a.daPct;
  const reinvest = terminalReinvestment(a);
  if (reinvest !== null) return (ebit - Math.max(ebit, 0) * a.taxRate) * (1 - reinvest);
  // Growth-based working capital: at terminal growth g, the yearly addition
  // is nwcPct × g ÷ (1 + g) of revenue.
  const g = Math.max(a.terminalGrowth ?? 0, 0);
  const nwc = a.nwcBasis === "growth" ? a.nwcPct * g / (1 + g) : a.nwcPct;
  return ebit - Math.max(ebit, 0) * a.taxRate + a.daPct - a.capexPct - nwc;
}

// ── Reverse DCF ──────────────────────────────────────────────────

export const REVERSE_GROWTH_MIN = -0.5;
export const REVERSE_GROWTH_MAX = 1.0;

// Years the reverse DCF holds one growth rate for (the DCF's longest projection).
export const REVERSE_YEARS = 10;

// The constant revenue growth rate g (over `years` years) at which the DCF share price
// equals targetPrice, found by bisection (the DCF price rises with growth
// when margins are positive). Returns { growth, bound }: bound is "below" or
// "above" when even the search limits can't reach the price.
export function solveImpliedGrowth(assumptions, targetPrice, { iterations = 100, tolerance = 1e-6, years = REVERSE_YEARS } = {}) {
  const at = (g) => computeDCF({ ...assumptions, revenueGrowth: Array(years).fill(g) });
  const f = (g) => at(g).impliedSharePrice - targetPrice;
  if (!at(0).terminalValid) return { growth: null, bound: null };
  let lo = REVERSE_GROWTH_MIN;
  let hi = REVERSE_GROWTH_MAX;
  const flo = f(lo);
  const fhi = f(hi);
  if (flo > 0 && fhi > 0) return { growth: lo, bound: "below" };
  if (flo < 0 && fhi < 0) return { growth: hi, bound: "above" };
  const increasing = fhi > flo;
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.abs(fm) < tolerance * Math.max(1, targetPrice)) return { growth: mid, bound: null };
    if ((fm < 0) === increasing) lo = mid;
    else hi = mid;
  }
  return { growth: (lo + hi) / 2, bound: null };
}

export function runReverseDcf(c, { assumptions, reasons = {}, source = "history" }) {
  const avail = methodAvailability(c, "reverse-dcf");
  if (!avail.ok) return unavailableResult(c, "reverse-dcf", avail.reason);
  const a = validateAssumptions({ ...assumptions, ...dcfBase(c) });
  if (!(fcfMargin(a) > 0)) {
    return unavailableResult(c, "reverse-dcf",
      "With these assumptions the business produces no free cash flow, so faster growth wouldn't raise its DCF value and no growth rate can match the price. Try adjusting the margin or capital spending.");
  }
  const { growth, bound } = solveImpliedGrowth(a, c.price);
  // The inputs as the reverse DCF uses them: one growth rate for 10 years.
  const shown = { ...a, revenueGrowth: Array(REVERSE_YEARS).fill(growth ?? 0) };
  if (growth === null) {
    return unavailableResult(c, "reverse-dcf", "With these assumptions the discount rate (WACC) isn't above long-term growth, so the calculation can't be done. Raise WACC or lower terminal growth.");
  }
  const hist = revenueHistory(c);
  const industryGrowth = resolveBenchmark(c.stats || [], c, "revenue_growth");
  const extra = {
    impliedGrowth: growth, bound,
    cagr5: hist.cagr5, cagr10: hist.cagr10,
    industryMedianGrowth: industryGrowth?.median ?? null,
    industryGroup: industryGrowth ? `${industryGrowth.group_name} (${industryGrowth.level})` : null,
    assumptions: a, reasons, assumptionSource: assumptionSourceText(source),
    ...(reviewedInputs(c) ? { reviewedNote: reviewedNote(reviewedInputs(c)) } : {}),
  };
  extra.explanation = reverseDcfSentence(c, extra);
  return makeResult(c, "reverse-dcf", {
    kind: "growth",
    usedAI: source === "ai",
    summary: extra.explanation,
    benchmark: industryGrowth || null,
    inputs: [
      { label: `Sales growth the current price assumes (each year, ${REVERSE_YEARS} years)`, value: bound ? `${bound === "above" ? "more than" : "less than"} ${pct(growth)}` : pct(growth) },
      { label: "Actual sales growth, last 5 years (per year)", value: pct(hist.cagr5) },
      { label: "Actual sales growth, last 10 years (per year)", value: pct(hist.cagr10) },
      { label: "Sales growth of similar companies, last year (middle value)", value: pct(extra.industryMedianGrowth) },
      ...assumptionInputs(shown, reasons, c).filter((i) => !i.label.startsWith("Sales growth, years") && i.label !== "Projection length" && i.label !== "Starting growth (year 1)"),
    ],
    extra,
  });
}

function compareWords(implied, actual) {
  if (!ok(actual)) return null;
  const diff = implied - actual;
  if (Math.abs(diff) < 0.02) return "about the same as";
  return diff > 0 ? "faster than" : "slower than";
}

export function reverseDcfSentence(c, e) {
  const g = e.bound === "above"
    ? `more than ${pct(e.impliedGrowth)} (the most this tool tests)`
    : e.bound === "below" ? `less than ${pct(e.impliedGrowth)} (the least this tool tests)` : `about ${pct(e.impliedGrowth)}`;
  const parts = [`At ${price(c.price)}, the share price makes sense if ${c.name}'s revenue grows ${g} a year for the next ${REVERSE_YEARS === 10 ? "ten" : REVERSE_YEARS} years, with the other assumptions held as shown.`];
  const w5 = compareWords(e.impliedGrowth, e.cagr5);
  if (w5) parts.push(`That's ${w5} the ${pct(e.cagr5)} a year it actually grew over the last five years${ok(e.cagr10) ? ` (${pct(e.cagr10)} a year over ten)` : ""}.`);
  const wi = compareWords(e.impliedGrowth, e.industryMedianGrowth);
  if (wi) parts.push(`It's ${wi} the ${pct(e.industryMedianGrowth)} a typical similar company grew last year.`);
  return parts.join(" ");
}

// ── Model forward P/E ────────────────────────────────────────────

// Next year's EPS from the DCF projection (FinModel's projection, not an
// analyst forecast):
//   net income = (year-1 EBIT − last-12-months interest expense) × (1 − tax rate)
//   EPS = net income ÷ price-equivalent shares
export function modelForwardEps(c, assumptions) {
  const a = validateAssumptions({ ...assumptions, ...dcfBase(c) });
  const y1 = computeDCF(a).years[0];
  const interest = ok(c.ttm?.interest_expense) ? c.ttm.interest_expense : 0;
  const pretax = y1.ebit - interest;
  const netIncome = pretax > 0 ? pretax * (1 - a.taxRate) : pretax;
  return { netIncome, eps: netIncome / a.sharesOutstanding, ebit: y1.ebit, interest, revenue: y1.revenue, assumptions: a };
}

export function runForwardPe(c, { assumptions, reasons = {}, source = "history" }) {
  const avail = methodAvailability(c, "forward-pe");
  if (!avail.ok) return unavailableResult(c, "forward-pe", avail.reason);
  const f = modelForwardEps(c, assumptions);
  if (!(f.eps > 0)) {
    return unavailableResult(c, "forward-pe", "FinModel's projection shows no profit next year with these assumptions, so a forward P/E can't be calculated.");
  }
  const bench = benchmarkFor(c, "forward-pe");
  if (!bench) return unavailableResult(c, "forward-pe", noPeersReason(c, "forward-pe"));
  const shares = sharesForValue(c);
  const ctx = { basis: "equity", shares };
  const forwardPe = c.price / f.eps;
  const ot = oneTimeCheck(c, { companyPe: c.m?.pe, peerMedianPe: bench.median });
  return makeResult(c, "forward-pe", {
    low: impliedPrice(bench.p25, f.netIncome, ctx),
    base: impliedPrice(bench.median, f.netIncome, ctx),
    high: impliedPrice(bench.p75, f.netIncome, ctx),
    benchmark: bench,
    usedAI: source === "ai",
    warnings: ot.warnings.length
      ? [...ot.warnings, { kind: "note", text: "FinModel's projection starts from operating profit, so it is less affected by one-time items than the trailing P/E." }]
      : [],
    alternative: operatingAlternative(ot, bench, ctx),
    inputs: [
      { label: "Next year's profit per share (FinModel's own projection, not an analyst forecast)", value: price(f.eps) },
      { label: "Model forward P/E at the current price", value: multiple(forwardPe) },
      { label: "Year-1 revenue (projected)", value: money(f.revenue) },
      { label: "Year-1 operating profit, EBIT (projected)", value: money(f.ebit) },
      { label: "Interest expense (last 12 months)", value: money(f.interest) },
      { label: "Similar companies' P/E: low / middle / high", value: `${multiple(bench.p25)} / ${multiple(bench.median)} / ${multiple(bench.p75)}`, note: "Low and high leave out the top and bottom quarter of similar companies." },
    ],
    extra: {
      ...(reviewedInputs(c) ? { reviewedNote: reviewedNote(reviewedInputs(c)) } : {}), forwardEps: f.eps, forwardNetIncome: f.netIncome, forwardPe, shares, interest: f.interest, assumptions: f.assumptions, reasons, assumptionSource: assumptionSourceText(source) },
  });
}

// ── Summary across methods ───────────────────────────────────────

// How much the methods agree. Uses only methods with a price range.
export function agreement(results, currentPrice) {
  const ranged = results.filter((r) => ok(r.low) && ok(r.high));
  if (!ranged.length) return { text: "No method has produced a price range yet.", overlap: null };
  const within = ranged.filter((r) => position(currentPrice, r.low, r.high) === "within").length;
  const n = ranged.length;
  const priceNote = !ok(currentPrice) ? ""
    : within === 0 ? ` The current price of ${price(currentPrice)} is outside ${n === 1 ? "the range" : `all ${n} ranges`}.`
      : within === n ? ` The current price of ${price(currentPrice)} is within ${n === 1 ? "the range" : `all ${n} ranges`}.`
        : ` The current price of ${price(currentPrice)} is within ${within} of the ${n} ranges.`;
  if (ranged.length === 1) return { text: `Only one method has a range so far: ${price(ranged[0].low)}–${price(ranged[0].high)}.${priceNote}`, overlap: [ranged[0].low, ranged[0].high] };
  const lo = Math.max(...ranged.map((r) => r.low));
  const hi = Math.min(...ranged.map((r) => r.high));
  if (lo <= hi) {
    return { text: `All ${ranged.length} methods overlap between ${price(lo)} and ${price(hi)}, so they broadly agree.${priceNote}`, overlap: [lo, hi] };
  }
  const bases = ranged.map((r) => r.base).filter((v) => ok(v) && v > 0);
  const spread = bases.length > 1 ? Math.max(...bases) / Math.min(...bases) : 1;
  const text = spread <= 1.5
    ? `The methods' central estimates are within 50% of each other, though their ranges don't all overlap.${priceNote}`
    : `The methods disagree a lot: the highest central estimate is ${spread.toFixed(1)}× the lowest. That's common, and a reason to look at the assumptions behind each one.${priceNote}`;
  return { text, overlap: null, spread };
}

// ── Saving ───────────────────────────────────────────────────────

// A saved_valuations row for one method's result.
export function toSavedRow(result) {
  return {
    ticker: result.ticker,
    method: result.method,
    inputs: { inputs: result.inputs, extra: stripLarge(result.extra) },
    results: {
      methodName: result.methodName, companyName: result.companyName, sector: result.sector, industry: result.industry,
      price: result.price, priceTime: result.priceTime,
      low: result.low, base: result.base, high: result.high, fullLow: result.fullLow ?? null, fullHigh: result.fullHigh ?? null,
      position: result.position ?? null, summary: result.summary, warnings: result.warnings, alternative: result.alternative ?? null,
      benchmark: result.benchmark, sources: result.sources, kind: result.kind ?? "range", fit: result.fit ?? null,
      unavailable: !!result.unavailable,
    },
    notes: null,
  };
}

// A saved_valuations row for the summary of several methods.
export function toSavedSummaryRow(ticker, companyName, results, currentPrice) {
  return {
    ticker,
    method: "summary",
    inputs: { methods: results.map((r) => r.method) },
    results: {
      companyName, price: currentPrice,
      runs: results.map((r) => ({ method: r.method, methodName: r.methodName, low: r.low, base: r.base, high: r.high, fullLow: r.fullLow ?? null, fullHigh: r.fullHigh ?? null, summary: r.summary, fit: r.fit ?? null, createdAt: r.createdAt })),
      agreement: agreement(results, currentPrice).text,
    },
    notes: null,
  };
}

function stripLarge(extra = {}) {
  const { sens, ...rest } = extra;
  return rest;
}

// ── Dividend discount model (two-stage) ──────────────────────────

// Dividends per share over the last 12 months, in units of the listed share:
//   one share class: dividends declared per share (× ADS ratio for ADSs)
//   several classes: dividends paid ÷ price-equivalent shares
export function currentDividend(c) {
  const m = c.m || {};
  const multi = Array.isArray(c.share_classes) && c.share_classes.length > 1;
  // Regular dividends only: a special dividend in the last 12 months, or a
  // BDC's supplemental dividends (lib/valuation/traits.js), isn't a
  // dividend the company pays every year.
  const t = c.traits || {};
  const extra = t.specialDividendTtm || t.supplementalDividendsTtm > 0;
  const dps = extra && t.regularDividendPerShareTtm > 0 ? t.regularDividendPerShareTtm : m.dividends_per_share_ttm ?? c.ttm?.dividends_per_share ?? null;
  const reportedPaid = m.dividends_paid_ttm ?? c.ttm?.dividends_paid ?? null;
  const reportedDps = m.dividends_per_share_ttm ?? c.ttm?.dividends_per_share ?? null;
  const paid = extra && reportedDps > 0 && reportedPaid > 0 ? reportedPaid * (dps / reportedDps) : reportedPaid;
  if (!multi && ok(dps) && dps > 0) return dps * (ok(c.ads_ratio) && c.ads_ratio > 0 ? c.ads_ratio : 1);
  const shares = equivalentShares(c);
  return ok(paid) && paid > 0 && shares ? paid / shares : null;
}

// Value per share:
//   D_t = D0 × (1 + g1)^t for t = 1..5
//   terminal value at year 5 = D5 × (1 + g2) ÷ (r − g2)
//   value = Σ D_t ÷ (1 + r)^t + terminal value ÷ (1 + r)^5
// Returns { valid: false } when r ≤ g2 (the formula has no meaning there).
export function ddmValue({ dividend, growth, longTermGrowth, costOfEquity }) {
  const r = costOfEquity;
  const g2 = longTermGrowth;
  if (!(r > g2)) return { valid: false, value: null, years: [] };
  const years = [];
  let pv = 0;
  let d = dividend;
  for (let t = 1; t <= 5; t++) {
    d *= 1 + growth;
    const df = 1 / Math.pow(1 + r, t);
    years.push({ year: t, dividend: d, discountFactor: df, presentValue: d * df });
    pv += d * df;
  }
  const terminal = (d * (1 + g2)) / (r - g2);
  const pvTerminal = terminal / Math.pow(1 + r, 5);
  return { valid: true, value: pv + pvTerminal, years, sumPv: pv, terminal, pvTerminal };
}

// 5×5 grid: cost of equity ±2 points (1-point steps) × long-term growth
// ±1 point (0.5-point steps). Cells where r is less than 2 points above g2
// are errors (skipped in the range).
export function ddmSensitivity(a) {
  const rs = [-2, -1, 0, 1, 2].map((k) => a.costOfEquity + k * 0.01);
  const gs = [-2, -1, 0, 1, 2].map((k) => a.longTermGrowth + k * 0.005);
  const grid = rs.map((r) => gs.map((g) => {
    const v = ddmValue({ ...a, costOfEquity: r, longTermGrowth: g });
    const error = !v.valid || spreadTooThin(r, g);
    return { costOfEquity: r, longTermGrowth: g, error, price: error ? null : v.value };
  }));
  return { costOfEquitySteps: rs, growthSteps: gs, grid };
}


export const DDM_ERROR = "Cost of equity must be above long-term growth: the formula divides by the gap between them, so at or below it the value has no meaning. Raise the cost of equity or lower long-term growth.";

export function dividendFacts(c) {
  const t = c.traits || {};
  const d = currentDividend(c);
  return {
    dividend: d,
    dividendYield: ok(d) && c.price > 0 ? d / c.price : c.m?.dividend_yield ?? null,
    payoutRatio: (t.payoutRatio !== undefined ? t.payoutRatio : c.m?.payout_ratio ?? null),
    growth5y: t.dividendGrowth5y !== undefined ? t.dividendGrowth5y : c.m?.dividend_growth_5y ?? null,
    growth10y: t.dividendGrowth10y !== undefined ? t.dividendGrowth10y : c.m?.dividend_growth_10y ?? null,
  };
}

export function runDdm(c, { assumptions, reasons = {}, source = "history" }) {
  const avail = methodAvailability(c, "ddm");
  if (!avail.ok) return unavailableResult(c, "ddm", avail.reason);
  const facts = dividendFacts(c);
  const a = { dividend: facts.dividend, growth: assumptions.growth, longTermGrowth: assumptions.longTermGrowth, costOfEquity: assumptions.costOfEquity };
  const base = ddmValue(a);
  if (!base.valid) return unavailableResult(c, "ddm", DDM_ERROR);
  const sens = ddmSensitivity(a);
  const range = gridRange(sens.grid.flat().filter((x) => !x.error).map((x) => x.price));
  return makeResult(c, "ddm", {
    ...range, base: base.value,
    usedAI: source === "ai",
    inputs: [
      { label: c.traits?.supplementalDividendsTtm > 0 ? "Regular dividends per share, last 12 months (supplemental dividends left out)" : "Dividends per share, last 12 months", value: price(facts.dividend) },
      { label: "Dividend yield (dividend ÷ price)", value: pct(facts.dividendYield) },
      { label: `Payout ratio (${c.traits?.supplementalDividendsTtm > 0 ? "regular dividends" : "dividends"} ÷ ${payoutDivisor(c.traits, "profit")})`, value: pct(facts.payoutRatio) },
      { label: "Dividend growth per year, last 5 years", value: pct(facts.growth5y) },
      { label: "Dividend growth per year, last 10 years", value: pct(facts.growth10y) },
      { label: "Dividend growth, years 1–5", value: pct(a.growth), note: reasons.growth },
      { label: "Long-term growth (after year 5)", value: pct(a.longTermGrowth), note: reasons.longTermGrowth },
      { label: "Cost of equity (the return shareholders expect)", value: pct(a.costOfEquity), note: reasons.costOfEquity },
      { label: "Present value of dividends, years 1–5", value: price(base.sumPv) },
      { label: "Present value of dividends after year 5", value: price(base.pvTerminal) },
    ],
    extra: { ddm: a, facts, years: base.years, sumPv: base.sumPv, pvTerminal: base.pvTerminal, sens, reasons, assumptionSource: assumptionSourceText(source) },
  });
}

// ── Total payout model (two-stage) ───────────────────────────────

// The yearly cash returned the model starts from: recent-weighted when
// buybacks changed a lot (traits.payoutWeighting), else the 3-year average.
// Falls back to the average for traits stored before the weighting existed.
export function payoutBase(t = {}) {
  return ok(t.totalPayoutBase3) ? t.totalPayoutBase3 : t.totalPayoutAvg3 ?? null;
}

// Plain-English note on how the starting payout was weighted, or null.
export function payoutWeightingNote(t = {}) {
  const w = t.totalPayoutWeighting;
  if (!w || !ok(t.totalPayoutAvg3)) return null;
  const [y0, , y2] = w.years;
  const when = (y) => (y ? `fiscal ${y}` : "the oldest year");
  return `Buybacks went ${w.direction} from ${money(w.buybacksFirst)} in ${when(y0)} to ${money(w.buybacksLast)} in ${y2 ? `fiscal ${y2}` : "the latest year"}, ` +
    `so a plain average would lean on an older level. The latest year counts for half, the year before for a third and the oldest for a sixth. ` +
    `The plain 3-year average is ${money(t.totalPayoutAvg3)}.`;
}

// Cash returned per share: the last 3 fiscal years of dividends paid +
// shares repurchased − shares issued (averaged because buybacks are lumpy,
// weighted toward the latest year when they changed a lot), ÷ today's
// price-equivalent shares.
export function totalPayoutFacts(c) {
  const t = c.traits || {};
  const shares = equivalentShares(c);
  const base = payoutBase(t);
  const perShare = ok(base) && shares ? base / shares : null;
  return {
    payoutPerShare: perShare,
    totalPayoutAvg3: t.totalPayoutAvg3 ?? null,
    totalPayoutBase: base,
    weighted: !!t.totalPayoutWeighting && ok(t.totalPayoutBase3),
    weightingNote: payoutWeightingNote(t),
    dividendShare: t.dividendShareOfReturns3y ?? null,
    payoutRatio: t.totalPayoutRatio3 ?? null,
    payoutYield: ok(perShare) && c.price > 0 ? perShare / c.price : null,
    years: (c.fy || []).slice(-3).map((r) => ({
      fiscalYear: r.fiscal_year,
      dividends: r.dividends_paid ?? null,
      repurchases: r.share_repurchases ?? null,
      issued: r.stock_issued ?? null,
    })),
  };
}

export function runTotalPayout(c, { assumptions, reasons = {}, source = "history", citations = {} }) {
  const avail = methodAvailability(c, "total-payout");
  if (!avail.ok) return unavailableResult(c, "total-payout", avail.reason);
  const facts = totalPayoutFacts(c);
  const a = { dividend: facts.payoutPerShare, growth: assumptions.growth, longTermGrowth: assumptions.longTermGrowth, costOfEquity: assumptions.costOfEquity };
  const base = ddmValue(a);
  if (!base.valid) return unavailableResult(c, "total-payout", DDM_ERROR);
  const sens = ddmSensitivity(a);
  const range = gridRange(sens.grid.flat().filter((x) => !x.error).map((x) => x.price));
  const yearRows = facts.years.map((y) => ({
    label: `Fiscal ${y.fiscalYear}: dividends / buybacks / shares issued`,
    value: `${money(y.dividends)} / ${money(y.repurchases)} / ${money(y.issued)}`,
  }));
  return makeResult(c, "total-payout", {
    ...range, base: base.value,
    usedAI: source === "ai",
    inputs: [
      ...yearRows,
      facts.weighted
        ? { label: "Cash returned per year, last 3 years weighted toward the latest (dividends + buybacks − shares issued)", value: money(facts.totalPayoutBase), note: facts.weightingNote }
        : { label: "Cash returned per year, 3-year average (dividends + buybacks − shares issued)", value: money(facts.totalPayoutAvg3) },
      { label: "Number of shares", value: money(equivalentShares(c), { decimals: 0 }).replace("$", "") },
      { label: "Cash returned per share", value: price(facts.payoutPerShare) },
      { label: "Cash returned ÷ price (yield)", value: pct(facts.payoutYield) },
      { label: "Dividends as a share of cash returned, last 3 years", value: pct(facts.dividendShare) },
      { label: "Cash returned ÷ profit, last 3 years", value: pct(facts.payoutRatio) },
      { label: "Payout growth, years 1–5", value: pct(a.growth), note: reasons.growth },
      { label: "Long-term growth (after year 5)", value: pct(a.longTermGrowth), note: reasons.longTermGrowth },
      { label: "Cost of equity (the return shareholders expect)", value: pct(a.costOfEquity), note: reasons.costOfEquity },
      { label: "Present value of payouts, years 1–5", value: price(base.sumPv) },
      { label: "Present value of payouts after year 5", value: price(base.pvTerminal) },
    ],
    extra: { ddm: a, facts, years: base.years, sumPv: base.sumPv, pvTerminal: base.pvTerminal, sens, reasons, citations, assumptionSource: assumptionSourceText(source) },
  });
}

// ── Justified price-to-book (residual income) ──────────────────

// Value = book value today + the present value of the returns above the
// cost of equity the company earns:
//   long-run ROE L = the industry's median 5-year ROE, but at least r (when
//                    the median is below the cost of equity, fade to r)
//   ROE_t = ROE₀ + (L − ROE₀) × t ÷ 10              (straight-line fade, years 1–10)
//   residual income_t = (ROE_t − r) × B_{t−1}, with B_t = B_{t−1} × (1 + g)
//   after year 10: (L − r) × B₁₀ a year, growing at g forever, worth
//                  (L − r) × B₁₀ ÷ (r − g) at year 10
//   value = B₀ + Σ residual income_t ÷ (1 + r)^t + that terminal value ÷ (1 + r)^10
// Fair P/B = value ÷ B₀. ROE₀ is the company's 5-year average (traits.roeAvg5).
export const RIM_FADE_YEARS = 10;
export const RIM_ROE_STEP = 0.02; // the range: long-run ROE ± 2 points × cost of equity ± 1 point

export function residualIncome({ roe, longRunRoe, growth, costOfEquity, bvps = 1, fadeYears = RIM_FADE_YEARS }) {
  if (!ok(roe) || !ok(growth) || !ok(costOfEquity) || !(costOfEquity > 0) || !(growth > -1) || !(bvps > 0)) return null;
  const target = Math.max(ok(longRunRoe) ? longRunRoe : costOfEquity, costOfEquity);
  const lastingExcess = target - costOfEquity;
  if (lastingExcess > 0 && !(costOfEquity > growth)) return null;
  let book = bvps;
  let pvExcess = 0;
  const years = [];
  for (let t = 1; t <= fadeYears; t++) {
    const roeT = roe + ((target - roe) * t) / fadeYears;
    const excess = (roeT - costOfEquity) * book;
    const pv = excess / Math.pow(1 + costOfEquity, t);
    pvExcess += pv;
    years.push({ year: t, roe: roeT, bookStart: book, residualIncome: excess, pv });
    book *= 1 + growth;
  }
  const terminalValue = lastingExcess > 0 ? (lastingExcess * book) / (costOfEquity - growth) : 0;
  const pvTerminal = terminalValue / Math.pow(1 + costOfEquity, fadeYears);
  const value = bvps + pvExcess + pvTerminal;
  return { value, fairPb: value / bvps, pvExcess, terminalValue, pvTerminal, target, lastingExcess, years };
}

// The industry's median 5-year ROE (sector stats; the sector when the
// industry has too few companies), or null.
export function industryRoe(c) {
  const b = resolveBenchmark(c.stats || [], c, "roe_5y");
  return b && ok(b.median) ? b : null;
}

export const JPB_ERROR = "The cost of equity must be above zero and above growth; otherwise the model gives no meaningful value. Raise the cost of equity or lower growth.";
const JPB_NEGATIVE = "With these assumptions the returns below the cost of equity use up all of today's book value, so the model gives no positive value per share.";

// Where ROE fades to, in a sentence.
function longRunNote(bench, target, r) {
  if (!bench) return `The cost of equity (${pct(r)}), because no industry median return on equity was available: from year 11 the company is assumed to earn just what shareholders expect.`;
  const who = `the ${bench.group_name} median 5-year return on equity (${pct(bench.median)}, ${bench.n} companies)`;
  if (bench.median <= r) return `The cost of equity (${pct(r)}), because ${who} is below it: from year 11 the company is assumed to earn just what shareholders expect.`;
  return `${who[0].toUpperCase()}${who.slice(1)}. From year 11 the company is assumed to keep earning that industry-level return, ${pct(target - r)} points above the cost of equity.`;
}

export function runJustifiedPb(c, { assumptions, reasons = {}, source = "history", citations = {} }) {
  const avail = methodAvailability(c, "justified-pb");
  if (!avail.ok) return unavailableResult(c, "justified-pb", avail.reason);
  const t = c.traits || {};
  const shares = equivalentShares(c);
  const bvps = c.m.total_equity / shares;
  const roe = t.roeAvg5;
  const { growth, costOfEquity } = assumptions;
  const bench = industryRoe(c);
  const longRunRoe = bench?.median ?? null;
  // Preferred holders are paid first (basics.js priorClaims).
  const preferred = (t.owners?.preferred > 0 ? t.owners.preferred : 0) / shares;
  const common = (r) => (r ? { ...r, value: r.value - preferred, fairPb: (r.value - preferred) / bvps } : r);
  const model = common(residualIncome({ roe, longRunRoe, growth, costOfEquity, bvps }));
  if (!model) return unavailableResult(c, "justified-pb", JPB_ERROR);
  if (!(model.value > 0)) return unavailableResult(c, "justified-pb", JPB_NEGATIVE);
  // Range: long-run ROE (industry median, or the cost of equity without one) ± 2 points
  // against cost of equity ± 1 point.
  const centre = longRunRoe ?? costOfEquity;
  const rs = [-1, 0, 1].map((k) => costOfEquity + k * 0.01);
  const roes = [-1, 0, 1].map((k) => centre + k * RIM_ROE_STEP);
  // Cells where the cost of equity is less than 2 points above growth are skipped.
  const grid = rs.map((r) => roes.map((L) => (spreadTooThin(r, growth) ? null : common(residualIncome({ roe, longRunRoe: L, growth, costOfEquity: r, bvps }))?.value ?? null)));
  const range = gridRange(grid.flat());
  const currentPb = c.price > 0 && bvps > 0 ? c.price / bvps : null;
  const sign = (v) => (v < 0 ? "−" : "+");
  return makeResult(c, "justified-pb", {
    ...range, base: model.value,
    usedAI: source === "ai",
    inputs: [
      { label: `Return on equity, average of the last ${t.roeYears} fiscal years`, value: pct(roe) },
      { label: "Book value (total equity, latest balance sheet)", value: money(c.m.total_equity) },
      { label: "Book value per share", value: price(bvps) },
      { label: "Cost of equity (the return shareholders expect)", value: pct(costOfEquity), note: reasons.costOfEquity },
      { label: "Growth per year (g): book value, and the lasting excess return after year 10", value: pct(growth), note: reasons.growth },
      { label: "Long-run return on equity (where ROE fades to)", value: pct(model.target), note: longRunNote(bench, model.target, costOfEquity) },
      {
        label: `Return on equity, years 1–${RIM_FADE_YEARS}`,
        value: model.years.map((y) => pct(y.roe)).join(", "),
        note: `Fades in a straight line from the ${t.roeYears}-year average (${pct(roe)}) to the long-run ${pct(model.target)} by year ${RIM_FADE_YEARS}, because unusually high or low returns tend to drift toward what the industry earns.`,
      },
      { label: `Present value of returns above the cost of equity, years 1–${RIM_FADE_YEARS}, per share`, value: model.years.map((y) => price(y.pv)).join(", ") },
      {
        label: "Present value of returns above the cost of equity after year 10, per share",
        value: price(model.pvTerminal),
        note: model.lastingExcess > 0
          ? `${pct(model.lastingExcess)} points above the cost of equity on book value growing ${pct(growth)} a year, forever, converted into today's money.`
          : "None: after year 10 the company is assumed to earn just its cost of equity.",
      },
      ...(preferred > 0 ? [{ label: "Less: preferred stock, per share", value: price(-preferred), note: `${money(t.owners.preferred)} on the balance sheet. Preferred shareholders are paid before common ones, so it isn't part of a common share's value.` }] : []),
      { label: `Value per share: book value + years 1–10 + after year 10${preferred > 0 ? " − preferred stock" : ""}`, value: `${price(bvps)} ${sign(model.pvExcess)} ${price(Math.abs(model.pvExcess))} + ${price(model.pvTerminal)}${preferred > 0 ? ` − ${price(preferred)}` : ""} = ${price(model.value)}` },
      { label: "Fair price-to-book (value ÷ book value)", value: multiple(model.fairPb) },
      { label: "Price-to-book at the current price", value: multiple(currentPb) },
      { label: "Low and high", value: `long-run ROE ${pct(roes[0])}–${pct(roes[2])} × cost of equity ${pct(rs[0])}–${pct(rs[2])}`, note: "The 25th and 75th percentiles of the nine values when the long-run return on equity moves 2 points either way and the cost of equity 1 point either way; the lowest and highest are shown as the full range of scenarios." },
    ],
    extra: {
      jpb: {
        roe, growth, costOfEquity, bvps, preferred, longRunRoe, target: model.target, industry: bench ? { group: bench.group_name, n: bench.n, median: bench.median } : null,
        fair: model.fairPb, value: model.value, pvExcess: model.pvExcess, pvTerminal: model.pvTerminal, years: model.years, fadeYears: RIM_FADE_YEARS, currentPb,
        sens: { rs, roes, grid },
      },
      roeYears: t.roeYears, reasons, citations, assumptionSource: assumptionSourceText(source),
    },
  });
}

// ── Cycle-average P/E ────────────────────────────────────────────

export const CYCLE_MIN_YEARS = 7;

// Profit at the company's average net margin over the last 10 fiscal years:
//   normalized net income = average net margin × revenue (last 12 months)
//   normalized EPS = normalized net income ÷ price-equivalent shares
//   cycle-average P/E = price ÷ normalized EPS
// The range applies the peer P/E percentiles to normalized net income.
export function cycleAverageEarnings(c) {
  const rows = (c.fy || []).filter((r) => ok(r.revenue) && r.revenue > 0 && ok(r.net_income)).slice(-10);
  if (rows.length < CYCLE_MIN_YEARS) return { years: rows.length, avgMargin: null };
  const avgMargin = rows.reduce((s, r) => s + r.net_income / r.revenue, 0) / rows.length;
  const normalized = avgMargin * (c.m?.revenue_ttm ?? 0);
  const shares = sharesForValue(c);
  return { years: rows.length, avgMargin, normalized, eps: shares ? normalized / shares : null, firstYear: rows[0].fiscal_year, lastYear: rows[rows.length - 1].fiscal_year };
}

export function runCyclePe(c) {
  const avail = methodAvailability(c, "cycle-pe");
  if (!avail.ok) return unavailableResult(c, "cycle-pe", avail.reason);
  const e = cycleAverageEarnings(c);
  if (e.avgMargin === null) {
    return unavailableResult(c, "cycle-pe", `This method averages profit margins over about ten years, and only ${e.years} years of results are available.`);
  }
  if (!(e.avgMargin > 0)) return unavailableResult(c, "cycle-pe", "The average profit margin over the last ten years isn't positive, so there's no typical profit to compare with.");
  const bench = benchmarkFor(c, "pe");
  if (!bench) return unavailableResult(c, "cycle-pe", noPeersReason(c, "cycle-pe"));
  const shares = sharesForValue(c);
  const ctx = { basis: "equity", shares };
  const cyclePe = c.price / e.eps;
  return makeResult(c, "cycle-pe", {
    low: impliedPrice(bench.p25, e.normalized, ctx),
    base: impliedPrice(bench.median, e.normalized, ctx),
    high: impliedPrice(bench.p75, e.normalized, ctx),
    benchmark: bench,
    inputs: [
      { label: `Average net margin, fiscal ${e.firstYear}–${e.lastYear} (${e.years} years)`, value: pct(e.avgMargin) },
      { label: "Revenue (last 12 months)", value: money(c.m.revenue_ttm) },
      { label: "Profit at the average margin", value: money(e.normalized) },
      { label: "Earnings per share at the average margin", value: price(e.eps) },
      { label: "Cycle-average P/E at the current price", value: multiple(cyclePe) },
      { label: "Trailing P/E, for comparison", value: multiple(c.m.pe), ...(c.m.core_earnings?.adjusted ? { note: `${oneTimeHeadline(c.m.core_earnings)}.` } : {}) },
      { label: "Similar companies' P/E: low / middle / high", value: `${multiple(bench.p25)} / ${multiple(bench.median)} / ${multiple(bench.p75)}`, note: "Low and high leave out the top and bottom quarter of similar companies." },
    ],
    extra: { quantity: e.normalized, quantityLabel: "Profit at the 10-year average net margin", basis: "equity", debt: 0, cash: 0, shares, companyMultiple: cyclePe, avgMargin: e.avgMargin, years: e.years },
  });
}
