import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarizeCalls, latestHealth, latestRuns } from "./status.js";
import { DAILY_BUDGET_USD } from "../ai/config.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("spend by day, feature and model; escalation rate; cached calls are free", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  const rows = [
    { created_at: "2026-12-13T10:00:00Z", feature: "assumptions", task: "assumptions", model: "h", cost_usd: 0.01, escalatable: true, input_tokens: 1000, output_tokens: 100 },
    { created_at: "2026-12-13T10:00:01Z", feature: "assumptions", task: "assumptions", model: "s", cost_usd: 0.2, escalated: true },
    { created_at: "2026-12-13T11:00:00Z", feature: "assumptions", task: "assumptions", model: "h", cost_usd: 0.01, escalatable: true },
    { created_at: "2026-12-12T09:00:00Z", feature: "build-chat", task: "build-model", model: "s", cost_usd: 0.05 },
    { created_at: "2026-12-12T09:00:00Z", feature: "build-chat", task: "engine-extract", model: "cache", cached: true },
    { created_at: "2026-12-12T09:00:00Z", feature: "safety", task: "safety", model: "h", cost_usd: 0, ok: false },
  ];
  const s = summarizeCalls(rows, { days: 3, now });
  assert.deepEqual(s.byDay.map((d) => d.day), ["2026-12-11", "2026-12-12", "2026-12-13"]);
  assert.equal(s.byDay[2].usd, 0.22);
  assert.equal(s.byDay[1].usd, 0.05);
  assert.equal(s.byFeature[0].feature, "assumptions");
  assert.equal(s.byModel.find((m) => m.model === "s").usd, 0.25);
  assert.equal(s.cached, 1);
  assert.equal(s.errors, 1);
  assert.equal(s.escalation.first, 2);
  assert.equal(s.escalation.escalated, 1);
  assert.equal(s.escalation.rate, 0.5);
  assert.equal(s.budget.today, 0.22);
  assert.equal(s.budget.usd, DAILY_BUDGET_USD);
  assert.equal(s.budget.paused, false);
});

test("latest health run and latest run per job", () => {
  const h = latestHealth([
    { run_at: "2026-12-06T00:00:00Z", check_id: "prices", status: "fail", summary: "old" },
    { run_at: "2026-12-13T00:00:00Z", check_id: "prices", status: "ok", summary: "fresh" },
    { run_at: "2026-12-13T00:00:00Z", check_id: "pipeline", status: "warn", summary: "partial" },
  ]);
  assert.equal(h.runAt, "2026-12-13T00:00:00Z");
  assert.deepEqual(h.checks.map((c) => c.status), ["ok", "warn"]);
  const jobs = latestRuns([{ kind: "nightly", status: "failed" }, { kind: "nightly", status: "succeeded" }]);
  assert.equal(jobs.find((j) => j.kind === "nightly").run.status, "failed", "newest first");
  assert.equal(jobs.find((j) => j.kind === "health").run, null);
});

test("the status API checks the admin allowlist before reading anything", () => {
  const src = read("../../app/api/admin/status/route.js");
  const signIn = src.indexOf("auth.getUser()");
  const gate = src.indexOf("isAdmin(supabase, user)");
  const load = src.indexOf("loadStatus(");
  const service = src.indexOf("adminClient()");
  assert.ok(signIn > 0 && gate > signIn && service > gate && load > service);
  assert.match(src, /status: 404/);
  const gateSrc = read("./gate.js");
  assert.match(gateSrc, /rpc\("is_admin"\)/);
  assert.match(gateSrc, /!error && data === true/);
});

test("status shows the issues token's days left", async () => {
  const { tokenStatus } = await import("./status.js");
  const t = tokenStatus({ GITHUB_ISSUES_TOKEN: "x" }, new Date("2026-12-13T00:00:00Z"));
  assert.equal(t.expires, "2027-12-13");
  assert.equal(t.daysLeft, 365);
  assert.equal(t.configured, true);
});

test("the accuracy API checks the admin allowlist before reading anything, in GET and POST", () => {
  const src = read("../../app/api/admin/accuracy/route.js");
  const gateFn = src.slice(src.indexOf("async function gate()"), src.indexOf("const JUDGMENT_COLS"));
  const signIn = gateFn.indexOf("auth.getUser()");
  const check = gateFn.indexOf("isAdmin(supabase, user)");
  const service = gateFn.indexOf("adminClient()");
  assert.ok(signIn > 0 && check > signIn && service > check);
  assert.match(gateFn, /status: 404/);
  for (const h of ["export async function GET", "export async function POST"]) {
    const body = src.slice(src.indexOf(h));
    assert.match(body, /^[^]*?const g = await gate\(\);\s*\n\s*if \(g\.res\) return g\.res;/, `${h} gates first`);
    assert.ok(body.indexOf("await gate()") < body.indexOf(".from("), `${h} reads nothing before the gate`);
  }
});

test("recastReview: an entry is due for removal once the company files a 10-K after the recast filing", async () => {
  const { recastReview } = await import("./status.js");
  const entries = [{ cik: 773840, ticker: "HON", filed: "2026-06-29", accn: "0000773840-26-000084" }, { cik: 2, ticker: "AAA", filed: "2026-03-01", accn: "x" }];
  const out = recastReview(entries, [{ cik: 773840, ticker: "HON", last_10k_filed: "2026-02-17" }, { cik: 2, ticker: "AAA", last_10k_filed: "2027-02-10" }]);
  assert.deepEqual(out.map((r) => [r.ticker, r.due]), [["AAA", true], ["HON", false]]);
  assert.equal(recastReview(entries, [])[1].due, false);
});

test("price warnings: a broken key, a missing key, and no price saved for 2 trading days, never the key itself", async () => {
  const { priceWarnings } = await import("./status.js");
  const now = new Date("2026-12-28T15:00:00Z");
  assert.deepEqual(priceWarnings({ key: "nk_live_abc", lastSaved: "2026-12-24T15:00:00Z", now }), [], "Christmas and the weekend don't count");
  assert.match(priceWarnings({ key: "nk_live_abc", lastSaved: "2026-12-23T15:00:00Z", now })[0], /for 2 trading days \(last: 2026-12-23\)/);
  const broken = priceWarnings({ key: "nk_live_\u2022\u2022", lastSaved: "2026-12-28T14:00:00Z", now });
  assert.equal(broken.length, 1);
  assert.doesNotMatch(broken[0], /nk_live/);
  assert.match(priceWarnings({ key: "", lastSaved: null, now }).join(" "), /isn't set.*ever been saved/);
});
