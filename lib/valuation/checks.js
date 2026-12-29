// Red flags: automatic checks on every company and every result, so no
// number is shown with more confidence than its inputs deserve.
// Documented in docs/valuation.md, "Checks and red flags".
//
// Each flag: { code, severity, methods, message, details }
//   severity  "note": the result is shown with the message next to it
//             "hide": the input is clearly broken, so the method isn't shown
//   methods   the method ids it applies to (null: every method)
//   message   plain words for the page: what looks unusual and why
//
// Data checks (dataChecks) run on the server when a company is opened; the
// second-source comparison needs financials.dev, which only the server
// calls. Result checks (resultChecks) run wherever a result is made, so
// they follow the user's own assumptions too.

import { equivalentShares } from "./basics.js";
import { SPINOFF_MESSAGE } from "../market/spinoffs.js";
import { wholeRatio } from "../market/splits.js";
import { explainsShareChange } from "../market/shareChange.js";
import { activeDeal } from "./deals.js";
import { factFlags } from "./factChecks.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export const PRICE_BAND = { low: 0.25, high: 4 };       // base ÷ closing price
export const SECOND_SOURCE_TOLERANCE = 0.01;            // 1%
export const SECOND_SOURCE_HIDE = 0.25;                 // 25% apart: one of the two is wrong
export const COVER_TOLERANCE = 0.02;                    // 2%
export const CASH_FLOW_GAP = { low: 0.5, high: 2 };     // DCF year 1 ÷ actual free cash flow
export const STALE_DAYS = 45;                           // newer report period than our figures
export const SCOPE_TOLERANCE = 0.1;                     // second source's sales this far apart: another business
export const SHARE_CHANGE_MAX = 0.1;                    // since the 10-K cover page, when nothing explains it
export const SPLIT_SIZE = 0.3;                          // share change this big: split, reverse split or spin-off

// An oil and gas producer spending under a quarter of its depreciation isn't
// drilling, which none of them stop doing for a year: the figure read is
// other equipment only (EOG: $0.53B against $4.97B).
export const OIL_PRODUCER = "Oil & Gas Exploration & Production";
export const DRILLING_MIN_SHARE = 0.25;

// Methods by what they use. "Per share": every method that divides by shares.
export const EV_BRIDGE = ["dcf", "reverse-dcf", "ev-ebitda", "ev-sales"];
export const PROJECTION = ["dcf", "reverse-dcf", "forward-pe"];
export const PER_SHARE = ["dcf", "reverse-dcf", "pe", "forward-pe", "ev-ebitda", "ev-sales", "ddm", "total-payout", "cycle-pe", "pb", "justified-pb"];

// Debt that couldn't be read is never counted as zero.
export const DEBT_UNREAD = "Debt on the latest balance sheet couldn't be read from the SEC data. Without it, the step from the value of the business to the value of its shares would be wrong, so these methods aren't shown.";

// "$9.47B", "-$1.2M"
export function money(v) {
  if (!ok(v)) return "not available";
  const a = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (a >= 1e12) return `${sign}$${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}
const count = (v) => (ok(v) ? `${(v / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })} million` : "not available");
const pctText = (x) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0).replace(/^-(?=0(\.0)?$)/, "")}%`;

// Relative difference, measured against the larger of the two.
export function relDiff(a, b) {
  if (!ok(a) || !ok(b)) return null;
  if (a === b) return 0;
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
}

const flag = (code, severity, methods, message, details = null) => ({ code, severity, methods, message, details });

// ── Inputs: missing, zero, or negative where that makes no sense ──

export function inputChecks(c) {
  const m = c.m || {};
  const t = c.ttm || {};
  const out = [];
  if (c.is_financial) {
    // Banks and insurers: book value and dividends drive their methods.
    if (ok(m.total_equity) && m.total_equity <= 0) {
      out.push(flag("equity_not_positive", "hide", ["pb", "justified-pb"], `Book value (total equity) is ${money(m.total_equity)} on the latest balance sheet. A bank or insurer with no positive book value can't be valued on it.`));
    }
  } else {
    if (!ok(m.revenue_ttm) || m.revenue_ttm <= 0) {
      out.push(flag("revenue_missing", "hide", [...PROJECTION, "ev-sales", "cycle-pe"], ok(m.revenue_ttm)
        ? `Revenue over the last twelve months is ${money(m.revenue_ttm)}, so there's nothing to project or compare sales with.`
        : "Revenue over the last twelve months isn't in the SEC data, so there's nothing to project or compare sales with."));
    }
    if (!ok(m.cash)) {
      out.push(flag("cash_missing", "hide", EV_BRIDGE, "Cash isn't in the SEC data for the latest balance sheet. Without it, the step from the value of the business to the value of its shares would be wrong, so these methods aren't shown."));
    } else if (m.cash < 0 || (ok(m.short_term_investments) && m.short_term_investments < 0)) {
      out.push(flag("cash_negative", "hide", EV_BRIDGE, `Cash on the latest balance sheet reads as ${money(m.cash)}, which can't be right, so these methods aren't shown.`));
    }
    if (ok(m.total_debt) && m.total_debt < 0) {
      out.push(flag("debt_negative", "hide", EV_BRIDGE, `Total debt reads as ${money(m.total_debt)}, which can't be right, so these methods aren't shown.`));
    } else if (m.total_debt == null) {
      // Null means the debt couldn't be read (a balance sheet without debt is
      // stored as 0), so counting it as zero would overstate the value.
      out.push(flag("debt_missing", "hide", EV_BRIDGE, DEBT_UNREAD));
    }
    if (ok(t.capex) && t.capex < 0) {
      out.push(flag("capex_negative", "hide", PROJECTION, `Capital spending over the last twelve months reads as ${money(t.capex)}, which can't be right, so the projection isn't shown.`));
    } else if (!ok(t.capex) && !ok(recastShares(c)?.capex)) {
      // A projection with capital spending guessed as depreciation can be far
      // off for a company building out (NextEra spends several times its
      // depreciation), so the DCFs aren't shown.
      out.push(flag("capex_missing", "hide", ["dcf", "reverse-dcf"], "Capital spending over the last twelve months isn't in the SEC data (some companies report it only by segment). The cash-flow projection depends on it, so it isn't shown."));
    } else if (c.industry === OIL_PRODUCER && ok(t.capex) && ok(t.d_and_a) && t.capex < DRILLING_MIN_SHARE * t.d_and_a) {
      out.push(flag("capex_without_drilling", "hide", ["dcf", "reverse-dcf"], `Its capital spending reads as ${money(t.capex)} over the last twelve months, against ${money(t.d_and_a)} of depreciation. For a company that has to keep drilling, that almost certainly leaves out the money spent on wells, so the cash-flow projection isn't shown.`));
    }
    if (ok(t.d_and_a) && t.d_and_a < 0) {
      out.push(flag("da_negative", "hide", PROJECTION, `Depreciation over the last twelve months reads as ${money(t.d_and_a)}, which can't be right, so the projection isn't shown.`));
    }
  }
  // A newer report than the one the figures come from (SEC company facts can
  // lag, e.g. for companies that file jointly with a subsidiary).
  const lag = c.lastPeriodEnd && m.period_end ? (Date.parse(c.lastPeriodEnd) - Date.parse(m.period_end)) / 86400000 : 0;
  if (lag > STALE_DAYS) {
    out.push(flag("figures_out_of_date", "note", null,
      `These figures are from the report for the period ending ${m.period_end}. The company has filed a newer report (period ending ${c.lastPeriodEnd}) that isn't in FinModel's data yet, so the last ${Math.round(lag / 30)} months of changes aren't included.`,
      { periodEnd: m.period_end, lastPeriodEnd: c.lastPeriodEnd, days: Math.round(lag) }));
  }
  // A dividend per share but no dividends line: total payout would count the
  // dividends as zero (Hubbell and Viatris tag theirs as something else).
  const unread = (c.fy || []).slice(-3).filter((r) => r.dividends_per_share > 0 && !ok(r.dividends_paid));
  if (unread.length) {
    out.push(flag("dividends_missing", "hide", ["total-payout"], `The company paid dividends per share in fiscal ${unread.map((r) => r.fiscal_year).join(", ")}, but the total it paid isn't in the SEC data. Counting it as zero would be wrong, so total payout isn't shown.`));
  }
  if (ok(m.dividends_per_share_ttm) && m.dividends_per_share_ttm < 0) {
    out.push(flag("dividend_negative", "hide", ["ddm"], "Dividends per share read as negative, which can't be right."));
  }
  const shares = equivalentShares(c);
  if (ok(m.shares_outstanding) && m.shares_outstanding <= 0) {
    out.push(flag("shares_not_positive", "hide", PER_SHARE, "Shares outstanding read as zero or negative, so no value per share can be worked out."));
  } else if (c.price > 0 && !shares) {
    out.push(flag("shares_missing", "hide", PER_SHARE, "The number of shares outstanding isn't available, so no value per share can be worked out."));
  }
  return out;
}

// A split since the latest filing whose ratio couldn't be confirmed from the
// company's own notice (lib/market/recentSplits.js): the price is from after
// it and the share count from before, so nothing per share is shown.
export function splitChecks(c) {
  const s = c.splitUnconfirmed;
  if (!s) return [];
  if (s.shareDividend) {
    return [flag("split_unconfirmed", "hide", PER_SHARE,
      `This company gave shareholders new ${s.class ? `Class ${s.class} ` : ""}shares around ${s.effective}. Its latest reported share count doesn't include them yet, so values per share aren't shown until a report does.`,
      { effective: s.effective, url: s.url ?? null })];
  }
  return [flag("split_unconfirmed", "hide", PER_SHARE,
    `This company's shares were split (or combined) around ${s.effective}, after its latest quarterly report. The exact effect on its share count couldn't be confirmed from its SEC filings, so values per share aren't shown until it files its next report.`,
    { effective: s.effective, url: s.url ?? null })];
}

// ── Shares: the count used against the SEC cover page ──
//
// The count used is the price-equivalent count (market cap ÷ price). For a
// company with one share class and no ADS it must match the latest cover
// page; with several classes or an ADS, the classes are converted at their
// prices, so the 10-K comparison below is the check that applies.
// Compared with the latest 10-K cover page as well. A real change (buybacks,
// new shares, a merger, a split) isn't a problem and raises nothing. Only a
// change of more than 10% that none of these explains is flagged
// (traits.shareChange, lib/market/shareChange.js).
export function shareChecks(c) {
  const out = [];
  const m = c.m || {};
  const used = equivalentShares(c);
  const cover = m.shares_outstanding;
  const single = !(Array.isArray(c.share_classes) && c.share_classes.length > 1) && !(c.ads_ratio > 0);
  if (single && ok(used) && ok(cover) && cover > 0) {
    const d = relDiff(used, cover);
    if (d > COVER_TOLERANCE) {
      out.push(flag("shares_vs_cover", d > SECOND_SOURCE_HIDE ? "hide" : "note", PER_SHARE,
        `The share count used (${count(used)}) differs by ${pctText(d)} from the ${count(cover)} on the latest SEC cover page${m.shares_as_of ? ` (${m.shares_as_of})` : ""}. Values per share depend directly on it.`,
        { used, cover, diff: d }));
    }
  }
  const k = c.shares10k;
  if (k && ok(k.shares) && k.shares > 0 && ok(cover) && cover > 0 && k.asOf !== m.shares_as_of) {
    const d = relDiff(cover, k.shares);
    // A whole split ratio that explains the whole change: no flag.
    const splitOnly = relDiff(cover, tenKOnCoverBasis(k.shares, cover).tenK) <= COVER_TOLERANCE;
    const up = cover > k.shares;
    const explained = splitOnly || (up && !!activeDeal(c)) || !!explainsShareChange(c.traits?.shareChange, { before: k.shares, now: cover, price: c.price });
    if (d > SHARE_CHANGE_MAX && !explained) {
      const why = d > SPLIT_SIZE
        ? "A change this large usually means a stock split, a reverse split or a share exchange. The price and the share count must both be from after it; if they aren't, values per share are off by the same ratio."
        : `We didn't find ${up ? "new shares or a merger" : "buybacks"} in its filings that explain${up ? "" : "s"} it.`;
      out.push(flag("shares_vs_10k", "note", PER_SHARE,
        `Shares outstanding are ${pctText(d)} ${up ? "higher" : "lower"} than on the latest 10-K cover page (${count(k.shares)} on ${k.asOf}; now ${count(cover)}). ${why}`,
        { cover, tenK: k.shares, tenKAsOf: k.asOf, diff: d }));
    }
  }
  return out;
}

// A stock split or reverse split since the 10-K: a change of more than
// SPLIT_SIZE that is within 3% of a whole split ratio (2-for-1, 1-for-10,
// ...; lib/market/splits.js). The 10-K count is put on the new basis; when
// that leaves a change within COVER_TOLERANCE, the split explains it and
// nothing is flagged (the price and the cover count are both from after
// it). Otherwise the flag reports the change as filed, without naming a
// split it can't confirm (a merger can double a share count too). The
// pipeline already restates the 10-K count when the filings confirm a
// split; this covers rows stored before that and splits the filings don't
// confirm yet (often reverse splits of very small companies).
export function tenKOnCoverBasis(tenK, cover) {
  if (!(tenK > 0) || !(cover > 0) || relDiff(cover, tenK) <= SPLIT_SIZE) return { tenK, split: null };
  const r = wholeRatio(cover / tenK);
  return r === 1 ? { tenK, split: null } : { tenK: tenK * r, split: r };
}


// ── Second source: financials.dev against FinModel's SEC figures ──
//
// `second` is { ttm: { state, data } } from lib/market/financialsDev.js.
// Compared only when both describe the same period: the latest twelve
// months ending on the same date (free cash flow) and the same balance
// sheet date (cash, debt, shares).
export function secondSourceChecks(c, second) {
  const out = [];
  const s = second?.ttm;
  if (!s || s.state !== "ok" || !s.data) return out;
  const fd = s.data;
  const m = c.m || {};
  if (fd.end !== m.balance_sheet_date && fd.end !== m.period_end) return out;
  const rows = [];
  const add = (key, label, ours, theirs, methods) => {
    const d = relDiff(ours, theirs);
    if (d === null) return;
    // Two tiny figures (under $5M) aren't worth a flag.
    if (Math.max(Math.abs(ours), Math.abs(theirs)) < 5e6 && key !== "shares") return;
    if (d > SECOND_SOURCE_TOLERANCE) rows.push({ key, label, ours, theirs, diff: d, methods });
  };
  const sameTtm = fd.end === m.period_end;
  const sameBs = fd.end === m.balance_sheet_date;
  // Free cash flow is compared only when both sources describe the same
  // business: sales for the same twelve months more than SCOPE_TOLERANCE
  // apart mean one of them still includes a business that was spun off or
  // sold (Honeywell: $20.2B recast to the remaining business against $33.6B
  // for the whole company before its spin-off), so the gap says nothing
  // about either figure.
  if (!c.is_financial && sameTtm && !differentScope(m, fd)) add("fcf", "Free cash flow (last 12 months)", m.fcf_ttm, fd.free_cash_flow, ["dcf", "reverse-dcf"]);
  if (sameBs) {
    if (!c.is_financial) {
      add("cash", "Cash", m.cash, fd.cash, EV_BRIDGE);
      // Compared only when both have a debt figure: the second source leaves
      // it blank for many companies, and ours is null when it couldn't be
      // read (debt_missing hides the methods then).
      // FinModel's debt includes finance leases (lib/market/xbrl.js); a
      // source that follows the company's own debt lines may leave them out,
      // so borrowings alone are compared when that is the closer match.
      if (ok(fd.total_debt) && ok(m.total_debt)) {
        const fl = c.traits?.financeLeases;
        const leases = fl && fl.date === m.balance_sheet_date && fl.value > 0 ? fl.value : 0;
        const ours = m.total_debt;
        const closer = leases && relDiff(ours - leases, fd.total_debt) < relDiff(ours, fd.total_debt) ? ours - leases : ours;
        add("debt", "Total debt", closer, fd.total_debt, EV_BRIDGE);
      }
    }
    // Balance-sheet share count, single-class companies (others report per class).
    const single = !(Array.isArray(c.share_classes) && c.share_classes.length > 1) && !(c.ads_ratio > 0);
    const ours = m.shares_outstanding;
    // A second source still on the count from before a stock split or
    // reverse split (a whole ratio apart) is put on the new basis first.
    if (single && ok(ours) && ok(fd.shares_outstanding)) add("shares", "Shares outstanding", ours, tenKOnCoverBasis(fd.shares_outstanding, ours).tenK, PER_SHARE);
  }
  for (const r of rows) {
    const what = r.key === "shares" ? `${count(r.ours)} in FinModel's SEC data and ${count(r.theirs)} in a second data source (financials.dev)`
      : `${money(r.ours)} in FinModel's SEC data and ${money(r.theirs)} in a second data source (financials.dev)`;
    const severity = r.diff > SECOND_SOURCE_HIDE ? "hide" : "note";
    const tail = severity === "hide"
      ? "That's too far apart to say which is right, so the methods that use it aren't shown until it's checked."
      : r.key === "debt"
        ? "Sources sometimes count leases or short-term borrowing differently; the SEC figure is used."
        : "The SEC figure is used.";
    out.push(flag(`second_source_${r.key}`, severity, r.methods, `${r.label}: ${what}, ${pctText(r.diff)} apart. ${tail}`,
      { ours: r.ours, theirs: r.theirs, diff: r.diff, period: fd.end }));
  }
  return out;
}

// The second source's twelve months cover a different business from ours
// (sales more than SCOPE_TOLERANCE apart). Unknown sales: assumed the same.
export function differentScope(m, fd) {
  const d = relDiff(m?.revenue_ttm, fd?.revenue);
  return d !== null && d > SCOPE_TOLERANCE;
}

// Everything known about the company's data, before any method runs.
export function dataChecks(c, second = null) {
  const fromSecond = secondSourceChecks(c, second);
  const facts = factFlags(c).map((f) => flag("fact_not_confirmed", "hide", f.methods, f.message, f.details));
  return [...facts, ...splitChecks(c), ...spinOffChecks(c), ...ffoCashChecks(c), ...inputChecks(c), ...shareChecks(c), ...fromSecond];
}

// ── A REIT's funds from operations far above its operating cash flow ──
//
// traits.ffoAboveCashFlow (lib/valuation/traits.js): FFO more than 1.5
// times operating cash flow over the last 12 months or three years. The
// payout checks then use operating cash flow; every result gets the note.
export const FFO_CASH_MESSAGE = "Check this result: this company's reported profits are far above the cash its business brought in, which can mean a one-time gain is included.";
export function ffoCashChecks(c) {
  const x = c.traits?.ffoAboveCashFlow;
  if (!x) return [];
  const parts = [];
  if (x.over !== "3y" && ok(x.ffoTtm)) parts.push(`over the last 12 months, ${money(x.ffoTtm)} of funds from operations against ${money(x.cashFlowTtm)} of operating cash flow`);
  if (x.over !== "ttm" && ok(x.ffo3y)) parts.push(`over the last three years, ${money(x.ffo3y)} against ${money(x.cashFlow3y)}`);
  const detail = parts.length ? ` Funds from operations against operating cash flow: ${parts.join("; ")}. The dividend checks use operating cash flow instead.` : "";
  return [flag("ffo_above_cash_flow", "note", null, `${FFO_CASH_MESSAGE}${detail}`, x)];
}

// ── Spin-offs: past figures of a company that is now smaller ──
//
// A large business spun off or sold in the last 3 years, without recast
// figures for the years before (lib/market/spinoffs.js): every result
// rests on past figures that include the business that left.
export function spinOffChecks(c) {
  const s = c.traits?.spinOff;
  if (!s || s.recast) return [];
  const when = s.filed ? ` The ${s.form || "filing"} of ${s.filed} restated sales for ${s.start} to ${s.end} from ${money(s.before)} to ${money(s.after)} after discontinued operations were taken out; earlier periods weren't restated.` : "";
  return [flag("spin_off_not_recast", "note", null, `${SPINOFF_MESSAGE}${when}`, { filed: s.filed, drop: s.drop })];
}

// The latest year-to-date shares of sales on the new basis after a spin-off
// with recast figures (pipeline/recasts.json): until the next 10-K, the only
// cash flow figures for the business that remains. { months, end, capex,
// daPct, capexPct } or null.
export function recastShares(c) {
  const y = c.traits?.recast?.ytd;
  if (!y || !(y.revenue > 0)) return null;
  const share = (v) => (ok(v) ? v / y.revenue : null);
  return { months: y.months, start: y.start, end: y.end, capex: y.capex, daPct: share(y.d_and_a), capexPct: share(y.capex) };
}

// ── Results ──

// The base value against the closing price, and for the DCF its first-year
// cash flow against the free cash flow the company actually generated.
export function resultChecks(c, r) {
  const out = [];
  if (!r || r.unavailable || r.kind === "growth") return out;
  // A method labelled "Doesn't fit" already says why its estimate can be
  // far from the price (a dividend model for a company that pays out 12% of
  // its profit), so the gap is expected and isn't flagged again.
  if (ok(r.base) && c.price > 0 && c.fit?.[r.method]?.label !== "no") {
    const ratio = r.base / c.price;
    if (ratio < PRICE_BAND.low || ratio > PRICE_BAND.high) {
      const low = ratio < PRICE_BAND.low;
      out.push(flag("far_from_price", "note", [r.method],
        `This estimate is ${low ? `under a quarter of` : `more than four times`} the closing price (${ratio < 0.1 ? "less than 10%" : `${Math.round(ratio * 100)}%`} of it). A gap this large usually means an input or an assumption doesn't fit this company, for example a one-off year, an unusual business, or a figure that is wrong. Check the inputs before relying on it.`,
        { base: r.base, price: c.price, ratio }));
    }
  }
  const y1 = r.extra?.year1Fcf;
  const actual = c.m?.fcf_ttm;
  if (r.method === "dcf" && ok(y1) && ok(actual) && actual > 0) {
    const ratio = y1 / actual;
    if (ratio < CASH_FLOW_GAP.low || ratio > CASH_FLOW_GAP.high) {
      out.push(flag("dcf_cash_flow_gap", "note", ["dcf"],
        `The model's first-year free cash flow (${money(y1)}) is ${ratio < 1 ? "less than half" : "more than double"} what the company generated over the last twelve months (${money(actual)}, SEC cash flow statement). The model builds cash flow from margins, capital spending and working capital; a gap this big means one of them doesn't match this company's recent year.`,
        { year1: y1, actual, ratio }));
    }
  }
  return out;
}

// The flags that apply to one method, data checks first.
export function flagsFor(c, methodId) {
  return (c?.checks || []).filter((f) => !f.methods || f.methods.includes(methodId));
}

// The first "hide" flag for a method, if any.
export function hidingFlag(c, methodId) {
  return flagsFor(c, methodId).find((f) => f.severity === "hide") || null;
}
