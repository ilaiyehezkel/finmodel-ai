// Data for the admin status page (/admin/status): the latest run of each
// job, the latest health check results, and AI spend. Server only: reads
// tables that only the service role can read, after the route has checked
// public.is_admin() for the signed-in user.

import { DAILY_BUDGET_USD, BUDGET_ALERT_SHARE } from "../ai/config.js";
import { monthSpend } from "../ai/index.js";
import { tokenExpiryDate, tokenDaysLeft, TOKEN_WARN_DAYS } from "../health/checks.js";
import { keyLooksBroken, MONTHLY_CAP_MICRO, BALANCE_FLOOR_MICRO, PRICE_COST_MICRO, usageMonth } from "../market/narwhal.js";
import { nyDate, tradingDaysSince } from "../market/tradingDays.js";
import RECASTS from "../../pipeline/recasts.json" with { type: "json" };

// `schedule`: when the GitHub workflow runs (.github/workflows), so a job
// that hasn't reached its first date ("never run") reads as expected.
export const JOBS = [
  { kind: "nightly", label: "Nightly market data", schedule: "Tue–Sat 07:30 UTC" },
  { kind: "weekly", label: "Weekly market data", schedule: "Sun 09:00 UTC" },
  { kind: "damodaran", label: "Damodaran tables", schedule: "Jan 15 and Feb 3, 14:00 UTC" },
  { kind: "health", label: "Data health check", schedule: "Mon 12:00 UTC" },
];

const round = (x) => Math.round(x * 10000) / 10000;

// AI call rows → spend by day, by feature and by model, plus escalation.
// Escalation rate: of the first (Haiku) attempts on escalating tasks, the
// share retried on Sonnet.
export function summarizeCalls(rows, { days = 14, now = new Date() } = {}) {
  const byDay = new Map();
  const byFeature = new Map();
  const byModel = new Map();
  const escalation = new Map();
  let total = 0;
  let calls = 0;
  let cached = 0;
  let errors = 0;
  for (const r of rows) {
    const day = String(r.created_at).slice(0, 10);
    const usd = r.cost_usd || 0;
    total += usd;
    if (r.cached) { cached++; continue; }
    calls++;
    if (r.ok === false) errors++;
    const d = byDay.get(day) || { day, usd: 0, calls: 0, bg: 0 };
    d.usd += usd; d.calls++; if (String(r.feature || "").startsWith("preread:")) d.bg += usd; byDay.set(day, d);
    const f = byFeature.get(r.feature) || { feature: r.feature, usd: 0, calls: 0 };
    f.usd += usd; f.calls++; byFeature.set(r.feature, f);
    const m = byModel.get(r.model) || { model: r.model, usd: 0, calls: 0, input: 0, output: 0, cacheRead: 0 };
    m.usd += usd; m.calls++; m.input += r.input_tokens || 0; m.output += r.output_tokens || 0; m.cacheRead += r.cache_read || 0;
    byModel.set(r.model, m);
    if (r.escalatable || r.escalated) {
      const e = escalation.get(r.task) || { task: r.task, first: 0, escalated: 0 };
      if (r.escalatable) e.first++;
      if (r.escalated) e.escalated++;
      escalation.set(r.task, e);
    }
  }
  const dayList = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000).toISOString().slice(0, 10);
    const v = byDay.get(d) || { day: d, usd: 0, calls: 0 };
    dayList.push({ day: v.day, calls: v.calls, usd: round(v.usd) });
  }
  const tasks = [...escalation.values()].map((e) => ({ ...e, rate: e.first ? e.escalated / e.first : 0 })).sort((a, b) => a.task.localeCompare(b.task));
  const first = tasks.reduce((a, t) => a + t.first, 0);
  const esc = tasks.reduce((a, t) => a + t.escalated, 0);
  const today = now.toISOString().slice(0, 10);
  // The daily budget is for users; nightly pre-reads are capped separately.
  const todayUsd = (byDay.get(today)?.usd || 0) - (byDay.get(today)?.bg || 0);
  return {
    totalUsd: round(total), calls, cached, errors,
    byDay: dayList,
    byFeature: [...byFeature.values()].map((x) => ({ ...x, usd: round(x.usd) })).sort((a, b) => b.usd - a.usd),
    byModel: [...byModel.values()].map((x) => ({ ...x, usd: round(x.usd) })).sort((a, b) => b.usd - a.usd),
    escalation: { rate: first ? esc / first : 0, first, escalated: esc, tasks },
    budget: { usd: DAILY_BUDGET_USD, today: round(todayUsd), share: todayUsd / DAILY_BUDGET_USD, alertAt: BUDGET_ALERT_SHARE, paused: todayUsd >= DAILY_BUDGET_USD },
  };
}

// Latest health check run: every check from the newest run_at.
export function latestHealth(rows) {
  if (!rows.length) return { runAt: null, checks: [] };
  const runAt = rows.reduce((a, r) => (r.run_at > a ? r.run_at : a), rows[0].run_at);
  return { runAt, checks: rows.filter((r) => r.run_at === runAt).map(({ check_id, status, summary, details }) => ({ id: check_id, status, summary, details })) };
}

export function latestRuns(rows) {
  return JOBS.map((j) => ({ ...j, run: rows.find((r) => r.kind === j.kind) || null }));
}

export function tokenStatus(env = process.env, now = new Date()) {
  const expires = tokenExpiryDate(env);
  const daysLeft = tokenDaysLeft(expires, now);
  return { expires, daysLeft, warnFrom: TOKEN_WARN_DAYS, configured: !!env.GITHUB_ISSUES_TOKEN };
}

// Narwhal API credit use (public share prices): this month and the months
// before. Null until the narwhal_prices migration is applied.
// Warnings about share prices: a key that can't work, and no price saved for
// 2 trading days (prices load when someone opens a company, so that's also
// what a quiet spell looks like). `lastSaved`: the newest fetched_at.
export const PRICE_QUIET_DAYS = 2;
export function priceWarnings({ key, lastSaved, now = new Date() }) {
  const out = [];
  if (!key) out.push("NARWHAL_API_KEY isn't set, so no new prices load.");
  else if (keyLooksBroken(key)) out.push("The saved Narwhal key can't be used: it has characters a key can't have, often from copying it while hidden. No new prices load until NARWHAL_API_KEY is set again in Vercel and the site is redeployed.");
  const days = lastSaved ? tradingDaysSince(nyDate(lastSaved), nyDate(now)) : null;
  if (days == null) out.push("No share price has ever been saved.");
  else if (days >= PRICE_QUIET_DAYS) out.push(`No share price has been saved for ${days} trading days (last: ${nyDate(lastSaved)}). Either nobody opened a company, or prices aren't loading: open one, and if this stays, check the key and the server log.`);
  return out;
}
export const NARWHAL_FREE_USD = 10;
export function narwhalUsage(rows, now = new Date()) {
  if (!rows) return null;
  const month = usageMonth(now);
  const usd = (micro) => (micro == null ? null : micro / 1e6);
  const toRow = (r) => ({ month: r.month, usd: usd(r.spent_micro || 0), prices: r.prices || 0, requests: r.requests || 0, balanceUsd: usd(r.balance_micro), stoppedAt: r.stopped_at || null });
  const cur = rows.find((r) => r.month === month);
  const current = cur ? toRow(cur) : { month, usd: 0, prices: 0, requests: 0, balanceUsd: null, stoppedAt: null };
  const capUsd = MONTHLY_CAP_MICRO / 1e6;
  return {
    current,
    capUsd,
    freeUsd: NARWHAL_FREE_USD,
    floorUsd: BALANCE_FLOOR_MICRO / 1e6,
    pricePerThousandUsd: (PRICE_COST_MICRO * 1000) / 1e6,
    share: current.usd / capUsd,
    stopped: !!current.stoppedAt || current.usd >= capUsd - PRICE_COST_MICRO / 1e6
      || (current.balanceUsd != null && current.balanceUsd < BALANCE_FLOOR_MICRO / 1e6 + PRICE_COST_MICRO / 1e6),
    history: rows.filter((r) => r.month !== month).map(toRow).sort((a, b) => b.month.localeCompare(a.month)),
  };
}

export async function loadStatus(db, { days = 14, now = new Date(), env = process.env } = {}) {
  const since = new Date(now.getTime() - days * 86400000).toISOString();
  const [calls, runs, health, ai, signups, narwhal, flags, second, recastCos, beta, reports, aiMonth, lastPrice] = await Promise.all([
    db.from("ai_calls").select("created_at, feature, task, model, input_tokens, output_tokens, cache_read, cost_usd, escalated, escalatable, cached, ok").gte("created_at", since).order("created_at", { ascending: false }).limit(50000),
    db.from("pipeline_runs").select("kind, started_at, finished_at, status, companies_updated, error_count, errors").order("started_at", { ascending: false }).limit(200),
    db.from("health_checks").select("run_at, check_id, status, summary, details").order("run_at", { ascending: false }).limit(100),
    db.from("ai_status").select("unavailable_since, reason, checked_at").eq("id", 1).maybeSingle(),
    db.from("email_signups").select("email", { count: "exact", head: true }),
    db.from("narwhal_usage").select("month, spent_micro, prices, requests, balance_micro, stopped_at").order("month", { ascending: false }).limit(7),
    db.from("valuation_flags").select("ticker, method, code, severity, message, first_seen, last_seen, cleared_at").order("last_seen", { ascending: false }).limit(300),
    db.from("second_source_snapshots").select("cik", { count: "exact", head: true }).gte("fetched_at", `${now.toISOString().slice(0, 10)}T00:00:00Z`),
    db.from("companies").select("cik, ticker, last_10k_filed").in("cik", (RECASTS.recasts || []).map((e) => e.cik)),
    db.from("valuation_settings").select("beta_open, updated_at").eq("id", 1).maybeSingle(),
    db.from("problem_reports").select("id, page, ticker, method, message, created_at").order("created_at", { ascending: false }).limit(200),
    // Null when it can't be read (no AI call is made then either).
    monthSpend({ db }).catch(() => null),
    db.from("narwhal_prices").select("fetched_at").order("fetched_at", { ascending: false }).limit(1),
  ]);
  return {
    generatedAt: now.toISOString(),
    jobs: latestRuns(runs.data || []),
    health: latestHealth(health.data || []),
    spend: summarizeCalls(calls.data || [], { days, now }),
    aiMonth,
    aiStatus: ai.data || null,
    issuesToken: tokenStatus(env, now),
    // Null until the email_signups migration is applied.
    emailSignups: signups.error ? null : signups.count ?? 0,
    priceWarnings: lastPrice.error ? ["Saved share prices couldn't be read."] : priceWarnings({ key: env.NARWHAL_API_KEY, lastSaved: lastPrice.data?.[0]?.fetched_at ?? null, now }),
    narwhal: narwhalUsage(narwhal.error ? null : narwhal.data || [], now),
    // Null until migration 20261226000000_valuation_checks.sql is applied.
    valuationFlags: flags.error ? null : summarizeFlags(flags.data || []),
    secondSourceCallsToday: second.error ? null : second.count ?? 0,
    // Both null until migration 20261228000000_valuation_beta.sql is applied.
    beta: beta.error || !beta.data ? null : { open: beta.data.beta_open === true, updatedAt: beta.data.updated_at },
    problemReports: reports.error ? null : reports.data || [],
    recasts: recastReview(RECASTS.recasts || [], recastCos.error ? [] : recastCos.data || []),
  };
}

// Entries in pipeline/recasts.json (lib/market/recasts.js) and whether each
// should come out: once the company files a 10-K after the recast filing,
// its own 10-K restates the years on the new basis, and the hand-entered
// figures would hide the audited ones. { ticker, recastFiled, accn,
// latest10k, due } per entry, due ones first.
export function recastReview(entries, companies) {
  const byCik = new Map(companies.map((c) => [Number(c.cik), c]));
  return entries.map((e) => {
    const co = byCik.get(Number(e.cik));
    const latest10k = co?.last_10k_filed ?? null;
    return { ticker: e.ticker ?? co?.ticker ?? String(e.cik), recastFiled: e.filed, accn: e.accn, latest10k, due: !!latest10k && latest10k > e.filed };
  }).sort((a, b) => Number(b.due) - Number(a.due) || a.ticker.localeCompare(b.ticker));
}

// Red flags (lib/valuation/checks.js): open ones first, then cleared, each
// newest first; counts by flag for the open ones.
export function summarizeFlags(rows) {
  const open = rows.filter((r) => !r.cleared_at);
  const cleared = rows.filter((r) => r.cleared_at);
  const byCode = new Map();
  for (const r of open) byCode.set(r.code, (byCode.get(r.code) || 0) + 1);
  return {
    open: open.length,
    hidden: open.filter((r) => r.severity === "hide").length,
    companies: new Set(open.map((r) => r.ticker)).size,
    byCode: [...byCode].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n || a.code.localeCompare(b.code)),
    rows: [...open, ...cleared].slice(0, 300),
  };
}
