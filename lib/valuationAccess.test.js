import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { canUseValuation } from "./valuationAccess.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const MIGRATION = read("../supabase/migrations/20261214000000_valuation_allowlist.sql");
const MARKET_TABLES = ["filings", "xbrl_tags", "companies", "financials", "prices", "company_metrics", "sector_stats", "pipeline_runs"];

const fakeDb = (result) => ({ rpc: async (name) => { assert.equal(name, "can_use_valuation"); return result; } });

test("the app asks the database and fails closed", async () => {
  assert.equal(await canUseValuation(fakeDb({ data: true, error: null }), { id: "u" }), true);
  assert.equal(await canUseValuation(fakeDb({ data: false, error: null }), { id: "u" }), false);
  assert.equal(await canUseValuation(fakeDb({ data: null, error: { message: "missing function" } }), { id: "u" }), false);
  assert.equal(await canUseValuation(fakeDb({ data: "true", error: null }), { id: "u" }), false);
  assert.equal(await canUseValuation({ rpc: async () => { throw new Error("network"); } }, { id: "u" }), false);
  assert.equal(await canUseValuation(fakeDb({ data: true, error: null }), null), false, "signed out");
});

test("the allowlist lives only in the database", () => {
  // No email addresses in the app's access code: the list is the table.
  assert.doesNotMatch(read("./valuationAccess.js"), /@[a-z0-9-]+\.[a-z]/i);
  assert.doesNotMatch(read("./valuationGate.js"), /@[a-z0-9-]+\.[a-z]/i);
  assert.match(MIGRATION, /create table if not exists public\.valuation_allowlist/);
  assert.match(MIGRATION, /insert into public\.valuation_allowlist \(email, note\)\s*values \('ilaiyehezkel@gmail\.com', 'owner'\)/);
});

test("migration: list hidden, function checks confirmed email, market tables gated", () => {
  assert.match(MIGRATION, /alter table public\.valuation_allowlist enable row level security/);
  assert.match(MIGRATION, /revoke all on public\.valuation_allowlist from public, anon, authenticated/);
  assert.doesNotMatch(MIGRATION, /create policy [^;]*on public\.valuation_allowlist/);
  assert.match(MIGRATION, /security definer\s*\n\s*set search_path = ''/);
  assert.match(MIGRATION, /where u\.id = auth\.uid\(\)\s*\n\s*and u\.email_confirmed_at is not null/);
  assert.match(MIGRATION, /revoke all on function public\.can_use_valuation\(\) from public, anon/);
  assert.match(MIGRATION, /grant execute on function public\.can_use_valuation\(\) to authenticated, service_role/);
  for (const t of MARKET_TABLES) assert.ok(MIGRATION.includes(`'${t}'`), `${t} gated`);
  assert.match(MIGRATION, /using \(\(select public\.can_use_valuation\(\)\)\)/);
  // Every market table created so far is in the list.
  const created = readdirSync(new URL("../supabase/migrations/", import.meta.url))
    .flatMap((f) => [...read(`../supabase/migrations/${f}`).matchAll(/create table (?:if not exists )?public\.(\w+)/g)].map((m) => m[1]));
  const accountTables = ["profiles", "conversations", "messages", "saved_valuations", "usage_daily", "guidance_excerpts", "valuation_allowlist", "management_promises", "management_views", "moat_views"];
  const serverOnlyTables = ["moat_results", "admin_allowlist", "ai_calls", "ai_cache", "ai_budget_alerts", "ai_status", "health_checks",
    "tracker_runs", "tracker_judgments", "tracker_chain_steps", "tracker_asof_scores", "accuracy_samples", "accuracy_reviews", "email_signups", "narwhal_prices", "narwhal_usage", "company_views", "second_source_snapshots", "valuation_flags", "valuation_settings", "problem_reports", "ai_settings"];
  for (const t of created) assert.ok(MARKET_TABLES.includes(t) || accountTables.includes(t) || serverOnlyTables.includes(t), `${t} is classified`);
});

test("every /api/valuation route checks access after sign-in, and the company before loading it", () => {
  const dir = new URL("../app/api/valuation/", import.meta.url);
  const routes = readdirSync(dir);
  assert.ok(routes.length >= 8);
  const GATE = /const \{ (?:access, )?blocked: notAllowed \} = await valuationGate\(supabase, user\);\s*\n\s*if \(notAllowed\) return notAllowed;/;
  for (const r of routes) {
    const src = readFileSync(new URL(`${r}/route.js`, dir), "utf8");
    // Every handler in the file is gated, not just the first.
    const handlers = src.split(/export async function (?:GET|POST|PUT|PATCH|DELETE)/).slice(1);
    assert.ok(handlers.length >= 1, r);
    for (const h of handlers) {
      assert.ok(h.indexOf("if (!user)") > 0 && h.indexOf("if (!user)") < h.search(GATE), `${r}: signed in, then the gate`);
      if (r === "tape") { assert.doesNotMatch(src, /\.from\(/); assert.match(src, /price: null/); continue; }
      if (r === "report") { assert.doesNotMatch(src, /loadCompany|from\("companies"\)/, "loads no company data"); continue; }
      if (r === "search") { assert.match(h, /companyAllowed\(access, /); continue; }
      // One company: refused by ticker before loading, and by CIK after.
      const load = h.search(/loadCompany\(|findCompany\(/);
      const first = h.search(/const notInBeta = companyBlocked\(access, \{ ticker[^)]*\}\);\s*\n\s*if \(notInBeta\) return notInBeta;/);
      const second = h.search(/const notThisOne = companyBlocked\(access, company\);\s*\n\s*if \(notThisOne\) return notThisOne;/);
      assert.ok(first > 0 && load > first && second > load, `${r}: company checked before and after loading`);
      assert.ok(second < (h.search(/proposeFor\(|readCachedResult\(|runTracker\(|loadCapital\(|readMoatRow\(|runEvidence\(/) + 1 || Infinity), `${r}: before any other data`);
    }
  }
});

test("no route depends on the user's own client to read market tables (beta users can't)", () => {
  for (const r of ["capital", "moat", "promises"]) {
    const src = read(`../app/api/valuation/${r}/route.js`);
    assert.match(src, /marketReader\(supabase\)\.from\("companies"\)/, r);
    assert.doesNotMatch(src, /supabase\.from\(/, r);
  }
  assert.match(read("../app/api/valuation/promises/route.js"), /reader: marketReader\(supabase\)/);
});

test("promise tracker: results are server-only, notes are own rows on the allowlist, runs need the terms", () => {
  const sql = read("../supabase/migrations/20261215000000_management_promises.sql");
  assert.match(sql, /alter table public\.management_promises enable row level security/);
  assert.match(sql, /revoke all on public\.management_promises from public, anon, authenticated/);
  assert.doesNotMatch(sql, /create policy [^;]*on public\.management_promises/, "no user can read or write tracker results directly");
  assert.match(sql, /alter table public\.management_views enable row level security/);
  for (const op of ["select", "insert", "update"]) {
    const m = sql.match(new RegExp(`create policy management_views_${op}_own[^;]*;`));
    assert.ok(m, `${op} policy`);
    assert.match(m[0], /user_id = \(select auth\.uid\(\)\)/);
    assert.match(m[0], /public\.can_use_valuation\(\)/);
  }
  assert.match(sql.match(/create policy management_views_delete_own[^;]*;/)[0], /user_id = \(select auth\.uid\(\)\)/);
  const route = read("../app/api/valuation/promises/route.js");
  const post = route.slice(route.indexOf("export async function POST"));
  assert.ok(post.indexOf("agreementRequired(") > post.indexOf("valuationGate("), "POST checks the terms after the allowlist");
  assert.ok(post.indexOf("agreementRequired(") < post.indexOf("consumeDailyMessage("), "terms before using a message");
  assert.ok(post.indexOf("consumeDailyMessage(") < post.indexOf("runTracker("), "one message counted before the AI runs");
  // Stored results are written only with the secret key.
  assert.match(read("./valuation/promiseStore.js"), /SUPABASE_SECRET_KEY/);
  assert.doesNotMatch(route, /from\("management_promises"\)/, "the route never touches the results table with the user's client");
});

test("all /valuation pages are checked on the server, in the layout and in the shell", () => {
  for (const f of ["../app/valuation/layout.js", "../app/valuation/components/ValuationShell.js"]) {
    const src = read(f);
    assert.match(src, /if \(visitor\.access === "none"\) return <ComingSoon view=\{betaView\(visitor\)\} \/>;/, f);
    assert.doesNotMatch(src, /"use client"/);
  }
  assert.match(read("./valuationPage.js"), /auth\.getUser\(\)/);
  // Every page renders the shell (which also carries the beta notice), and
  // pages for one company tell it which.
  const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(`${dir}${d.name}/`) : d.name === "page.js" ? [`${dir}${d.name}`] : []);
  const pages = walk("../app/valuation/");
  assert.ok(pages.length >= 8);
  for (const p of pages) assert.match(read(p), /<ValuationShell/, p);
  for (const p of ["", "summary/", "moat/", "management/", "use/[method]/"]) assert.match(read(`../app/valuation/${p}page.js`), /<ValuationShell [^>]*ticker=\{searchParams\?\.ticker\}/, p);
});

test("the public home page uses nothing derived from market prices", () => {
  const snap = JSON.parse(read("../app/components/landing/showcase.json"));
  assert.equal(snap.price, undefined);
  assert.equal(snap.priceTime, undefined);
  assert.deepEqual(snap.field.map((f) => f.method).sort(), ["dcf", "ddm", "total-payout"].filter((m) => snap.field.some((f) => f.method === m)).sort());
  for (const f of snap.field) assert.ok(["dcf", "ddm", "total-payout"].includes(f.method), `${f.method} uses market prices`);
  assert.match(snap.sharesSource, /^SEC cover page/);
  const script = read("../scripts/build-showcase.mjs");
  assert.match(script, /order\("revenue_ttm"/);
  assert.doesNotMatch(script, /order\("market_cap"/);
  assert.doesNotMatch(script, /runComparison|runForwardPe|runCyclePe|runReverseDcf/);
  const landing = read("../app/components/landing/LandingClient.js");
  const previews = read("../app/components/landing/previews.js");
  assert.doesNotMatch(landing, /\/api\/valuation/);
  assert.doesNotMatch(previews, /SHOWCASE\.price\b|t\.price/);
});

test("AI cost and health tables are server-only; refunds and admin checks can't be used by users", () => {
  const sql = read("../supabase/migrations/20261216000000_ai_costs_and_health.sql");
  for (const t of ["admin_allowlist", "ai_calls", "ai_cache", "ai_budget_alerts", "ai_status", "health_checks"]) {
    assert.doesNotMatch(sql, new RegExp(`create policy [^;]*on public\\.${t}\\b`), `${t} has no user policy`);
  }
  assert.match(sql, /revoke all on public\.admin_allowlist from public, anon, authenticated/);
  assert.match(sql, /'ai_calls', 'ai_cache', 'ai_budget_alerts', 'ai_status', 'health_checks'/);
  assert.match(sql, /revoke all on public\.%I from public, anon, authenticated/);
  assert.match(sql, /revoke all on function public\.refund_ai_message\(uuid\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.refund_ai_message\(uuid\) to service_role;/);
  assert.match(sql, /where u\.id = auth\.uid\(\)\s*\n\s*and u\.email_confirmed_at is not null/);
});

test("the monthly AI cap: server-only table and function, $50 to start, a changed cap is kept", () => {
  const sql = read("../supabase/migrations/20261229000000_ai_monthly_cap.sql");
  assert.match(sql, /alter table public\.ai_settings enable row level security/);
  assert.match(sql, /revoke all on public\.ai_settings from public, anon, authenticated/);
  assert.doesNotMatch(sql, /create policy/);
  assert.match(sql, /revoke all on function public\.ai_month_spend\(timestamptz\) from public, anon, authenticated/);
  assert.match(sql, /values \(1, 50\) on conflict \(id\) do nothing;/);
  assert.match(sql, /between 0 and 1000/);
});

test("moat: results are server-only, views are own rows on the allowlist, reading filings needs the terms", () => {
  const sql = read("../supabase/migrations/20261217000000_moat.sql");
  assert.match(sql, /alter table public\.moat_results enable row level security/);
  assert.match(sql, /revoke all on public\.moat_results from public, anon, authenticated/);
  assert.doesNotMatch(sql, /create policy [^;]*on public\.moat_results/, "no user can read or write moat results directly");
  assert.match(sql, /alter table public\.moat_views enable row level security/);
  for (const op of ["select", "insert", "update"]) {
    const m = sql.match(new RegExp(`create policy moat_views_${op}_own[^;]*;`));
    assert.ok(m, op);
    assert.match(m[0], /user_id = \(select auth\.uid\(\)\) and \(select public\.can_use_valuation\(\)\)/);
  }
  assert.match(sql, /create policy moat_views_delete_own[^;]*user_id = \(select auth\.uid\(\)\)/);
  const route = readFileSync(new URL("../app/api/valuation/moat/route.js", import.meta.url), "utf8");
  const post = route.slice(route.indexOf("export async function POST"));
  assert.ok(post.indexOf("agreementRequired(") > 0 && post.indexOf("agreementRequired(") < post.indexOf("runEvidence("), "terms before reading filings");
  assert.ok(post.indexOf("consumeDailyMessage(") < post.indexOf("runEvidence("), "the first read uses a message");
  assert.match(route, /const \{ cost, seconds, \.\.\.rest \} = e;/, "costs stay server-side");
});
