// The one way the app calls the AI model. aiCall(task, …):
//   - picks the model from the task's tier (lib/ai/config.js);
//   - for escalating tasks, tries Haiku first and retries once on Sonnet when
//     `validate(text)` rejects the answer (word-for-word quotes, numbers, JSON);
//   - caps output with the task's maxTokens;
//   - adds prompt-cache breakpoints for long system prompts and repeated
//     context (conversation history, filing passages);
//   - answers from ai_cache when `cache` is set and the same work was done before;
//   - logs model, tokens, cost and escalation of every call to ai_calls;
//   - pauses non-essential tasks once the daily budget is spent, alerting at 80%;
//   - stops every new call once the monthly cap is reached (set on
//     /admin/status); saved answers are still used;
//   - counts the most a call could cost before it's made (reserveSpend), so
//     calls made at the same time can't pass a limit together;
//   - turns Anthropic spending-limit and credit errors into AIUnavailable, so
//     routes show a friendly message and give back the user's daily message.

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { postToClaudeFull, costOf } from "../claude.js";
import { TASKS, PRICES, ESCALATE_TO, CACHE_MIN_CHARS, DAILY_BUDGET_USD, BUDGET_ALERT_SHARE, HARD_CEILING_USD, MONTHLY_CAP_DEFAULT_USD, UNAVAILABLE_RECHECK_MS, modelFor } from "./config.js";

export const AI_UNAVAILABLE_MESSAGE = "AI features are temporarily unavailable. Everything else works as usual, and this didn't use any of your daily messages. Please try again later.";
export const AI_PAUSED_MESSAGE = (what) => `${what} is paused for the rest of today (UTC) to keep AI costs within budget. Modeling chat, Learn mode and everything else still work, and this didn't use any of your daily messages.`;

// Shown when the monthly cap is reached. Months are UTC, like the daily limits.
export function aiMonthlyCapMessage(now = new Date()) {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const date = next.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  return `AI features have reached this month's limit. Saved results still work. New AI requests start again on ${date}.`;
}

// `atLimit`: one of our own spending limits stopped the call, not a fault.
export class AIUnavailable extends Error {
  constructor(reason, { message = AI_UNAVAILABLE_MESSAGE, atLimit = false } = {}) { super(message); this.name = "AIUnavailable"; this.code = "ai_unavailable"; this.reason = reason; this.atLimit = atLimit; }
}
// The monthly cap: handled everywhere like AIUnavailable, with its own message.
export class AIMonthlyCap extends AIUnavailable {
  constructor(cap) { super(`monthly cap ($${cap})`, { message: aiMonthlyCapMessage(), atLimit: true }); this.name = "AIMonthlyCap"; }
}
const FEATURE_LABELS = { "promise-tracker": "The management tracker", assumptions: "AI-suggested assumptions", moat: "Reading filings for the moat page" };
export class AIPaused extends Error {
  constructor(feature) { super(AI_PAUSED_MESSAGE(FEATURE_LABELS[feature] || "This AI feature")); this.name = "AIPaused"; this.code = "ai_paused"; this.feature = feature; }
}
export class AIRunCap extends Error {
  constructor(cap, spent) { super(`Stopped: this run has spent $${spent.toFixed(2)} of its $${cap.toFixed(2)} AI cap (AI_RUN_CAP_USD).`); this.name = "AIRunCap"; this.code = "ai_run_cap"; }
}
const runCap = (env = process.env) => { const n = Number(env.AI_RUN_CAP_USD); return env.AI_RUN_CAP_USD && Number.isFinite(n) && n >= 0 ? n : null; };
export const runSpend = () => state.run.usd;
export const isAIUnavailable = (e) => e?.code === "ai_unavailable";
export const isAIPaused = (e) => e?.code === "ai_paused";

// Anthropic errors that mean the account can't spend more right now.
const LIMIT_ERROR = /usage limit|spend(ing)? limit|credit balance|billing|insufficient (credit|funds)|payment/i;
export const isSpendingLimitError = (err) => !!err && (err.status === 402 || LIMIT_ERROR.test(String(err.apiMessage || err.message || "")));

// ── Service-role client (logging, cache, status) ────────────────

let adminDb;
function admin(env = process.env) {
  if (adminDb !== undefined) return adminDb;
  adminDb = env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SECRET_KEY
    ? createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
    : null;
  return adminDb;
}

// ── Availability (spending limit / credit errors) ───────────────

const freshState = () => ({
  unavailableAt: 0, reason: null, statusReadAt: 0,
  spend: { day: null, usd: 0, bg: 0 },
  settled: { day: null, id: 0, usd: 0, bg: 0 },
  month: { month: null, usd: 0 },                          // this process's own count (no database)
  settledMonth: { day: null, id: 0, usd: 0, bg: 0 },       // before the monthly cap migration
  run: { usd: 0 },
});
const state = freshState();

// Background work (the nightly pre-read, AI_BACKGROUND set): its calls are
// logged under "preread:<feature>". They count toward the hard ceiling but
// not the daily budget, so pre-reading never pauses features for users; the
// run's own cap (AI_RUN_CAP_USD) limits it.
export const BACKGROUND_PREFIX = "preread:";
const background = (env = process.env) => !!env.AI_BACKGROUND;
const featureOf = (t) => (background() ? `${BACKGROUND_PREFIX}${t.feature}` : t.feature);
export const isBackgroundFeature = (f) => String(f || "").startsWith(BACKGROUND_PREFIX);

async function readUnavailable(db) {
  if (Date.now() - state.statusReadAt < 60_000 || !db) return;
  state.statusReadAt = Date.now();
  try {
    const { data } = await db.from("ai_status").select("unavailable_since, reason, checked_at").eq("id", 1).maybeSingle();
    if (data?.unavailable_since) { state.unavailableAt = Date.parse(data.checked_at); state.reason = data.reason; } else state.unavailableAt = 0;
  } catch { /* keep the local state */ }
}

async function setUnavailable(db, reason) {
  state.unavailableAt = Date.now();
  state.reason = reason;
  if (db) {
    try { await db.from("ai_status").upsert({ id: 1, unavailable_since: new Date().toISOString(), reason: String(reason).slice(0, 300), checked_at: new Date().toISOString() }); } catch { /* ignore */ }
  }
}

async function clearUnavailable(db) {
  if (!state.unavailableAt) return;
  state.unavailableAt = 0;
  state.reason = null;
  if (db) {
    try { await db.from("ai_status").upsert({ id: 1, unavailable_since: null, reason: null, checked_at: new Date().toISOString() }); } catch { /* ignore */ }
  }
}

// True while a recent spending-limit error says calls would fail.
export async function aiUnavailable({ db = admin() } = {}) {
  await readUnavailable(db);
  return state.unavailableAt > 0 && Date.now() - state.unavailableAt < UNAVAILABLE_RECHECK_MS;
}

// ── Budget ──────────────────────────────────────────────────────

const today = () => new Date().toISOString().slice(0, 10);

// Supabase returns at most 1,000 rows per request (the API's max-rows), so a
// single select undercounts a busy day and the budget would never trip: read
// it page by page. An error keeps the local figure.
export async function sumCostSplit(db, since, { page = 1000, maxPages = 500 } = {}) {
  let usd = 0;
  let bg = 0;
  for (let i = 0; i < maxPages; i++) {
    const { data, error } = await db.from("ai_calls").select("cost_usd, feature").gte("created_at", since).order("id").range(i * page, (i + 1) * page - 1);
    if (error) throw error;
    for (const r of data || []) { usd += r.cost_usd || 0; if (isBackgroundFeature(r.feature)) bg += r.cost_usd || 0; }
    if (!data || data.length < page) break;
  }
  return { usd, bg };
}
export async function sumCostSince(db, since, opts) {
  return (await sumCostSplit(db, since, opts)).usd;
}

// Everything spent today (UTC), background included: the hard ceiling.
export async function spentToday({ db = admin() } = {}) {
  return (await spendToday(db)).usd;
}

// Spent today by and for users (background pre-reads left out): the daily budget.
export async function userSpentToday({ db = admin() } = {}) {
  const s = await spendToday(db);
  return s.usd - s.bg;
}

// Today's spend. With a database: every row of ai_calls for the day, read
// now (never a saved figure, which another server could have made wrong), and
// it throws when they can't be read. Rows over SETTLED_AFTER_MS old no longer
// change, so their sum is kept and only newer rows are read again. Without a
// database (local use): this process's own count.
const SETTLED_AFTER_MS = 10 * 60 * 1000; // calls time out after 2 minutes
async function spendToday(db) {
  const day = today();
  if (!db) {
    if (state.spend.day !== day) state.spend = { day, usd: 0, bg: 0 };
    return state.spend;
  }
  state.spend = await sumFrom(db, day, "settled");
  return state.spend;
}

// Every row of ai_calls from `day` (UTC) on. `slot`: where the settled part
// is kept between reads.
async function sumFrom(db, day, slot) {
  if (state[slot].day !== day) state[slot] = { day, id: 0, usd: 0, bg: 0 };
  const base = { ...state[slot] };
  let { usd, bg } = base;
  const next = { ...base };
  let settled = true;
  const cutoff = Date.now() - SETTLED_AFTER_MS;
  const page = 1000; // the API's max-rows; read on from the last id, since refused calls' rows are deleted
  for (let after = base.id; ;) {
    const { data, error } = await db.from("ai_calls").select("id, created_at, cost_usd, feature")
      .gte("created_at", `${day}T00:00:00Z`).gt("id", after).order("id").limit(page);
    if (error) throw error;
    for (const r of data || []) {
      const cost = r.cost_usd || 0;
      const own = isBackgroundFeature(r.feature) ? cost : 0;
      usd += cost;
      bg += own;
      if (settled && r.id && Date.parse(r.created_at) < cutoff) { next.id = r.id; next.usd = usd; next.bg = bg; } else settled = false;
    }
    if (!data || data.length < page) break;
    after = data[data.length - 1].id;
  }
  if (state[slot].day === day && next.id > state[slot].id) state[slot] = next;
  return { day, usd, bg };
}

// ── The monthly cap ─────────────────────────────────────────────

const thisMonth = () => today().slice(0, 7);

// This process's own count for the month, used without a database.
function localMonth() {
  const month = thisMonth();
  if (state.month.month !== month) state.month = { month, usd: 0 };
  return state.month;
}

// The function or table isn't there yet: the migration hasn't been applied.
const NOT_CREATED = new Set(["PGRST202", "PGRST205", "42883", "42P01"]);

// Everything spent this month (UTC), background work included, and the cap:
// { month, usd, capUsd, updatedAt }. updatedAt is null while no cap is saved
// and the default applies. The database adds up the month
// (public.ai_month_spend). Until migration 20261229000000_ai_monthly_cap.sql
// is applied the rows are read here instead. Throws when either figure can't
// be read, so no call is made.
export async function monthSpend({ db = admin() } = {}) {
  const month = thisMonth();
  if (!db) return { month, usd: localMonth().usd, capUsd: MONTHLY_CAP_DEFAULT_USD, updatedAt: null };
  // A client without rpc (a test's fake) takes the same row-by-row path.
  const { data, error } = db.rpc
    ? await db.rpc("ai_month_spend", { p_since: `${month}-01T00:00:00Z` })
    : { data: null, error: { code: "PGRST202" } };
  if (!error) {
    if (!Number.isFinite(data?.spent_usd) || !Number.isFinite(data?.cap_usd)) throw new Error("ai_month_spend gave no figures");
    return { month, usd: data.spent_usd, capUsd: data.cap_usd, updatedAt: data.updated_at ?? null };
  }
  if (!NOT_CREATED.has(error.code)) throw error;
  // A saved cap still counts if only the function is missing.
  const [saved, sum] = await Promise.all([
    db.from("ai_settings").select("monthly_cap_usd, updated_at").eq("id", 1).maybeSingle(),
    sumFrom(db, `${month}-01`, "settledMonth"),
  ]);
  if (saved.error && !NOT_CREATED.has(saved.error.code)) throw saved.error;
  const row = saved.error ? null : saved.data;
  if (row && !Number.isFinite(row.monthly_cap_usd)) throw new Error("the saved monthly cap isn't a number");
  return { month, usd: sum.usd, capUsd: row ? row.monthly_cap_usd : MONTHLY_CAP_DEFAULT_USD, updatedAt: row?.updated_at ?? null };
}

// The alert level stored for the hard ceiling.
const CEILING_LEVEL = 300;

// Over the hard ceiling: nothing runs, whatever the task. Opens the issue
// (once a day) if the spend that crossed it came from another instance.
async function overCeiling(db) {
  const usd = await spentToday({ db });
  if (usd < HARD_CEILING_USD) return false;
  await budgetAlert(db, CEILING_LEVEL, usd);
  return true;
}

// Opens a GitHub issue (the owner gets an email) once per day and level.
async function budgetAlert(db, level, usd, env = process.env) {
  if (!db) return;
  const { error } = await db.from("ai_budget_alerts").insert({ day: today(), level });
  if (error) return; // already sent today (primary key) or the table isn't there
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_ISSUES_TOKEN;
  if (!repo || !token) return;
  const ceiling = level === CEILING_LEVEL;
  const title = ceiling
    ? `AI spend reached the hard ceiling ($${HARD_CEILING_USD}) on ${today()}: all AI features stopped`
    : level >= 100
      ? `AI spend reached the daily budget ($${DAILY_BUDGET_USD}) on ${today()}: non-essential features paused`
      : `AI spend reached ${level}% of the daily budget on ${today()}`;
  const body = `Spent so far today (UTC): $${usd.toFixed(2)} (budget $${DAILY_BUDGET_USD}, hard ceiling $${HARD_CEILING_USD}).\n\n`
    + (ceiling ? "Every AI call is stopped until midnight UTC, including the AI safety screen, modeling chat and Learn mode. Users see \"AI features are temporarily unavailable\" and no daily message is used. The keyword safety check keeps running. Check /admin/status for what drove the spend.\n\n"
      : level >= 100 ? "The promise tracker and assumption proposals are paused until midnight UTC. The safety check, modeling chat and Learn mode keep working.\n\n" : "")
    + "See /admin/status for spend by day, feature and model. The budget is DAILY_BUDGET_USD in lib/ai/config.js.";
  try {
    await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "finmodel-ai" },
      body: JSON.stringify({ title, body }),
    });
  } catch { /* the alert row is written; the issue can be opened by hand */ }
}

// `usd` is added to the day's count: what a call cost, less what was reserved for it.
async function noteSpend(db, usd) {
  const d = today();
  if (state.spend.day !== d) state.spend = { day: d, usd: 0, bg: 0 };
  state.spend.usd = Math.max(0, state.spend.usd + usd);
  if (background()) state.spend.bg += usd;
  const share = (state.spend.usd - state.spend.bg) / DAILY_BUDGET_USD;
  if (state.spend.usd >= HARD_CEILING_USD) await budgetAlert(db, CEILING_LEVEL, state.spend.usd);
  else if (share >= 1) await budgetAlert(db, 100, state.spend.usd);
  else if (share >= BUDGET_ALERT_SHARE) await budgetAlert(db, 80, state.spend.usd);
}

// What a route checks before using a daily message: null when the task can
// run, else { code, message }.
export async function aiGate(task, { what = "This feature", db = admin() } = {}) {
  const t = TASKS[task];
  if (!t) throw new Error(`Unknown AI task "${task}"`);
  const unavailable = { code: "ai_unavailable", message: AI_UNAVAILABLE_MESSAGE };
  if (await aiUnavailable({ db })) return unavailable;
  try {
    const month = await monthSpend({ db });
    if (month.usd >= month.capUsd) return { code: "ai_unavailable", message: aiMonthlyCapMessage() };
    if (await overCeiling(db)) return unavailable;
    if (!t.essential && !background() && (await userSpentToday({ db })) >= DAILY_BUDGET_USD) return { code: "ai_paused", message: AI_PAUSED_MESSAGE(what) };
  } catch {
    return unavailable; // the spend or the cap can't be read, so no call would be made
  }
  return null;
}

// ── Reserving a call's cost ─────────────────────────────────────

// The most one call can cost: at least two characters a token (English text
// is about four), all of it written to the cache, and the longest reply.
export function mostCost(model, body) {
  return costOf(model, { cache_creation_input_tokens: Math.ceil(JSON.stringify(body).length / 2), output_tokens: body.max_tokens });
}

// Counts the most a call could cost before it's made, so calls made at the
// same time, on any server, can't pass a limit together: the row is written
// first and the day's and month's totals read after it, so the later of two
// calls always sees the earlier one. Refuses when the total would pass the
// monthly cap, the daily hard ceiling ($30) or, for a feature that can wait,
// the daily budget ($10), and when the database can't be written or read.
// settleSpend puts in the real cost.
async function reserveSpend(db, t, taskName, model, body, flags) {
  const usd = mostCost(model, body);
  const cap = runCap();
  if (cap != null && state.run.usd + usd > cap) throw new AIRunCap(cap, state.run.usd);
  state.run.usd += usd;
  const own = { db, usd, id: null };
  const refuse = async (err) => { state.run.usd -= usd; await dropReservation(own); throw err; };
  let day;
  let month;
  try {
    if (db) {
      const { data, error } = await db.from("ai_calls").insert({ feature: featureOf(t), task: taskName, model, cost_usd: usd, error: "in progress", ...flags }).select("id").single();
      if (error) throw error;
      own.id = data.id;
      [day, month] = await Promise.all([spendToday(db), monthSpend({ db })]);
    } else {
      day = await spendToday(null);
      day.usd += usd;
      if (background()) day.bg += usd;
      localMonth().usd += usd;
      month = await monthSpend({ db: null });
    }
  } catch {
    return refuse(new AIUnavailable("the AI spend or the monthly cap couldn't be read"));
  }
  if (month.usd > month.capUsd) return refuse(new AIMonthlyCap(month.capUsd));
  if (day.usd > HARD_CEILING_USD) {
    if (day.usd - usd >= HARD_CEILING_USD * 0.9) await budgetAlert(db, CEILING_LEVEL, day.usd - usd);
    return refuse(new AIUnavailable(`daily hard ceiling ($${HARD_CEILING_USD})`, { atLimit: true }));
  }
  const users = day.usd - day.bg;
  if (!t.essential && !background() && users > DAILY_BUDGET_USD) {
    if (users - usd >= DAILY_BUDGET_USD * 0.9) await budgetAlert(db, 100, users - usd);
    return refuse(new AIPaused(t.feature));
  }
  return own;
}

// A refused call's row is taken out again. If that fails it stays counted,
// which only means less is spent.
async function dropReservation(own) {
  if (own.db) {
    if (own.id != null) try { await own.db.from("ai_calls").delete().eq("id", own.id); } catch { /* stays counted */ }
    return;
  }
  state.spend.usd -= own.usd;
  if (background()) state.spend.bg -= own.usd;
  addLocalMonth(-own.usd);
}

function addLocalMonth(usd) {
  const m = localMonth();
  m.usd = Math.max(0, m.usd + usd);
}

// The call's real cost and details in place of the reservation. If the
// write fails twice, the higher reserved cost stays counted.
async function settleSpend(own, usd, row) {
  state.run.usd += usd - own.usd;
  if (own.db) {
    for (let i = 0; i < 2; i++) {
      try {
        const { error } = await own.db.from("ai_calls").update({ error: null, ...row, cost_usd: usd }).eq("id", own.id);
        if (!error) break;
      } catch { /* tried again once */ }
    }
  }
  if (!own.db) addLocalMonth(usd - own.usd);
  await noteSpend(own.db, usd - own.usd);
}

// A failed request that can't have been billed: the API answered with an
// error, or was never reached. Anything else (a timeout, a dropped
// connection) may have been, so its reserved cost stays counted.
const NEVER_SENT = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/;
const notBilled = (err) => !!err?.status || NEVER_SENT.test(String(err?.cause?.code || err?.code || ""));

// ── Logging and the result cache ────────────────────────────────

async function logCall(db, row) {
  if (!db) return;
  try { await db.from("ai_calls").insert(row); } catch { /* logging never breaks a reply */ }
}

// `owner`: the account whose own words the answer came from (the Build
// chat). Its ID is in the key, so deleting the account deletes the answer
// (lib/accountData.js), and nobody else's request is answered with it.
export const cacheKey = (taskName, input, owner = null) => `${taskName}:${owner ? `u:${owner}:` : ""}${hash(input)}`;
const hash = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 40);

async function cacheGet(db, key) {
  if (!db) return null;
  try {
    const { data } = await db.from("ai_cache").select("result").eq("key", key).maybeSingle();
    return data?.result ?? null;
  } catch { return null; }
}
async function cachePut(db, key, task, result) {
  if (!db) return;
  try { await db.from("ai_cache").upsert({ key, task, result }); } catch { /* ignore */ }
}

// ── Request body ────────────────────────────────────────────────

// Prompt caching: a breakpoint on a long system prompt, and one on the last
// message of a multi-turn conversation or a long single message (filing
// passages), so the repeated prefix is read from the cache on the next call.
export function buildBody(taskName, model, { system, messages, maxTokens, format }) {
  const t = TASKS[taskName];
  const body = { model, max_tokens: Math.min(maxTokens || t.maxTokens, t.maxTokens), messages: messages.map((m) => ({ ...m })) };
  if (system) body.system = system.length >= CACHE_MIN_CHARS ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : system;
  const last = body.messages[body.messages.length - 1];
  const longContext = body.messages.length > 2 || (typeof last?.content === "string" && last.content.length >= CACHE_MIN_CHARS * 2);
  if (longContext && typeof last.content === "string") last.content = [{ type: "text", text: last.content, cache_control: { type: "ephemeral" } }];
  const output = {};
  if (format) output.format = { type: "json_schema", schema: format };
  if (t.effort) output.effort = t.effort;
  if (Object.keys(output).length) body.output_config = output;
  // Thinking off for short fixed-format answers: Haiku takes "disabled";
  // Sonnet 5.5 rejects that and uses "between_tools" instead.
  if (t.thinkingOff) body.thinking = model === modelFor("haiku") ? { type: "disabled" } : { type: "between_tools" };
  return body;
}

// ── The call ────────────────────────────────────────────────────

// One request with its cost reserved before and recorded after: { r, cost }.
async function meteredPost(db, t, taskName, body, flags, { post, timeoutMs }) {
  const own = await reserveSpend(db, t, taskName, body.model, body, flags);
  let r;
  try {
    r = await post(body, { timeoutMs });
  } catch (err) {
    await settleSpend(own, notBilled(err) ? 0 : own.usd, { ok: false, error: String(err?.apiMessage || err?.message || err).slice(0, 200) });
    throw err;
  }
  const cost = costOf(body.model, r.usage);
  await settleSpend(own, cost, {
    input_tokens: r.usage?.input_tokens || 0, output_tokens: r.usage?.output_tokens || 0,
    cache_read: r.usage?.cache_read_input_tokens || 0, cache_write: r.usage?.cache_creation_input_tokens || 0,
    ok: r.stopReason !== "refusal",
  });
  return { r, cost };
}

// For scripts that must name the model and body themselves (the health
// check, model tests): the same ledger, monthly cap and daily ceiling as
// aiCall, without tasks, saved answers or retries. Returns the full reply.
export async function aiDirect(name, body, { timeoutMs = 120000, post = postToClaudeFull, db = admin() } = {}) {
  if (!PRICES[body.model]) throw new Error(`No price for model "${body.model}" in lib/ai/config.js, so its cost can't be counted`);
  return (await meteredPost(db, { feature: name, essential: true }, name, body, {}, { post, timeoutMs })).r;
}

// Returns { text, model, usage, cost, escalated, cached, calls }.
// `validate(text)` → true when the answer passes our checks (escalating tasks).
// `cache` → true to reuse an earlier answer to exactly the same input.
// `savedOnly` → true to use that earlier answer or throw AIUnavailable: no new call.
export async function aiCall(taskName, { system, messages, maxTokens, format, validate, cache = false, owner = null, savedOnly = false, timeoutMs = 120000, post = postToClaudeFull, db = admin() } = {}) {
  const t = TASKS[taskName];
  if (!t) throw new Error(`Unknown AI task "${taskName}"`);
  // A saved answer costs nothing, so it's used whatever has been spent.
  const key = cache ? cacheKey(taskName, { system, messages, format, maxTokens }, owner) : null;
  if (key) {
    const hit = await cacheGet(db, key);
    if (hit != null) {
      await logCall(db, { feature: featureOf(t), task: taskName, model: "cache", cached: true });
      return { text: hit, model: "cache", usage: {}, cost: 0, escalated: false, cached: true, calls: [] };
    }
  }

  if (savedOnly) throw new AIUnavailable("no saved answer");
  if (await aiUnavailable({ db })) throw new AIUnavailable(state.reason);
  const tiers = t.escalate ? [t.tier, ESCALATE_TO] : [t.tier];
  const calls = [];
  let last = null;
  for (let i = 0; i < tiers.length; i++) {
    const model = modelFor(tiers[i]);
    const escalated = i > 0;
    const body = buildBody(taskName, model, { system, messages, maxTokens, format });
    let r;
    let cost;
    try {
      ({ r, cost } = await meteredPost(db, t, taskName, body, { escalated, escalatable: !!t.escalate && !escalated }, { post, timeoutMs }));
    } catch (err) {
      if (isSpendingLimitError(err)) {
        await setUnavailable(db, err.apiMessage || err.message);
        throw new AIUnavailable(err.apiMessage || err.message);
      }
      throw err;
    }
    await clearUnavailable(db);
    calls.push({ model, usage: r.usage, cost, escalated });
    last = { ...r, cost, escalated };
    const passes = r.stopReason !== "refusal" && (!validate || safeValidate(validate, r.text));
    if (passes) {
      if (key) await cachePut(db, key, taskName, r.text);
      return { text: r.text, model, usage: r.usage, cost: calls.reduce((a, c) => a + c.cost, 0), escalated, cached: false, calls };
    }
  }
  // Every tier's answer failed the checks: return the last one; the caller's
  // own checks decide what to do with it (usually a fallback).
  return { text: last?.text || "", model: last?.model, usage: last?.usage || {}, cost: calls.reduce((a, c) => a + c.cost, 0), escalated: calls.length > 1, cached: false, calls, failedChecks: true };
}

function safeValidate(fn, text) {
  try { return !!fn(text); } catch { return false; }
}

// The saved answer to exactly this input, or null. Never calls the API: used
// when a limit is reached.
export async function aiSaved(taskName, { system, messages, maxTokens, format, db = admin() } = {}) {
  return cacheGet(db, cacheKey(taskName, { system, messages, format, maxTokens }));
}

// Plain text reply (most chat and lesson calls).
export async function aiText(taskName, opts) {
  return (await aiCall(taskName, opts)).text;
}

// Gives back a daily message the user spent on a request the AI couldn't
// answer. Service role only (see the migration).
export async function refundMessage(userId, { db = admin() } = {}) {
  if (!db || !userId) return;
  try { await db.rpc("refund_ai_message", { p_user: userId }); } catch { /* ignore */ }
}

// For tests.
export function _resetAIState() {
  Object.assign(state, freshState());
  adminDb = undefined;
}
