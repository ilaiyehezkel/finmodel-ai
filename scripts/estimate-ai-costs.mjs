// Before/after estimate of what common AI work costs, for the AI cost
// changes (lib/ai). No model is asked anything: prompt sizes come from
// Anthropic's free token-counting endpoint (or characters ÷ 4 without a
// key), output sizes from typical replies, and the promise tracker's from
// measured META runs. Escalation rates are assumptions until the admin
// status page has real ones.
//
//   node --env-file=.env.local scripts/estimate-ai-costs.mjs

import { readFileSync } from "node:fs";
import { MODELS, TASKS } from "../lib/ai/config.js";
import { costOf } from "../lib/claude.js";
import { SAFETY_CLASSIFIER_PROMPT, buildClassifierInput } from "../lib/safety.js";
import { AI_LESSON_PROMPT, explainStepPrompt, mistakePrompt } from "../lib/lessonAI.js";
import { FILTER_SYSTEM, EXTRACT_SYSTEM, MATCH_SYSTEM, EXPLAIN_SYSTEM } from "../lib/valuation/promises.js";
import { PROPOSAL_KINDS } from "../lib/valuation/assumptions.js";

// Before: every main call used Claude Sonnet 4.6 ($3 / $15 per million
// tokens) with no prompt caching; the safety screen and passage filter
// already used Haiku.
const OLD_MAIN = "claude-sonnet-4-6";
const PRICES = { [OLD_MAIN]: [3, 15], [MODELS.haiku]: [0.1, 0.5, 0.01], [MODELS.sonnet]: [2, 10, 0.1] };
const usd = (model, u) => costOf(model, u, PRICES);

// Assumed share of Haiku answers that fail our checks and go to Sonnet.
const ESCALATION = { "engine-extract": 0.1, assumptions: 0.3, "promise-extract": 0.3, "promise-match": 0.3 };

const route = readFileSync(new URL("../app/api/chat/route.js", import.meta.url), "utf8");
const promptFrom = (name) => {
  const m = route.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`));
  if (!m) throw new Error(`${name} not found`);
  return m[1];
};
const BUILD_PROMPT = promptFrom("SYSTEM_PROMPT");
const DCF_PROMPT = promptFrom("DCF_ASSUMPTIONS_PROMPT");
const DCF_INTERP = promptFrom("INTERP_SYSTEM_PROMPT");

// Realistic filler: lesson steps and filing excerpts are finance prose.
const PROSE = "Free cash flow is the cash a business generates after paying for its operations and investments. In this step we project revenue for each of the next five years, apply the operating margin, subtract taxes, add back depreciation and subtract capital spending and the change in working capital. Each year's free cash flow is then discounted at the weighted average cost of capital, so cash that arrives later is worth less today. ";
const prose = (chars) => PROSE.repeat(Math.ceil(chars / PROSE.length)).slice(0, chars);

const counted = new Map();
async function tokens(model, system, text) {
  const key = `${model}|${system.length}|${text.length}|${system.slice(0, 40)}`;
  if (counted.has(key)) return counted.get(key);
  let n = Math.ceil((system.length + text.length) / 4);
  let s = Math.ceil(system.length / 4);
  if (process.env.ANTHROPIC_API_KEY) {
    const count = async (body) => {
      const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
        method: "POST",
        headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model, ...body }),
      });
      if (!res.ok) return null;
      return (await res.json()).input_tokens;
    };
    const sysPart = system ? { system } : {};
    const all = await count({ ...sysPart, messages: [{ role: "user", content: text || "." }] });
    const sys = system ? await count({ system, messages: [{ role: "user", content: "." }] }) : 0;
    if (all && (sys || !system)) { n = all; s = sys || 0; }
  }
  const out = { total: n, system: s };
  counted.set(key, out);
  return out;
}

// One call's cost. `cached`: the system prompt (and `prefix` extra tokens of
// conversation) are read from the cache, as on every call after the first
// within five minutes; the first call writes them instead.
async function call(model, system, text, output, { cached = false, writes = false, prefix = 0 } = {}) {
  const t = await tokens(model, system, text);
  const cacheable = t.system + prefix >= 512 ? t.system + prefix : 0;
  const u = { input_tokens: t.total - (cached || writes ? cacheable : 0), output_tokens: output };
  if (cached) u.cache_read_input_tokens = cacheable;
  if (writes) u.cache_creation_input_tokens = cacheable;
  return usd(model, u);
}
const escalating = async (task, system, text, output, opts) => {
  const h = await call(MODELS.haiku, system, text, output, opts);
  const s = await call(MODELS.sonnet, system, text, output, opts);
  return h + ESCALATION[task] * s;
};

const rows = [];
const add = (name, before, after, note) => rows.push({ name, before, after, note });

// 1. A typical DCF in Build mode: safety screen, assumption extraction, interpretation.
{
  const msg = "Build a DCF for a software company with $500M revenue growing 15% a year, 25% EBITDA margins, capex 5% of revenue, 10% WACC and 3% terminal growth. 100M shares, $200M net debt.";
  const screen = buildClassifierInput([{ role: "user", content: msg }]);
  const summary = JSON.stringify({ enterpriseValue: 1.23e9, equityValue: 1.03e9, impliedSharePrice: 10.3, year5: { revenue: 1.0e9, ebitda: 2.5e8, fcf: 1.4e8 }, terminalShare: 0.71 }, null, 2);
  const safety = await call(MODELS.haiku, SAFETY_CLASSIFIER_PROMPT, screen, 2);
  const safetyCached = await call(MODELS.haiku, SAFETY_CLASSIFIER_PROMPT, screen, 2, { cached: true });
  const before = safety + await call(OLD_MAIN, DCF_PROMPT, msg, 260) + await call(OLD_MAIN, DCF_INTERP, summary, 160);
  const after = safetyCached + await escalating("engine-extract", DCF_PROMPT, msg, 260, { cached: true }) + await call(MODELS.sonnet, DCF_INTERP, summary, 160, { cached: true });
  add("DCF in Build mode", before, after, `extraction on Haiku (${ESCALATION["engine-extract"] * 100}% retried on Sonnet), interpretation on Sonnet 5.5, prompts cached`);
}

// 2. A full Learn lesson written by the AI: the first step, 5 more steps,
// a summary, one "Explain that differently" and one typed question. History
// grows each turn (up to 16 messages).
{
  let before = 0;
  let after = 0;
  let history = "";
  const step = prose(2200); // a lesson step is about 450–550 tokens
  // Everything before the newest step was sent last turn: read from the cache.
  const earlier = async (h) => (h ? (await tokens(MODELS.sonnet, "", h)).total : 0);
  let previous = "";
  for (let i = 0; i < 7; i++) {
    const text = `${history}\nNext step, please.`;
    before += await call(OLD_MAIN, AI_LESSON_PROMPT, text, 550);
    after += await call(MODELS.sonnet, AI_LESSON_PROMPT, text, 550, i ? { cached: true, prefix: await earlier(previous) } : { writes: true });
    previous = history;
    history += step;
  }
  const ask = `${history}\nWhy is the discount rate so high?`;
  before += await call(OLD_MAIN, explainStepPrompt(), step, 400) + await call(OLD_MAIN, AI_LESSON_PROMPT, ask, 400);
  after += await call(MODELS.sonnet, explainStepPrompt(), step, 400) + await call(MODELS.sonnet, AI_LESSON_PROMPT, ask, 400, { cached: true, prefix: await earlier(previous) });
  // A wrong practice answer's gentle feedback: Sonnet 4.6 before, Haiku now.
  before += await call(OLD_MAIN, mistakePrompt(), "Question: …\nCorrect calculation: …\nMy answer: 42", 200);
  after += await call(MODELS.haiku, mistakePrompt(), "Question: …\nCorrect calculation: …\nMy answer: 42", 200);
  add("Full Learn lesson (AI-written, 7 steps)", before, after, "Sonnet 5.5 with the conversation cached between steps; mistake feedback on Haiku");
}

// 3. An assumptions proposal (DCF kind): context plus filing excerpts.
{
  const k = PROPOSAL_KINDS.dcf;
  const system = `${k.system}\n`;
  const text = prose(14000); // company figures and filing/news excerpts, about 3,000 tokens
  const before = await call(OLD_MAIN, system, text, 550);
  const after = await escalating("assumptions", system, text, 550, { cached: true });
  add("Assumptions proposal", before, after, `Haiku first (${ESCALATION.assumptions * 100}% retried on Sonnet); asking again for the same company and data is free (cached)`);
}

// 4. Promise tracker for META, from measured runs: a fresh run (40 filings,
// nothing cached): filter 17 calls 75,162 in / 2,494 out; extract 9 calls
// 35,201 in / 14,455 out; match 4 calls 41,466 in / 3,168 out; explain
// 1 call 3,864 in / 175 out.
{
  const steps = {
    filter: { calls: 17, input: 75162, output: 2494, system: FILTER_SYSTEM },
    extract: { calls: 9, input: 35201, output: 14455, system: EXTRACT_SYSTEM },
    match: { calls: 4, input: 41466, output: 3168, system: MATCH_SYSTEM },
    explain: { calls: 1, input: 3864, output: 175, system: EXPLAIN_SYSTEM },
  };
  const sysTokens = async (s) => (await tokens(MODELS.sonnet, s, "")).system;
  let before = 0;
  let after = 0;
  for (const [name, s] of Object.entries(steps)) {
    const oldModel = name === "filter" ? MODELS.haiku : MODELS.sonnet;
    before += usd(oldModel, { input_tokens: s.input, output_tokens: s.output });
    // After: system prompt read from the cache on all but the first ~6
    // calls (they run 6 at a time, so the first batch all write).
    const sys = await sysTokens(s.system);
    const cachedCalls = Math.max(0, s.calls - 6);
    const writes = Math.min(s.calls, 6);
    const u = { input_tokens: s.input - sys * s.calls, cache_read_input_tokens: sys * cachedCalls, cache_creation_input_tokens: sys * writes, output_tokens: s.output };
    if (sys < 512) { u.input_tokens = s.input; u.cache_read_input_tokens = 0; u.cache_creation_input_tokens = 0; }
    const task = `promise-${name}`;
    if (TASKS[task].escalate) after += usd(MODELS.haiku, u) + ESCALATION[task] * usd(MODELS.sonnet, u);
    else after += usd(MODELS[TASKS[task].tier], u);
  }
  add("Promise tracker run for META (fresh)", before, after, `extraction and matching on Haiku (${ESCALATION["promise-extract"] * 100}% retried on Sonnet), system prompts cached; a rerun after a new filing pays only for that filing, and unchanged matches come from the cache`);
}

const money = (x) => `$${x.toFixed(4)}`;
console.log("Estimated cost per task (US dollars):\n");
console.log(`${"Task".padEnd(42)}${"Before".padStart(10)}${"After".padStart(10)}${"Saved".padStart(8)}`);
for (const r of rows) console.log(`${r.name.padEnd(42)}${money(r.before).padStart(10)}${money(r.after).padStart(10)}${`${Math.round((1 - r.after / r.before) * 100)}%`.padStart(8)}`);
console.log("");
for (const r of rows) console.log(`• ${r.name}: ${r.note}.`);
console.log(`\nToken counts: ${process.env.ANTHROPIC_API_KEY ? "Anthropic's token-counting endpoint (free)" : "characters ÷ 4 (no API key)"}. Before = Sonnet 4.6 for main calls, no caching.`);
