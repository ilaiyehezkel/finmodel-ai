// Weekly data health check (.github/workflows/health.yml). Runs every check
// in lib/health/checks.js, writes the results to public.health_checks and a
// 'health' row to pipeline_runs, and, when anything isn't ok, writes an
// issue body to $HEALTH_ISSUE_FILE and sets `failed=true` in $GITHUB_OUTPUT
// so the workflow opens a GitHub issue.
//
//   node --env-file=.env.local scripts/health-check.mjs [--dry-run]
//
// Needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY and ANTHROPIC_API_KEY.
// The model check sends one 1-token message per configured model (a
// fraction of a cent) to see deprecation warnings, errors and billing limits.
// It counts toward the monthly AI cap and is skipped once that is reached.

import { withoutHeld } from "../lib/market/held.js";
import { appendFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { MODELS } from "../lib/ai/config.js";
import { aiDirect, isSpendingLimitError } from "../lib/ai/index.js";
import { DAMODARAN } from "../lib/valuation/discountRates.js";
import { PEER_GROUPS } from "../lib/valuation/peerGroups.js";
import { MIN_INDUSTRY_COMPANIES } from "../lib/market/sectors.js";
import { checkPipeline, checkPrices, checkFilings, checkClassification, checkDamodaran, checkModels, checkAnthropicBilling, checkTokenExpiry, tokenExpiryDate, issueBody } from "../lib/health/checks.js";

const dryRun = process.argv.includes("--dry-run");
const env = process.env;
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) throw new Error("Supabase isn't configured.");
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const now = new Date();
const runAt = now.toISOString();

async function all(table, columns) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function probe(model) {
  if (!env.ANTHROPIC_API_KEY) return { model, ok: false, error: "ANTHROPIC_API_KEY isn't set" };
  try {
    const r = await aiDirect("health", { model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] }, { timeoutMs: 30000 });
    return { model, ok: true, warnings: r.warnings };
  } catch (err) {
    // One of our own spending limits is reached: not a fault with the model.
    if (err.atLimit) return { model, skipped: true };
    if (err.code === "ai_unavailable") return { model, ok: false, error: `not checked: ${err.reason}` };
    return { model, ok: false, status: err.status || null, limit: isSpendingLimitError(err), error: String(err.apiMessage || err.message).slice(0, 300) };
  }
}

const { data: started } = dryRun ? { data: null } : await db.from("pipeline_runs").insert({ kind: "health", status: "running" }).select("id").single();

const results = [];
const run = async (id, fn) => {
  try {
    results.push(await fn());
  } catch (err) {
    results.push({ id, status: "fail", summary: `The check itself failed: ${String(err.message).slice(0, 300)}`, details: null });
  }
};

const { data: runs } = await db.from("pipeline_runs").select("kind, started_at, status").in("kind", ["nightly", "weekly"]).order("started_at", { ascending: false }).limit(60);
// Hidden companies (lib/market/held.js) get no new prices or filings.
const companies = await withoutHeld(db, await all("companies", "cik, ticker, industry, sector, sic, filing_overdue"));
const byCik = new Map(companies.map((c) => [c.cik, c.ticker]));

await run("pipeline", () => checkPipeline(runs || [], now));
await run("prices", async () => {
  const prices = (await all("prices", "cik, price_time")).map((p) => ({ ...p, ticker: byCik.get(p.cik) }));
  const priced = new Set(prices.map((p) => p.cik));
  for (const c of companies) if (!priced.has(c.cik)) prices.push({ cik: c.cik, ticker: c.ticker, price_time: null });
  return checkPrices(prices, now);
});
await run("filings", () => checkFilings(companies));
await run("classification", async () => {
  const stats = await all("sector_stats", "level, group_name, n");
  const industries = new Set(stats.filter((s) => s.level === "industry" && s.n >= MIN_INDUSTRY_COMPANIES).map((s) => s.group_name));
  const sectors = new Set(stats.filter((s) => s.level === "sector").map((s) => s.group_name));
  const handPicked = new Set(PEER_GROUPS.flatMap((g) => [...(g.industries || []), ...(g.tickers || [])]));
  return checkClassification(companies, { industries, sectors }, handPicked);
});
await run("damodaran", () => checkDamodaran(DAMODARAN.source.updated, now));
await run("issues-token", () => checkTokenExpiry(tokenExpiryDate(env), now));
const probes = await Promise.all(Object.values(MODELS).map(probe));
await run("ai-models", () => checkModels(probes));
await run("anthropic-billing", async () => {
  const since = new Date(now.getTime() - 7 * 86400000).toISOString();
  const { data: errs } = await db.from("ai_calls").select("error").eq("ok", false).neq("feature", "health").gte("created_at", since).limit(5000);
  const { data: aiStatus } = await db.from("ai_status").select("unavailable_since, reason").eq("id", 1).maybeSingle();
  return checkAnthropicBilling(probes, errs || [], aiStatus);
});

for (const r of results) console.log(`${r.status.toUpperCase().padEnd(4)} ${r.id}: ${r.summary}`);
const bad = results.filter((r) => r.status !== "ok");

if (!dryRun) {
  const { error } = await db.from("health_checks").insert(results.map((r) => ({ run_at: runAt, check_id: r.id, status: r.status, summary: r.summary.slice(0, 500), details: r.details ?? null })));
  if (error) console.error(`Couldn't save the results: ${error.message}`);
  if (started?.id) {
    await db.from("pipeline_runs").update({
      finished_at: new Date().toISOString(),
      status: results.some((r) => r.status === "fail") ? "failed" : bad.length ? "partial" : "succeeded",
      error_count: bad.length,
      errors: bad.length ? bad.map((r) => ({ check: r.id, status: r.status, summary: r.summary })) : null,
    }).eq("id", started.id);
  }
}

if (bad.length) {
  if (env.HEALTH_ISSUE_FILE) writeFileSync(env.HEALTH_ISSUE_FILE, issueBody(results, runAt.slice(0, 10)));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "failed=true\n");
}
