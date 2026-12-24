import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { MODELS, PRICES, TASKS, DAILY_BUDGET_USD, modelFor } from "./config.js";
import { aiCall, aiGate, buildBody, isSpendingLimitError, _resetAIState, AI_UNAVAILABLE_MESSAGE } from "./index.js";
import { chatTask, isSimpleQuestion } from "./route.js";
import { ClaudeApiError, costOf } from "../claude.js";
import { runChatPipeline } from "../chatPipeline.js";

const ROOT = new URL("../../", import.meta.url).pathname;
const reply = (text, model, usage = { input_tokens: 100, output_tokens: 10 }) => ({ text, model, usage, stopReason: "end_turn" });
const user = (content) => [{ role: "user", content }];

// A fake database with the calls ledger (ai_calls), alerts and saved
// answers. `fail`: table → operations that answer with an error.
// `cap`: the saved monthly cap (null: no row). `migrated: false`: the monthly
// cap migration hasn't been applied.
function ledger(rows = [], { cache = new Map(), fail = {}, cap = null, migrated = true } = {}) {
  const day = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
  const calls = rows.map((r, i) => ({ id: i + 1, created_at: day, feature: "x", ...r }));
  const alerts = new Set();
  let nextId = calls.length + 1;
  const db = {
    calls, alerts, fail, cap, migrated,
    async rpc(fn, { p_since }) {
      assert.equal(fn, "ai_month_spend");
      await new Promise((r) => setImmediate(r));
      if (fail.ai_month_spend) return { data: null, error: { code: "57014", message: "failed" } };
      if (!db.migrated) return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
      const spent = calls.filter((r) => Date.parse(r.created_at) >= Date.parse(p_since)).reduce((a, r) => a + r.cost_usd, 0);
      return { data: { spent_usd: spent, cap_usd: db.cap ?? 50, updated_at: db.cap == null ? null : "2026-12-01" }, error: null };
    },
    from(t) {
      let op = "select"; let row = null; let after = 0; let eq = null; let limit = 1000; let since = 0;
      const run = () => {
        if (fail[t]?.includes(op)) return { data: null, error: { message: `${op} failed` } };
        if (t === "ai_budget_alerts") { const k = `${row.day}:${row.level}`; if (alerts.has(k)) return { error: { message: "duplicate" } }; alerts.add(k); return { error: null }; }
        if (t === "ai_cache" && op === "select") return { data: cache.has(eq) ? { result: cache.get(eq) } : null, error: null };
        if (t === "ai_cache") { cache.set(row.key, row.result); return { error: null }; }
        if (t === "ai_settings") return db.migrated ? { data: null, error: null } : { data: null, error: { code: "PGRST205", message: "no table" } };
        if (t !== "ai_calls") return { data: null, error: null };
        if (op === "insert") { const r = { id: nextId++, created_at: new Date().toISOString(), cost_usd: 0, ...row }; calls.push(r); return { data: { id: r.id }, error: null }; }
        if (op === "update") { Object.assign(calls.find((r) => r.id === eq), row); return { error: null }; }
        if (op === "delete") { calls.splice(calls.findIndex((r) => r.id === eq), 1); return { error: null }; }
        return { data: calls.filter((r) => r.id > after && Date.parse(r.created_at) >= since).sort((a, b) => a.id - b.id).slice(0, limit).map((r) => ({ ...r })), error: null };
      };
      const answer = async () => { await new Promise((r) => setImmediate(r)); return run(); };
      const q = {
        select() { return q; }, gte(_k, v) { since = Date.parse(v); return q; }, order() { return q; }, limit(n) { limit = n; return q; },
        gt(_k, v) { after = v; return q; }, eq(_k, v) { eq = v; return q; },
        range: async (a, b) => ({ data: calls.slice(a, b + 1), error: null }),
        insert(r) { op = "insert"; row = r; return q; }, update(r) { op = "update"; row = r; return q; }, upsert(r) { op = "upsert"; row = r; return q; }, delete() { op = "delete"; return q; },
        single: answer, maybeSingle: answer, then: (res, rej) => answer().then(res, rej),
      };
      return q;
    },
  };
  return db;
}

// ── Config ──────────────────────────────────────────────────────

test("models: Haiku and Sonnet only, no Opus, each priced", () => {
  assert.deepEqual(Object.keys(MODELS).sort(), ["haiku", "sonnet"]);
  for (const m of Object.values(MODELS)) assert.ok(PRICES[m], `${m} priced`);
  assert.doesNotMatch(JSON.stringify({ MODELS, PRICES, TASKS }), /opus/i);
  for (const [name, t] of Object.entries(TASKS)) {
    assert.ok(MODELS[t.tier], `${name} has a configured tier`);
    assert.ok(Number.isInteger(t.maxTokens) && t.maxTokens > 0 && t.maxTokens <= 12000, `${name} output capped`);
    assert.ok(t.feature, `${name} has a feature`);
    if (t.escalate) assert.equal(t.tier, "haiku", `${name} escalates from Haiku`);
  }
});

test("tasks by difficulty: cheap work on Haiku, models and proposals on Sonnet or escalating", () => {
  for (const t of ["safety", "promise-filter", "promise-proxy", "moat-filter", "moat-verify", "chat-simple", "learn-short"]) assert.equal(TASKS[t].tier, "haiku", t);
  for (const t of ["build-model", "learn-explain", "model-question", "promise-explain", "moat-extract", "moat-summary"]) assert.equal(TASKS[t].tier, "sonnet", t);
  for (const t of ["assumptions", "promise-extract", "promise-match", "engine-extract"]) assert.equal(TASKS[t].escalate, true, t);
  // Paused when the budget is spent: the tracker, the moat filing reader and proposals only.
  const nonEssential = Object.entries(TASKS).filter(([, t]) => !t.essential).map(([k]) => k).sort();
  assert.deepEqual(nonEssential, ["assumptions", "moat-extract", "moat-filter", "moat-summary", "moat-verify", "promise-explain", "promise-extract", "promise-filter", "promise-match", "promise-proxy"]);
  assert.ok(DAILY_BUDGET_USD > 0);
});

test("no model name appears outside lib/ai/config.js (tests aside)", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", ".next", ".git"].includes(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      // estimate-ai-costs.mjs prices the old main model for the "before"
      // column; it never calls it.
      else if (/\.(m?js|jsx)$/.test(name) && !/\.test\.m?js$/.test(name) && !p.endsWith(join("lib", "ai", "config.js")) && !p.endsWith("estimate-ai-costs.mjs")) {
        if (/claude-(haiku|sonnet|opus|fable|mythos)-\d/.test(readFileSync(p, "utf8"))) offenders.push(p.slice(ROOT.length));
      }
    }
  };
  for (const d of ["app", "lib", "scripts", "pipeline"]) walk(join(ROOT, d));
  assert.deepEqual(offenders, []);
});

test("no feature calls the API transport directly", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p); continue; }
      if (!/\.m?js$/.test(name) || /\.test\.m?js$/.test(name)) continue;
      const rel = p.slice(ROOT.length);
      if (["lib/claude.js", "lib/ai/index.js"].includes(rel) || rel.startsWith("scripts/")) continue;
      if (/postToClaude|callClaude/.test(readFileSync(p, "utf8"))) offenders.push(rel);
    }
  };
  for (const d of ["app", "lib", "pipeline"]) walk(join(ROOT, d));
  assert.deepEqual(offenders, []);
});

// ── Request body ────────────────────────────────────────────────

test("body: output capped by the task, long prompts and history cached, thinking off where set", () => {
  const long = "x".repeat(5000);
  const b = buildBody("build-model", MODELS.sonnet, { system: long, messages: [...user("a"), { role: "assistant", content: "b" }, ...user("c")], maxTokens: 99999 });
  assert.equal(b.max_tokens, TASKS["build-model"].maxTokens, "never more than the task's cap");
  assert.deepEqual(b.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(b.messages[2].content[0].cache_control, { type: "ephemeral" }, "conversation history cached");
  assert.equal(b.messages[0].content, "a");
  const short = buildBody("chat-simple", MODELS.haiku, { system: "short", messages: user("What is EBITDA?") });
  assert.equal(short.system, "short");
  assert.equal(short.messages[0].content, "What is EBITDA?");
  const passages = buildBody("promise-extract", MODELS.haiku, { system: long, messages: user("y".repeat(5000)), format: { type: "object" } });
  assert.ok(Array.isArray(passages.messages[0].content), "long filing passages cached");
  assert.equal(passages.output_config.effort, "medium");
  assert.deepEqual(buildBody("safety", MODELS.haiku, { system: "s", messages: user("x") }).thinking, { type: "disabled" });
});

// ── Escalation ──────────────────────────────────────────────────

test("escalation: Haiku first; Sonnet once when the answer fails the checks", async () => {
  _resetAIState();
  const seen = [];
  const post = async (body) => { seen.push(body.model); return reply(body.model === MODELS.haiku ? "not json" : '{"ok":true}', body.model); };
  const r = await aiCall("assumptions", { system: "s", messages: user("x"), validate: (t) => { JSON.parse(t); return true; }, post, db: null });
  assert.deepEqual(seen, [MODELS.haiku, MODELS.sonnet]);
  assert.equal(r.escalated, true);
  assert.equal(r.text, '{"ok":true}');
  assert.equal(r.calls.length, 2);
  assert.ok(Math.abs(r.cost - (costOf(MODELS.haiku, { input_tokens: 100, output_tokens: 10 }) + costOf(MODELS.sonnet, { input_tokens: 100, output_tokens: 10 }))) < 1e-12);

  seen.length = 0;
  const ok = await aiCall("assumptions", { system: "s", messages: user("x"), validate: () => true, post: async (body) => { seen.push(body.model); return reply("{}", body.model); }, db: null });
  assert.deepEqual(seen, [MODELS.haiku], "a passing Haiku answer is used as is");
  assert.equal(ok.escalated, false);

  seen.length = 0;
  await aiCall("build-model", { system: "s", messages: user("x"), validate: () => false, post: async (body) => { seen.push(body.model); return reply("t", body.model); }, db: null });
  assert.deepEqual(seen, [MODELS.sonnet], "non-escalating tasks are never retried");
});

test("escalation: both answers failing returns the last one, marked", async () => {
  _resetAIState();
  const r = await aiCall("promise-match", { system: "s", messages: user("x"), validate: () => false, post: async (b) => reply("bad", b.model), db: null });
  assert.equal(r.failedChecks, true);
  assert.equal(r.calls.length, 2);
});

// ── Spending limits and budget ──────────────────────────────────

test("spending limit and credit errors become 'AI features are temporarily unavailable'", async () => {
  _resetAIState();
  assert.ok(isSpendingLimitError(new ClaudeApiError(400, "invalid_request_error", "You have reached your specified API usage limits.")));
  assert.ok(isSpendingLimitError(new ClaudeApiError(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.")));
  assert.ok(!isSpendingLimitError(new ClaudeApiError(529, "overloaded_error", "Overloaded")));
  let calls = 0;
  const limited = async () => { calls++; throw new ClaudeApiError(400, "invalid_request_error", "You have reached your specified API usage limits."); };
  await assert.rejects(aiCall("build-model", { system: "s", messages: user("x"), post: limited, db: null }), (e) => e.code === "ai_unavailable" && e.message === AI_UNAVAILABLE_MESSAGE);
  // Later calls fail fast without calling the API, and the gate says so.
  await assert.rejects(aiCall("safety", { system: "s", messages: user("x"), post: limited, db: null }), (e) => e.code === "ai_unavailable");
  assert.equal(calls, 1);
  assert.equal((await aiGate("build-model", { db: null })).code, "ai_unavailable");
  _resetAIState();
  assert.equal(await aiGate("build-model", { db: null }), null);
  // Other errors pass through unchanged.
  await assert.rejects(aiCall("build-model", { system: "s", messages: user("x"), post: async () => { throw new ClaudeApiError(529, "overloaded_error", "Overloaded"); }, db: null }), (e) => e.status === 529);
});

test("daily budget: non-essential features pause at 100%, safety and chat keep working", async () => {
  _resetAIState();
  // One call that costs the whole budget.
  const tokens = Math.ceil((DAILY_BUDGET_USD / PRICES[MODELS.sonnet][1]) * 1e6) + 1;
  await aiCall("build-model", { system: "s", messages: user("x"), post: async (b) => reply("t", b.model, { input_tokens: 0, output_tokens: tokens }), db: null });
  await assert.rejects(aiCall("assumptions", { system: "s", messages: user("x"), post: async (b) => reply("{}", b.model), db: null }), (e) => e.code === "ai_paused" && /didn't use any of your daily messages/.test(e.message));
  await assert.rejects(aiCall("promise-extract", { system: "s", messages: user("x"), post: async (b) => reply("{}", b.model), db: null }), (e) => e.code === "ai_paused");
  assert.equal((await aiGate("assumptions", { db: null })).code, "ai_paused");
  assert.equal(await aiGate("build-model", { db: null }), null);
  for (const task of ["safety", "build-model", "chat-simple", "learn-lesson", "engine-extract"]) {
    const r = await aiCall(task, { system: "s", messages: user("x"), post: async (b) => reply("ok", b.model), db: null });
    assert.equal(r.text, "ok", `${task} still runs`);
  }
  _resetAIState();
});

// ── Chat pipeline: unavailable AI never uses a daily message ────

test("chat: AI unavailable before the call uses no message; during the call the message is given back", async () => {
  let consumed = 0;
  let refunded = 0;
  const deps = {
    classify: async () => false,
    consumeSafetyScreen: async () => true,
    consumeUsage: async () => { consumed++; return { allowed: true, used: consumed, limit: 30 }; },
    generate: async () => ({ reply: "hi" }),
    refund: async () => { refunded++; },
  };
  const before = await runChatPipeline(user("Build a DCF"), { ...deps, gate: async () => ({ code: "ai_unavailable", message: AI_UNAVAILABLE_MESSAGE }) });
  assert.equal(before.status, "ai_unavailable");
  assert.equal(before.message, AI_UNAVAILABLE_MESSAGE);
  assert.equal(consumed, 0);
  const during = await runChatPipeline(user("Build a DCF"), { ...deps, generate: async () => { const e = new Error(AI_UNAVAILABLE_MESSAGE); e.code = "ai_unavailable"; throw e; } });
  assert.equal(during.status, "ai_unavailable");
  assert.equal(consumed, 1);
  assert.equal(refunded, 1);
  const ok = await runChatPipeline(user("Build a DCF"), deps);
  assert.equal(ok.status, "ok");
});

// ── Which task answers a chat message ───────────────────────────

test("chat routing: simple questions on Haiku, models and lessons on Sonnet", () => {
  assert.ok(isSimpleQuestion("What is EBITDA?"));
  assert.ok(isSimpleQuestion("whats the difference between EV and equity value"));
  assert.ok(!isSimpleQuestion("Build a 3-statement model for a coffee shop"));
  assert.ok(!isSimpleQuestion("What is the IRR if I buy at 8x and sell at 10x?"), "numbers mean work");
  assert.ok(!isSimpleQuestion("Can you walk me through a DCF step by step?"));
  assert.equal(chatTask(user("What is EBITDA?")), "chat-simple");
  assert.equal(chatTask(user("Build a three-statement model for a SaaS startup")), "build-model");
  assert.equal(chatTask(user("What is EBITDA?"), { learn: true }), "learn-short");
  assert.equal(chatTask(user("Teach me how an LBO works"), { learn: true }), "learn-lesson");
  assert.equal(chatTask(user("Build a DCF"), { engine: "dcf" }), "engine-extract");
  assert.equal(chatTask(user("why?"), { inLesson: true }), "model-question");
  const withModel = [...user("Build a DCF"), { role: "assistant", content: "Enterprise value: $1.2B. Implied share price: $42." }, ...user("Why is the terminal value so large?")];
  assert.equal(chatTask(withModel), "model-question");
  assert.equal(modelFor(TASKS[chatTask(withModel)].tier), MODELS.sonnet);
});

test("daily budget blocks before the call is made, and counts every logged call", async () => {
  const { sumCostSince, spentToday, AIRunCap } = await import("./index.js");
  _resetAIState();
  // 2,500 calls: three pages of up to 1,000 rows.
  const db = ledger(Array.from({ length: 2500 }, () => ({ cost_usd: 0.005 })));
  assert.ok(Math.abs(await sumCostSince(db, "2026-01-01") - 12.5) < 1e-9, "all 2,500 rows, not the first 1,000");
  _resetAIState();
  assert.ok((await spentToday({ db })) >= DAILY_BUDGET_USD);
  let posted = 0;
  await assert.rejects(aiCall("assumptions", { system: "s", messages: user("x"), post: async (b) => { posted++; return reply("{}", b.model); }, db }), (e) => e.code === "ai_paused");
  assert.equal(posted, 0, "no API call was made");
  // Per-run cap for scripts.
  _resetAIState();
  process.env.AI_RUN_CAP_USD = "0";
  await assert.rejects(aiCall("build-model", { system: "s", messages: user("x"), post: async (b) => { posted++; return reply("t", b.model); }, db: null }), (e) => e instanceof AIRunCap);
  assert.equal(posted, 0, "the cap stops the call before it's made");
  delete process.env.AI_RUN_CAP_USD;
  _resetAIState();
});

test("hard ceiling: at $30 every AI call stops before it's made, chat and Learn included, and an issue opens once", async () => {
  const { HARD_CEILING_USD } = await import("./config.js");
  assert.equal(HARD_CEILING_USD, 30);
  _resetAIState();
  const issues = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { issues.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true }; };
  process.env.GITHUB_REPOSITORY = "owner/repo"; process.env.GITHUB_ISSUES_TOKEN = "t";
  const db = ledger([{ cost_usd: HARD_CEILING_USD + 0.01 }]);
  try {
    let posted = 0;
    const post = async (b) => { posted++; return reply("ok", b.model); };
    for (const task of ["safety", "build-model", "chat-simple", "learn-lesson", "learn-explain", "engine-extract", "assumptions"]) {
      await assert.rejects(aiCall(task, { system: "s", messages: user("x"), post, db }), (e) => e.code === "ai_unavailable" && e.message === AI_UNAVAILABLE_MESSAGE, task);
      const g = await aiGate(task, { db });
      assert.equal(g.code, "ai_unavailable", task);
      assert.equal(g.message, AI_UNAVAILABLE_MESSAGE);
    }
    assert.equal(posted, 0, "no API call was made");
    assert.equal(issues.length, 1, "one GitHub issue a day");
    assert.match(issues[0].body.title, /hard ceiling \(\$30\)/);
    assert.match(issues[0].url, /api\.github\.com\/repos\/owner\/repo\/issues/);
    // Under the ceiling but over the budget: chat and Learn still run.
    _resetAIState();
    const under = ledger([{ cost_usd: DAILY_BUDGET_USD + 1 }]);
    assert.equal(await aiGate("build-model", { db: under }), null);
    assert.equal((await aiGate("assumptions", { db: under })).code, "ai_paused");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GITHUB_REPOSITORY; delete process.env.GITHUB_ISSUES_TOKEN;
    _resetAIState();
  }
});

test("nightly pre-read spend counts toward the hard ceiling but not the users' daily budget", async () => {
  const { spentToday, userSpentToday, BACKGROUND_PREFIX } = await import("./index.js");
  const db = ledger([{ cost_usd: 8, feature: `${BACKGROUND_PREFIX}promises` }, { cost_usd: 3, feature: "valuation" }]);
  _resetAIState();
  assert.equal(await spentToday({ db }), 11);
  assert.equal(await userSpentToday({ db }), 3);
  // Users' non-essential features still run at $11 total, $3 of it theirs.
  assert.equal(await aiGate("assumptions", { db }), null);
  // A background call is logged under the pre-read prefix.
  _resetAIState();
  process.env.AI_BACKGROUND = "1";
  try {
    await aiCall("promise-filter", { system: "s", messages: user("x"), post: async (b) => reply("{}", b.model), db });
    assert.ok(db.calls.length === 3 && db.calls[2].feature.startsWith(BACKGROUND_PREFIX));
  } finally { delete process.env.AI_BACKGROUND; _resetAIState(); }
  // Over the ceiling, background work stops too.
  db.calls[0].cost_usd = 28;
  process.env.AI_BACKGROUND = "1";
  try {
    await assert.rejects(aiCall("promise-filter", { system: "s", messages: user("x"), post: async (b) => reply("{}", b.model), db }), (e) => e.code === "ai_unavailable");
  } finally { delete process.env.AI_BACKGROUND; _resetAIState(); }
});

// ── Limits hold at the same time and when the database fails ────

const costly = (usd) => async (b) => { await new Promise((r) => setTimeout(r, 5)); return reply("{}", b.model, { input_tokens: 0, output_tokens: Math.floor((usd / PRICES[b.model][1]) * 1e6) }); };

test("many calls at once can't pass the daily budget or the hard ceiling together", async () => {
  const { HARD_CEILING_USD } = await import("./config.js");
  for (const [task, start, limit, code] of [["moat-extract", DAILY_BUDGET_USD - 0.35, DAILY_BUDGET_USD, "ai_paused"], ["build-model", HARD_CEILING_USD - 0.1, HARD_CEILING_USD, "ai_unavailable"]]) {
    _resetAIState();
    const db = ledger([{ cost_usd: start }]);
    let posted = 0;
    const each = task === "moat-extract" ? 0.1 : 0.025; // the longest reply the task allows
    const post = async (b) => { posted++; return costly(each)(b); };
    const out = await Promise.allSettled(Array.from({ length: 20 }, () => aiCall(task, { system: "s", messages: user("x"), post, db })));
    const total = db.calls.reduce((a, r) => a + r.cost_usd, 0);
    assert.ok(total <= limit, `${task}: $${total.toFixed(3)} of $${limit}`);
    assert.ok(posted < 20 && out.some((o) => o.status === "rejected"), "some were refused");
    assert.ok(out.every((o) => o.status === "fulfilled" || o.reason.code === code));
    assert.equal(db.calls.length, 1 + posted, "a refused call leaves no row");
  }
  _resetAIState();
});

test("no AI call when the spend can't be written or read; an unsettled call keeps its reserved cost", async () => {
  for (const op of ["insert", "select"]) {
    _resetAIState();
    const db = ledger([], { fail: { ai_calls: [op] } });
    let posted = 0;
    await assert.rejects(aiCall("safety", { system: "s", messages: user("x"), post: async (b) => { posted++; return reply("ok", b.model); }, db }), (e) => e.code === "ai_unavailable" && e.message === AI_UNAVAILABLE_MESSAGE, op);
    assert.equal(posted, 0, op);
    if (op === "select") assert.equal((await aiGate("safety", { db })).code, "ai_unavailable");
  }
  _resetAIState();
  const db = ledger([], { fail: { ai_calls: ["update"] } });
  await aiCall("assumptions", { system: "s", messages: user("x"), post: async (b) => reply("{}", b.model), db });
  assert.ok(db.calls[0].cost_usd > costOf(MODELS.haiku, { input_tokens: 100, output_tokens: 10 }), "counted at the most it could cost");
  // A timeout may have been billed: it stays counted. An API error wasn't.
  const timedOut = ledger();
  await assert.rejects(aiCall("safety", { system: "s", messages: user("x"), post: async () => { throw new DOMException("aborted", "AbortError"); }, db: timedOut }));
  assert.ok(timedOut.calls[0].cost_usd > 0);
  const refused = ledger();
  await assert.rejects(aiCall("safety", { system: "s", messages: user("x"), post: async () => { throw new ClaudeApiError(529, "overloaded_error", "Overloaded"); }, db: refused }));
  assert.equal(refused.calls[0].cost_usd, 0);
  assert.equal(refused.calls[0].ok, false);
  _resetAIState();
});

test("a saved answer is still used when every limit is reached", async () => {
  const { aiSaved } = await import("./index.js");
  _resetAIState();
  const cache = new Map();
  const input = { system: "s", messages: user("same") };
  await aiCall("assumptions", { ...input, cache: true, post: async (b) => reply("{\"a\":1}", b.model), db: ledger([], { cache }) });
  _resetAIState();
  const full = ledger([{ cost_usd: 31 }], { cache });
  const never = async () => { throw new Error("no call expected"); };
  assert.equal((await aiCall("assumptions", { ...input, cache: true, post: never, db: full })).text, "{\"a\":1}");
  assert.equal(await aiSaved("assumptions", { ...input, db: full }), "{\"a\":1}");
  assert.equal(await aiSaved("assumptions", { system: "s", messages: user("other"), db: full }), null);
  _resetAIState();
});

// ── The monthly cap ─────────────────────────────────────────────

const ok = async (b) => reply("{}", b.model);
const ask = (db, task = "chat-simple", opts = {}) => aiCall(task, { system: "s", messages: user("x"), post: ok, db, ...opts });
const monthStart = () => `${new Date().toISOString().slice(0, 7)}-01T00:00:00Z`;
const capped = (e) => e.code === "ai_unavailable" && e.atLimit && /^AI features have reached this month's limit\. Saved results still work\. New AI requests start again on [A-Z][a-z]+ 1\.$/.test(e.message);

test("monthly cap: the message names the first of next month (UTC), over a year end too", async () => {
  const { aiMonthlyCapMessage } = await import("./index.js");
  assert.equal(aiMonthlyCapMessage(new Date("2026-12-23T12:00:00Z")), "AI features have reached this month's limit. Saved results still work. New AI requests start again on January 1.");
  assert.match(aiMonthlyCapMessage(new Date("2027-01-31T23:59:59Z")), /on February 1\.$/);
});

test("monthly cap: under it calls run; at or over it none do, whatever the task, and refused calls leave no row", async () => {
  for (const [spent, cap, runs] of [[4, 5, true], [5, 5, false], [6, 5, false], [0, 0, false]]) {
    _resetAIState();
    const db = ledger([{ cost_usd: spent }], { cap });
    for (const task of ["safety", "build-model", "learn-explain", "assumptions", "moat-extract"]) {
      const at = `$${spent} of $${cap}, ${task}`;
      const g = await aiGate(task, { db });
      if (runs) { assert.equal(g, null, at); await ask(db, task); continue; }
      assert.ok(capped({ ...g, atLimit: true }), at);
      let posted = 0;
      await assert.rejects(ask(db, task, { post: async (b) => { posted++; return ok(b); } }), capped, at);
      assert.equal(posted, 0, at);
      assert.equal(db.calls.length, 1, at);
    }
  }
  _resetAIState();
});

test("monthly cap: counts pre-read and direct script calls; a call that could pass it is refused", async () => {
  const { aiDirect, BACKGROUND_PREFIX } = await import("./index.js");
  _resetAIState();
  const db = ledger([{ cost_usd: 5, feature: `${BACKGROUND_PREFIX}moat` }], { cap: 5 });
  await assert.rejects(ask(db), capped, "background spend counts");
  process.env.AI_BACKGROUND = "1";
  try { await assert.rejects(ask(db, "moat-extract"), capped, "background work stops"); } finally { delete process.env.AI_BACKGROUND; }
  const body = { model: MODELS.haiku, max_tokens: 1, messages: user("ping") };
  await assert.rejects(aiDirect("health", body, { db, post: ok }), capped);
  db.cap = 6;
  assert.equal((await aiDirect("health", body, { db, post: ok })).text, "{}");
  assert.equal(db.calls.at(-1).feature, "health");
  await assert.rejects(aiDirect("eval", { ...body, model: "unpriced" }, { db, post: ok }), /No price/);
  // Room for a cent, but the longest reply costs more.
  const tight = ledger([{ cost_usd: 4.99 }], { cap: 5 });
  assert.equal(await aiGate("build-model", { db: tight }), null);
  await assert.rejects(ask(tight, "build-model"), capped);
  _resetAIState();
});

test("monthly cap: many calls at once can't pass it together", async () => {
  _resetAIState();
  const db = ledger([{ cost_usd: 4.9 }], { cap: 5 });
  let posted = 0;
  const post = async (b) => { posted++; return costly(0.025)(b); };
  const out = await Promise.allSettled(Array.from({ length: 20 }, () => ask(db, "build-model", { post })));
  assert.ok(db.calls.reduce((a, r) => a + r.cost_usd, 0) <= 5);
  assert.ok(posted < 20);
  assert.ok(out.every((o) => o.status === "fulfilled" || capped(o.reason)));
  assert.equal(db.calls.length, 1 + posted);
  _resetAIState();
});

test("monthly cap: no call when the month can't be read; $50 when nothing is saved or before the migration", async () => {
  const { monthSpend } = await import("./index.js");
  _resetAIState();
  const broken = ledger([], { fail: { ai_month_spend: true } });
  await assert.rejects(ask(broken), (e) => e.code === "ai_unavailable" && !e.atLimit && e.message === AI_UNAVAILABLE_MESSAGE);
  assert.equal((await aiGate("safety", { db: broken })).message, AI_UNAVAILABLE_MESSAGE);
  assert.equal(broken.calls.length, 0);
  // Spread over the month, so only the monthly cap is in play. 2,500 rows: more than one API page.
  const early = { created_at: monthStart() };
  for (const migrated of [true, false]) {
    _resetAIState();
    const rows = Array.from({ length: 2500 }, () => ({ cost_usd: 0.0198, ...early }));
    const db = ledger(rows, { migrated });
    const m = await monthSpend({ db });
    assert.equal(m.capUsd, 50);
    assert.equal(m.updatedAt, null);
    assert.ok(Math.abs(m.usd - 49.5) < 1e-6, `migrated ${migrated}: every row`);
    db.calls.push({ id: 9999, cost_usd: 1, feature: "x", ...early });
    await assert.rejects(ask(db), capped, `migrated ${migrated}`);
  }
  _resetAIState();
  const noLedger = ledger([], { migrated: false, fail: { ai_calls: ["select"] } });
  await assert.rejects(ask(noLedger), (e) => e.code === "ai_unavailable" && !e.atLimit);
  _resetAIState();
  const noSetting = ledger([], { migrated: false, fail: { ai_settings: ["select"] } });
  await assert.rejects(ask(noSetting), (e) => e.code === "ai_unavailable" && !e.atLimit, "a cap that can't be read isn't the default");
  _resetAIState();
});

test("monthly cap: a new month starts at zero; the daily limits still apply first when lower", async (t) => {
  const { monthSpend } = await import("./index.js");
  for (const migrated of [true, false]) {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T23:59:00Z") });
    _resetAIState();
    const db = ledger([{ cost_usd: 60, created_at: "2026-12-10T00:00:00Z" }], { migrated });
    await assert.rejects(ask(db), capped);
    t.mock.timers.setTime(Date.parse("2027-01-01T00:00:01Z"));
    assert.equal((await monthSpend({ db })).usd, 0);
    assert.equal(await aiGate("build-model", { db }), null);
    await ask(db);
    t.mock.timers.reset();
  }
  // $31 today, under a $100 cap: the daily ceiling's own message.
  _resetAIState();
  const daily = ledger([{ cost_usd: 31 }], { cap: 100 });
  await assert.rejects(ask(daily), (e) => e.message === AI_UNAVAILABLE_MESSAGE);
  _resetAIState();
  const budget = ledger([{ cost_usd: DAILY_BUDGET_USD + 1 }], { cap: 100 });
  assert.equal((await aiGate("assumptions", { db: budget })).code, "ai_paused");
  _resetAIState();
});

test("monthly cap: saved answers are still used, and a saved-only request never calls", async () => {
  _resetAIState();
  const cache = new Map();
  await ask(ledger([], { cache }), "engine-extract", { cache: true });
  const db = ledger([{ cost_usd: 5 }], { cap: 5, cache });
  const never = async () => { throw new Error("no call expected"); };
  for (const savedOnly of [false, true]) assert.equal((await ask(db, "engine-extract", { cache: true, savedOnly, post: never })).cached, true);
  await assert.rejects(ask(ledger(), "engine-extract", { cache: true, savedOnly: true, post: never }), (e) => e.code === "ai_unavailable");
  _resetAIState();
});

test("monthly cap in chat: a saved model comes back without using a message; otherwise the plain message", async () => {
  const { aiMonthlyCapMessage } = await import("./index.js");
  const base = {
    classify: async () => false, consumeSafetyScreen: async () => true,
    consumeUsage: async () => { throw new Error("no message used"); }, generate: async () => { throw new Error("no new call"); },
    gate: async () => ({ code: "ai_unavailable", message: aiMonthlyCapMessage() }),
  };
  const saved = await runChatPipeline(user("Build a DCF"), { ...base, saved: async () => ({ kind: "dcf" }) });
  assert.deepEqual([saved.status, saved.result, saved.usage], ["ok", { kind: "dcf" }, null]);
  for (const none of [async () => null, async () => { throw new Error("none saved"); }]) {
    const out = await runChatPipeline(user("Build a DCF"), { ...base, saved: none });
    assert.deepEqual([out.status, out.message], ["ai_unavailable", aiMonthlyCapMessage()]);
  }
});

test("monthly cap: stored moat, tracker and suggestion results come before the AI check or survive it", () => {
  const src = (p) => readFileSync(join(ROOT, p), "utf8");
  const moat = src("app/api/valuation/moat/route.js");
  assert.ok(moat.indexOf("if (row?.evidence && !stale) return") < moat.indexOf("await aiGate("));
  assert.match(moat, /if \(paused\) return NextResponse\.json\(\{ evidence: clientEvidence\(row\?\.evidence\)/);
  const promises = src("app/api/valuation/promises/route.js");
  assert.ok(promises.indexOf("latest === cached.latestAccession)) return") < promises.indexOf("await aiGate("));
  assert.match(promises, /if \(paused\) return NextResponse\.json\(\{ \.\.\.\(cached \? forClient\(cached, latest\)/);
  assert.match(src("app/api/valuation/assumptions/route.js"), /saved: \(system, text\) => aiSaved\(/);
  assert.match(src("app/api/chat/route.js"), /saved: \(msgs\) => generateResponse\(msgs, \{[^}]*savedOnly: true \}\)/);
  // Nothing outside lib/ai posts to the AI service, scripts included; the
  // cost estimate only counts tokens, which is free.
  for (const f of readdirSync(join(ROOT, "scripts"))) {
    if (!/\.m?js$/.test(f)) continue;
    assert.doesNotMatch(src(`scripts/${f}`), /postToClaude|\/v1\/messages(?!\/count_tokens)/, f);
  }
});
