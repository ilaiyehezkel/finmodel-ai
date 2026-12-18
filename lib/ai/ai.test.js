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
  // A fake database with 2,500 calls: three pages of up to 1,000 rows.
  const rows = Array.from({ length: 2500 }, () => ({ cost_usd: 0.005 }));
  const db = { from: () => { const q = { _r: [0, 0], select() { return q; }, gte() { return q; }, order() { return q; }, range(a, b) { return Promise.resolve({ data: rows.slice(a, b + 1), error: null }); }, eq() { return q; }, maybeSingle() { return Promise.resolve({ data: null }); }, insert() { return Promise.resolve({}); }, upsert() { return Promise.resolve({}); } }; return q; } };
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
  const alerts = new Set();
  const spend = HARD_CEILING_USD + 0.01;
  const db = { from: (t) => { const q = { select() { return q; }, gte() { return q; }, order() { return q; }, eq() { return q; },
    range(a) { return Promise.resolve({ data: a === 0 ? [{ cost_usd: spend }] : [], error: null }); },
    maybeSingle() { return Promise.resolve({ data: null }); },
    insert(row) { if (t !== "ai_budget_alerts") return Promise.resolve({}); const k = `${row.day}:${row.level}`; if (alerts.has(k)) return Promise.resolve({ error: { message: "duplicate" } }); alerts.add(k); return Promise.resolve({ error: null }); },
    upsert() { return Promise.resolve({}); }, delete() { return q; }, update() { return q; } }; return q; } };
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
    const under = { ...db, from: (t) => { const q = db.from(t); q.range = (a) => Promise.resolve({ data: a === 0 ? [{ cost_usd: DAILY_BUDGET_USD + 1 }] : [], error: null }); return q; } };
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
  const rows = [{ cost_usd: 8, feature: `${BACKGROUND_PREFIX}promises` }, { cost_usd: 3, feature: "valuation" }];
  const logged = [];
  const db = { from: (t) => { const q = { select() { return q; }, gte() { return q; }, order() { return q; }, eq() { return q; },
    range(a) { return Promise.resolve({ data: a === 0 ? rows : [], error: null }); }, maybeSingle() { return Promise.resolve({ data: null }); },
    insert(row) { if (t === "ai_calls") logged.push(row); return Promise.resolve({ error: null }); }, upsert() { return Promise.resolve({}); }, delete() { return q; }, update() { return q; } }; return q; } };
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
    assert.ok(logged.length && logged.every((r) => r.feature.startsWith(BACKGROUND_PREFIX)));
  } finally { delete process.env.AI_BACKGROUND; _resetAIState(); }
  // Over the ceiling, background work stops too.
  rows[0].cost_usd = 28;
  process.env.AI_BACKGROUND = "1";
  try {
    await assert.rejects(aiCall("promise-filter", { system: "s", messages: user("x"), post: async (b) => reply("{}", b.model), db }), (e) => e.code === "ai_unavailable");
  } finally { delete process.env.AI_BACKGROUND; _resetAIState(); }
});
