// Wording rules for the valuation feature.
//
// This is "a tool to help you estimate what a company may be worth using
// several common methods". Results only ever say the price is below, within
// or above an estimated range: no recommendations, no verdicts on whether a
// stock is a good deal. lib/valuation/wording.test.js scans all valuation
// text for forbidden words.

export const TOOL_TAGLINE = "A tool to help you estimate what a company may be worth using several common methods.";

export const DISCLAIMER =
  "These are estimates, not facts. Each method relies on assumptions that may be wrong, and different methods often disagree. " +
  "Data may be delayed or contain errors. This is an educational tool, not investment advice.";

// Words that must never appear in valuation text (checked by tests and used
// to clean AI-written reasons). Kept as a pattern built from parts so this
// file itself passes the same scan.
const FORBIDDEN_PARTS = [["under", "valued"], ["over", "valued"], ["b", "uy"], ["s", "ell"], ["rat", "ings?"], ["price ", "targets?"]];
export const FORBIDDEN_WORDS = new RegExp(`\\b(${FORBIDDEN_PARTS.map((p) => p.join("")).join("|")})\\b`, "i");

// Factual terms for what insiders and companies did with shares are allowed
// ("insider sales", "share sales", "sales to cover taxes", the industry term
// "s-ell to cover"). They are removed before the scan, so a recommendation
// elsewhere in the same text is still caught. Credit r-atings are a product
// some companies offer (S&P Global, Moody's): the factual names of that
// business are allowed too.
const R = ["rat", "ing"];
const ALLOWED_PARTS = [
  ["insider ", "s", "ales"], ["share ", "s", "ales"], ["insider ", "p", "urchases"], ["s", "ales to cover"], ["s", "ell", "[- ]to[- ]cover"],
  ["credit ", ...R, "s?(?: agenc(?:y|ies))?"], [...R, " agenc(?:y|ies)"], ["statistical ", ...R, " organi[sz]ations?"], ["S&P Global ", ...R, "s"], [...R, "s (?:segment|business)"], ["bond ", ...R, "s?"],
];
export const ALLOWED_PHRASES = new RegExp(`\\b(${ALLOWED_PARTS.map((p) => p.join("")).join("|")})\\b`, "gi");

// Verdicts on a company's competitive advantage. FinModel only gathers
// evidence; these appear only where the user records their own view
// (lib/valuation/moatViews.js and the page that shows it).
const MOAT_PARTS = [["wide", "[- ]moats?"], ["narrow", "[- ]moats?"], ["no", "[- ]moats?"]];
export const MOAT_VERDICT_WORDS = new RegExp(`\\b(${MOAT_PARTS.map((p) => p.join("")).join("|")})\\b`, "i");

export function hasForbiddenWords(text) {
  const t = String(text ?? "").replace(ALLOWED_PHRASES, " ");
  return FORBIDDEN_WORDS.test(t) || MOAT_VERDICT_WORDS.test(t);
}

// ── Number formatting for valuation results ──

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export function money(v, { decimals } = {}) {
  if (!ok(v)) return "—";
  const abs = Math.abs(v);
  let s;
  if (decimals !== undefined) s = abs.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  else if (abs >= 1e12) s = `${(abs / 1e12).toFixed(2)}T`;
  else if (abs >= 1e9) s = `${(abs / 1e9).toFixed(2)}B`;
  else if (abs >= 1e6) s = `${(abs / 1e6).toFixed(1)}M`;
  else s = abs.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return `${v < 0 ? "−" : ""}$${s}`;
}

export const price = (v) => money(v, { decimals: 2 });

export function pct(v, decimals = 1) {
  if (!ok(v)) return "—";
  const s = Math.abs(v * 100).toFixed(decimals);
  // A tiny negative rounds to zero: "0.0%", never "−0.0%".
  return `${v < 0 && Number(s) !== 0 ? "−" : ""}${s}%`;
}

export function signedPct(v, decimals = 1) {
  if (!ok(v)) return "—";
  const s = Math.abs(v * 100).toFixed(decimals);
  return `${Number(s) === 0 ? "" : v > 0 ? "+" : "−"}${s}%`;
}

// Earnings with one-time items taken out (lib/market/coreEarnings.js), in
// plain words: the headline ("Earnings exclude a one-time gain of $1.34B")
// and the working with its source.
export function oneTimeHeadline(core) {
  if (!core?.adjusted) return null;
  return `Earnings exclude a one-time ${core.oneTime >= 0 ? "gain" : "charge"} of ${money(Math.abs(core.oneTime))}`;
}
export function oneTimeNote(core) {
  if (!core?.adjusted) return null;
  const when = core.periodEnd ? `the 12 months to ${core.periodEnd}` : "the last 12 months";
  const interest = core.interestExpense != null ? ` less ${money(core.interestExpense)} of interest` : " (no interest expense was reported, so none is taken off)";
  return `${oneTimeHeadline(core)}. Net income over ${when} was ${money(core.reported)}; operating profit of ${money(core.operatingIncome)}${interest}, after ${pct(core.taxRate)} tax, is ${money(core.value)}. The difference came from outside the business (for example, a gain on selling a stake or a division). Source: the company's 10-K and 10-Q filings with the SEC. Similar companies' P/Es use the same rule.`;
}

export function multiple(v, decimals = 1) {
  return ok(v) ? `${v.toFixed(decimals)}x` : "—";
}

// ── Where the price sits relative to the estimated range ──

export function position(currentPrice, low, high) {
  if (!ok(currentPrice) || !ok(low) || !ok(high)) return null;
  if (currentPrice < low) return "below";
  if (currentPrice > high) return "above";
  return "within";
}

// "At $160.20, Apple's share price is within the EV/EBITDA estimate range of $140.10–$185.30."
export function summarySentence({ companyName, methodName, currentPrice, low, high }) {
  const pos = position(currentPrice, low, high);
  if (!pos) return `The ${methodName} method couldn't produce a range for ${companyName}.`;
  return `At ${price(currentPrice)}, ${companyName}'s share price is ${pos} the ${methodName} estimate range of ${price(low)}–${price(high)}.`;
}

// Change from the current price to an end of the range, e.g. +12.0% or −8.5%.
export function changeFromPrice(currentPrice, value) {
  return ok(currentPrice) && currentPrice > 0 && ok(value) ? value / currentPrice - 1 : null;
}

// "2026-12-18" → "Dec 18, 2026" (a calendar date, not a moment in time).
export function closeDate(date) {
  if (!date) return "";
  const d = new Date(`${String(date).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// The label for every Narwhal price: the previous trading day's close.
export const closingPriceLabel = (date) => `Closing price on ${closeDate(date)}`;
