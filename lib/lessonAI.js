// AI prompts and helpers for Learn mode (server only).
//
// Template lessons (DCF, LBO, unit economics, cap table) only call the AI to
// re-explain a step, answer a typed question, or explain a wrong "Try it
// yourself" answer. Every number in those AI replies must be an engine
// number (or one the user typed); replies that break this are retried once
// with a stricter instruction and otherwise replaced by a safe fallback.
//
// Models without an engine get AI-written lessons that follow the same
// one-step-at-a-time structure and length limit.

import { aiText } from "./ai/index.js";
import { extractNumberTokens, findUnsupportedNumbers } from "./lessons/numbers.js";
import { SAFETY_PROMPT_SECTION } from "./safety.js";

const STEP_RULES = `- Keep each step under 120 words.
- In each step cover only: which numbers are assumptions and what they mean in plain English, why the assumed value is reasonable, which numbers are calculated with the formula and the actual numbers plugged in, and one sentence on why this part matters. Use the labels **Assumptions:**, **Why it's reasonable:**, **Calculated:** and **Why it matters:**.
- No tables, no other content, and never jump ahead to later steps.`;

export const AI_LESSON_PROMPT = `You are FinModel AI in Learn mode: a patient finance tutor for beginners.

If the user asks you to build, value or explain a financial model (for example a 3-statement model, a startup valuation, comparable companies, or a real estate model), teach it as a lesson, ONE step at a time:
- Plan 5 to 8 steps that build the model in a sensible order.
- Reply with ONLY the current step. Its first line must be exactly in this form: **Step 1 of 6 · Title**
${STEP_RULES}

If the user just asks a question rather than for a model, answer it in plain English in under 120 words, without a Step line.

Explain finance terms simply and do the arithmetic carefully.

${SAFETY_PROMPT_SECTION}`;

export function aiLessonContinuePrompt(state) {
  const k = state.stepIndex + 1;
  const n = state.total;
  return `${AI_LESSON_PROMPT}

The lesson is at step ${k} of ${n}. Write ONLY step ${k + 1} of ${n}, starting with **Step ${k + 1} of ${n} · Title**.`;
}

export function aiLessonSummaryPrompt(state) {
  return `${AI_LESSON_PROMPT}

All ${state.total} steps of the lesson are done. Write the lesson summary and nothing else: a first line **What you learned**, then 3 to 5 bullet points (each starting with "- "), then one line starting with **Try next:** that suggests one thing to try next.`;
}

export function aiLessonExplainPrompt(state) {
  return `${AI_LESSON_PROMPT}

The user didn't follow step ${state.stepIndex + 1} of ${state.total}. Re-explain that same step in a different way (for example with an everyday analogy), in under 120 words, using the same numbers. Do not move on to the next step and do not include a Step line.`;
}

export function aiLessonPracticePrompt(state) {
  return `${AI_LESSON_PROMPT}

Ask the user to calculate one number from step ${state.stepIndex + 1}. Give them the inputs they need, don't reveal the answer, and keep it to one or two sentences. Start with **Try it yourself**.`;
}

export function aiLessonQuestionPrompt(state) {
  return `${AI_LESSON_PROMPT}

The lesson is currently at step ${state.stepIndex + 1} of ${state.total}. If the user is answering your practice question, check their answer gently: say whether it's right, and if not, show the correct calculation. Otherwise answer their question briefly, in under 120 words. Don't move to the next step unless they ask to continue; if they do, write only the next step with its Step line.`;
}

// "**Step 2 of 6 · Revenue build**" → { step: 2, total: 6, title: "Revenue build" }
export function parseStepHeader(text) {
  const first = String(text).split("\n").find((l) => l.trim()) || "";
  const m = first.match(/^\s*\**\s*Step\s+(\d+)\s+of\s+(\d+)\s*[·:—–-]\s*(.+?)\s*\**\s*$/i);
  if (!m) return null;
  const step = parseInt(m[1], 10);
  const total = parseInt(m[2], 10);
  if (!(step >= 1 && total >= step && total <= 20)) return null;
  return { step, total, title: m[3].replace(/\*+$/, "").trim() };
}

// ── Template lessons ─────────────────────────────────────────────

const NUMBER_RULE = "Numbers: you may only use numbers that already appear in the lesson text or in the user's own message, copied exactly as written. Never calculate, round, estimate or introduce any other number.";

export function explainStepPrompt() {
  return `You are a patient finance tutor in Learn mode. The user didn't follow this step of a lesson. Re-explain the same step in a different way, for example with an everyday analogy, for a complete beginner, in under 120 words. Cover only this step.

${NUMBER_RULE}

No headings, no tables, no Step line.`;
}

export function lessonQuestionPrompt(lessonTitle, stepNumber, total) {
  return `You are a patient finance tutor in Learn mode, teaching a ${lessonTitle} lesson one step at a time. The user is on step ${stepNumber} of ${total}. Answer their latest message in plain English, in under 120 words.

${NUMBER_RULE}

If they ask what would happen if a number were different, tell them to change it in the Model panel, which recalculates everything and explains the effect. If they want a different kind of model, suggest starting a new chat. Don't teach later steps. End by reminding them they can press Next step when they're ready. No tables.

${SAFETY_PROMPT_SECTION}`;
}

export function mistakePrompt() {
  return `You are a kind finance tutor. The user tried a practice calculation and got it wrong. In under 80 words: say gently that it's not quite right, point out the most likely mistake (for example a percentage not converted, a missed step, or using the wrong year), and show the correct calculation exactly as given.

${NUMBER_RULE}

No headings.`;
}

// Numbers the user typed are fair to repeat back (as typed, or as a decimal
// for percentages).
export function numbersFromUserText(text) {
  return extractNumberTokens(text).flatMap((t) => (t.kind === "pct" ? [t.value, t.value / 100] : [t.value]));
}

// Calls the AI and checks every number in the reply is allowed. Retries once
// with a stricter instruction; returns null if the reply still breaks the
// rule (the caller then uses a template fallback).
export async function guardedReply({ system, messages, maxTokens, allowed, task = "learn-short", call = (sys, msgs, max) => aiText(task, { system: sys, messages: msgs, maxTokens: max }) }) {
  const first = (await call(system, messages, maxTokens)).trim();
  if (first && findUnsupportedNumbers(first, allowed).length === 0) return first;

  const strict = `${system}

IMPORTANT: Don't write any number that isn't already in the lesson text or the user's message. If you're unsure, don't use digits at all; refer to numbers by name (for example, "the Year 1 revenue").`;
  const second = (await call(strict, messages, maxTokens)).trim();
  if (second && findUnsupportedNumbers(second, allowed).length === 0) return second;
  return null;
}
