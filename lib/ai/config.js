// Every AI model name, task, output limit and the daily budget, in one place.
// Nothing else in the app names a model: every call goes through lib/ai
// (aiCall), which picks the model from the task's tier below.
//
// Opus is not used. To use it, add it to MODELS and PRICES yourself and give
// a task tier: "opus".

export const MODELS = {
  haiku: "claude-haiku-5-5",   // classification, filtering, short answers
  sonnet: "claude-sonnet-5-5", // models, extraction, matching, proposals
};

// US dollars per million tokens: [input, output, cache read]. Cache writes
// (5-minute) cost 1.25× input (see costOf in lib/claude.js).
export const PRICES = {
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-sonnet-5-5": [2, 10, 0.1],
};

// Daily AI spend budget for the whole app (UTC day). At 80% an alert issue
// is opened on GitHub; at 100% non-essential features pause until midnight
// UTC (the safety check, modeling chat and Learn mode keep working).
export const DAILY_BUDGET_USD = 10;
export const BUDGET_ALERT_SHARE = 0.8;

// Hard ceiling for the whole app (UTC day): at this spend EVERY AI call stops
// before it's made, including the safety screen, modeling chat and Learn
// mode, until midnight UTC. Users see "AI features are temporarily
// unavailable" (no daily message used) and a GitHub issue is opened. The
// keyword safety check doesn't use AI and keeps running.
export const HARD_CEILING_USD = 30;

// Monthly cap for the whole app (UTC calendar month), background work
// included: at this spend no new AI call is made until the 1st. The owner
// changes it on /admin/status (public.ai_settings); this is the figure used
// until a cap is saved there. The daily limits above still apply: whichever
// is reached first stops the call.
export const MONTHLY_CAP_DEFAULT_USD = 50;
export const MONTHLY_CAP_MAX_USD = 1000; // the highest the page and the database accept

// Tasks. tier: which model. maxTokens: the most a reply may write.
// escalate: try Haiku first and retry once on Sonnet when the answer fails
// our checks. essential: keeps running when the daily budget is used up.
// thinkingOff: short, fixed-format answers that don't need thinking.
// feature: how spend is grouped on the admin status page.
export const TASKS = {
  // Haiku
  "safety": { tier: "haiku", maxTokens: 10, essential: true, thinkingOff: true, feature: "safety" },
  "promise-filter": { tier: "haiku", maxTokens: 2000, thinkingOff: true, feature: "promise-tracker" },
  "promise-proxy": { tier: "haiku", maxTokens: 4000, thinkingOff: true, feature: "promise-tracker" },
  "moat-filter": { tier: "haiku", maxTokens: 1500, thinkingOff: true, feature: "moat" },
  "moat-verify": { tier: "haiku", maxTokens: 1500, thinkingOff: true, feature: "moat" },
  "chat-simple": { tier: "haiku", maxTokens: 700, essential: true, feature: "build-chat" },
  "learn-short": { tier: "haiku", maxTokens: 450, essential: true, feature: "learn" },
  // Sonnet
  "build-model": { tier: "sonnet", maxTokens: 2500, essential: true, feature: "build-chat" },
  "engine-interpret": { tier: "sonnet", maxTokens: 400, essential: true, feature: "build-chat" },
  "model-question": { tier: "sonnet", maxTokens: 500, essential: true, feature: "learn" },
  "learn-lesson": { tier: "sonnet", maxTokens: 700, essential: true, feature: "learn" },
  "learn-explain": { tier: "sonnet", maxTokens: 500, essential: true, feature: "learn" },
  "promise-explain": { tier: "sonnet", maxTokens: 3000, effort: "medium", feature: "promise-tracker" },
  "moat-extract": { tier: "sonnet", maxTokens: 10000, effort: "low", feature: "moat" },
  "moat-summary": { tier: "sonnet", maxTokens: 4500, effort: "low", feature: "moat" },
  // Haiku first, Sonnet when the answer fails our checks
  "engine-extract": { tier: "haiku", escalate: true, maxTokens: 900, essential: true, feature: "build-chat" },
  "assumptions": { tier: "haiku", escalate: true, maxTokens: 900, feature: "assumptions" },
  "promise-extract": { tier: "haiku", escalate: true, maxTokens: 12000, effort: "medium", feature: "promise-tracker" },
  "promise-match": { tier: "haiku", escalate: true, maxTokens: 8000, effort: "medium", feature: "promise-tracker" },
};

// Where escalation goes.
export const ESCALATE_TO = "sonnet";

// A system prompt this long (characters) or longer gets a prompt-cache
// breakpoint. Shorter prompts are below the model's cache minimum anyway.
export const CACHE_MIN_CHARS = 2000;

// After a spending limit or credit error, AI features show "temporarily
// unavailable" and calls aren't attempted for this long, then one is tried again.
export const UNAVAILABLE_RECHECK_MS = 30 * 60 * 1000;

// Short display name for a model id ("Sonnet 5.5"), for the admin page.
export const modelLabel = (id) => {
  const m = String(id || "").match(/^[a-z]+-([a-z]+)-(\d+)(?:-(\d+))?$/);
  if (!m) return String(id || "");
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
};

export const modelFor = (tier) => {
  const m = MODELS[tier];
  if (!m) throw new Error(`No model configured for tier "${tier}"`);
  return m;
};
