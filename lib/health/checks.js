// Weekly data health checks (scripts/health-check.mjs gathers the data;
// these decide). Each returns { id, status: ok | warn | fail, summary, details }.
// Any warn or fail opens a GitHub issue (.github/workflows/health.yml).

import { tradingDaysBetween } from "../market/staleness.js";
import { modelLabel } from "../ai/config.js";
import { industryUnlikeSector, MIN_CUSTOM_PEERS } from "../valuation/peers.js";

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const daysAgo = (t, now) => (now.getTime() - Date.parse(t)) / DAY;
const list = (xs, n = 10) => xs.slice(0, n).join(", ") + (xs.length > n ? ` and ${xs.length - n} more` : "");

export const LIMITS = {
  priceTradingDays: 3,   // prices older than this many trading days
  nightlyGapDays: 3,     // nightly runs Tuesday to Saturday: never 3+ days apart
  weeklyGapDays: 8,
  damodaranMonths: 13,
};

// Failed or skipped pipeline runs. `runs`: newest first.
export function checkPipeline(runs, now = new Date()) {
  const problems = [];
  const warnings = [];
  for (const kind of ["nightly", "weekly"]) {
    const mine = runs.filter((r) => r.kind === kind);
    const last = mine[0];
    const gap = kind === "nightly" ? LIMITS.nightlyGapDays : LIMITS.weeklyGapDays;
    if (!last) { problems.push(`no ${kind} run recorded`); continue; }
    if (daysAgo(last.started_at, now) > gap) problems.push(`no ${kind} run since ${iso(last.started_at)} (skipped?)`);
    const recent = mine.filter((r) => daysAgo(r.started_at, now) <= 7);
    const failed = recent.filter((r) => r.status === "failed");
    const partial = recent.filter((r) => r.status === "partial");
    const stuck = recent.filter((r) => r.status === "running" && daysAgo(r.started_at, now) > 0.5);
    if (failed.length) problems.push(`${failed.length} ${kind} run${failed.length > 1 ? "s" : ""} failed this week (latest ${iso(failed[0].started_at)})`);
    if (stuck.length) problems.push(`${stuck.length} ${kind} run${stuck.length > 1 ? "s" : ""} never finished`);
    if (partial.length) warnings.push(`${partial.length} ${kind} run${partial.length > 1 ? "s" : ""} finished with errors`);
  }
  const status = problems.length ? "fail" : warnings.length ? "warn" : "ok";
  return { id: "pipeline", status, summary: [...problems, ...warnings].join("; ") || "Nightly and weekly runs on schedule and succeeding.", details: { problems, warnings } };
}

// Prices older than 3 trading days.
export function checkPrices(prices, now = new Date()) {
  const today = iso(now);
  const missing = prices.filter((p) => !p.price_time);
  const old = prices.filter((p) => p.price_time && tradingDaysBetween(iso(p.price_time), today) > LIMITS.priceTradingDays);
  const tickers = old.map((p) => p.ticker || p.cik);
  const none = missing.map((p) => p.ticker || p.cik);
  const parts = [];
  if (old.length) parts.push(`${old.length} of ${prices.length} prices are more than ${LIMITS.priceTradingDays} trading days old: ${list(tickers)}`);
  if (none.length) parts.push(`${none.length} ${none.length === 1 ? "company has" : "companies have"} no price yet: ${list(none)}`);
  return {
    id: "prices",
    status: old.length || none.length ? "fail" : "ok",
    summary: parts.length ? `${parts.join("; ")}.` : `All ${prices.length} prices are within ${LIMITS.priceTradingDays} trading days.`,
    details: { stale: tickers.slice(0, 200), missing: none.slice(0, 200) },
  };
}

// Companies past their 10-Q or 10-K deadline (flag kept by the pipeline).
export function checkFilings(companies) {
  const overdue = companies.filter((c) => c.filing_overdue).map((c) => c.ticker);
  return {
    id: "filings",
    status: overdue.length ? "warn" : "ok",
    summary: overdue.length ? `${overdue.length} companies are overdue for a filing: ${list(overdue)}.` : "No company is overdue for a filing.",
    details: { overdue: overdue.slice(0, 200) },
  };
}

// Tickers with no industry, and tickers with no peer group under the rule
// the valuation page uses (lib/valuation/peers.js, marketPrices.js): its
// industry's statistics, else its sector's (an industry too small for its
// own, such as Honeywell's "Industrial Automation", uses the sector), else,
// when the industry is unlike its sector, a hand-picked group or at least
// MIN_CUSTOM_PEERS other companies with the same 4- or 3-digit SIC code.
// `stats`: { industries: Set, sectors: Set } of groups with statistics (a
// Set alone is the industries, for older callers).
export function checkClassification(companies, stats, handPicked = new Set()) {
  const industries = stats instanceof Set ? stats : stats?.industries || new Set();
  const sectors = stats instanceof Set ? new Set() : stats?.sectors || new Set();
  const noIndustry = companies.filter((c) => !c.industry || c.industry === "Other").map((c) => c.ticker);
  const bySic4 = new Map(), bySic3 = new Map();
  for (const c of companies) {
    if (!c.sic) continue;
    bySic4.set(c.sic, (bySic4.get(c.sic) || 0) + 1);
    const s3 = Math.floor(c.sic / 10);
    bySic3.set(s3, (bySic3.get(s3) || 0) + 1);
  }
  const hasPeers = (c) => {
    if (handPicked.has(c.ticker) || handPicked.has(c.industry) || industries.has(c.industry)) return true;
    if (!industryUnlikeSector(c)) return sectors.has(c.sector);
    return (bySic4.get(c.sic) || 0) - 1 >= MIN_CUSTOM_PEERS || (bySic3.get(Math.floor(c.sic / 10)) || 0) - 1 >= MIN_CUSTOM_PEERS;
  };
  const noPeers = companies.filter((c) => c.industry && c.industry !== "Other" && !hasPeers(c)).map((c) => c.ticker);
  const n = noIndustry.length + noPeers.length;
  const parts = [];
  if (noIndustry.length) parts.push(`${noIndustry.length} with no industry: ${list(noIndustry)}`);
  if (noPeers.length) parts.push(`${noPeers.length} with no peer group: ${list(noPeers)}`);
  return { id: "classification", status: n ? "warn" : "ok", summary: n ? `${parts.join("; ")}.` : "Every company has an industry and a peer group.", details: { noIndustry: noIndustry.slice(0, 200), noPeers: noPeers.slice(0, 200) } };
}

// Damodaran's tables: older than 13 months means the January refresh was missed.
export function checkDamodaran(updated, now = new Date()) {
  const months = (now.getUTCFullYear() - Number(updated.slice(0, 4))) * 12 + (now.getUTCMonth() + 1 - Number(updated.slice(5, 7)));
  return {
    id: "damodaran",
    status: months > LIMITS.damodaranMonths ? "fail" : "ok",
    summary: months > LIMITS.damodaranMonths ? `Damodaran tables are from ${updated}, ${months} months ago. Run the Damodaran workflow.` : `Damodaran tables are from ${updated} (${months} months old).`,
    details: { updated, months },
  };
}

// One probe per configured model: { model, ok, status, error, warnings }, or
// { model, skipped } when our own AI spending limit stopped it.
export function checkModels(probes) {
  const skipped = probes.filter((p) => p.skipped);
  const bad = probes.filter((p) => !p.ok && !p.limit && !p.skipped);
  const warned = probes.filter((p) => p.ok && p.warnings?.length);
  const status = bad.length ? "fail" : warned.length ? "warn" : "ok";
  const parts = [
    ...bad.map((p) => `${modelLabel(p.model)}: ${p.error || `HTTP ${p.status}`}`),
    ...warned.map((p) => `${modelLabel(p.model)}: ${p.warnings.join(" ")}`),
    ...(skipped.length ? [`Not checked, the AI spending limit is reached: ${skipped.map((p) => modelLabel(p.model)).join(", ")}.`] : []),
  ];
  return { id: "ai-models", status, summary: parts.join("; ") || `All configured models answer: ${probes.map((p) => modelLabel(p.model)).join(", ")}.`, details: { probes } };
}

// Spending limit or credit errors, from the probes and the week's AI calls.
export function checkAnthropicBilling(probes, recentErrors = [], aiStatus = null) {
  const LIMIT = /usage limit|spend(ing)? limit|credit balance|billing|insufficient (credit|funds)|payment/i;
  const fromProbes = probes.filter((p) => p.limit).map((p) => p.error);
  const fromCalls = recentErrors.filter((e) => LIMIT.test(e.error || ""));
  const flagged = aiStatus?.unavailable_since ? [`AI marked unavailable since ${aiStatus.unavailable_since}: ${aiStatus.reason || ""}`] : [];
  const parts = [...new Set([...fromProbes, ...flagged])];
  if (fromCalls.length) parts.push(`${fromCalls.length} AI calls this week hit a spending or credit limit`);
  return { id: "anthropic-billing", status: parts.length ? "fail" : "ok", summary: parts.join("; ") || "No spending limit or credit errors.", details: { limitErrors: fromCalls.length } };
}

// GITHUB_ISSUES_TOKEN (budget alert issues) expires a year after it was
// made. GITHUB_ISSUES_TOKEN_EXPIRES overrides this date when the token is
// replaced. From 30 days before, the Monday check opens an issue.
export const ISSUES_TOKEN_EXPIRES = "2027-12-13";
export const TOKEN_WARN_DAYS = 30;
export const tokenExpiryDate = (env = process.env) => (/^\d{4}-\d{2}-\d{2}$/.test(env.GITHUB_ISSUES_TOKEN_EXPIRES || "") ? env.GITHUB_ISSUES_TOKEN_EXPIRES : ISSUES_TOKEN_EXPIRES);

export function tokenDaysLeft(expires, now = new Date()) {
  return Math.ceil((Date.parse(`${expires}T00:00:00Z`) - now.getTime()) / DAY);
}

export function checkTokenExpiry(expires, now = new Date()) {
  const days = tokenDaysLeft(expires, now);
  const renew = "Make a new fine-grained token (Issues: read and write, this repository only), set it as GITHUB_ISSUES_TOKEN in Vercel, and set GITHUB_ISSUES_TOKEN_EXPIRES to its new expiry date.";
  if (days <= 0) return { id: "issues-token", status: "fail", summary: `GITHUB_ISSUES_TOKEN expired on ${expires}: AI budget alerts can't open issues. ${renew}`, details: { expires, daysLeft: days } };
  if (days <= TOKEN_WARN_DAYS) return { id: "issues-token", status: "warn", summary: `GITHUB_ISSUES_TOKEN expires on ${expires}, in ${days} day${days === 1 ? "" : "s"}. ${renew}`, details: { expires, daysLeft: days } };
  return { id: "issues-token", status: "ok", summary: `GITHUB_ISSUES_TOKEN expires on ${expires} (${days} days left).`, details: { expires, daysLeft: days } };
}

export function issueBody(results, runAt) {
  const bad = results.filter((r) => r.status !== "ok");
  const icon = { fail: "❌", warn: "⚠️", ok: "✅" };
  return [
    `Weekly data health check, ${runAt}: ${bad.length} of ${results.length} checks need attention.`,
    "",
    ...results.map((r) => `- ${icon[r.status]} **${r.id}**: ${r.summary}`),
    "",
    "Details are on /admin/status.",
  ].join("\n");
}
