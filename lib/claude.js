// Server-side Claude helpers (Messages API over fetch).

export const MAIN_MODEL = "claude-sonnet-4-6";

// Price per million tokens (input, output) in US dollars, for the cost
// printed by the management promise tracker. Anthropic list prices.
export const MODEL_PRICES = {
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-sonnet-4-6": [3, 15],
  "claude-opus-5-5": [4, 20],
  "claude-opus-4-8": [5, 25],
};

// Dollar cost of one reply's usage.
export function costOf(model, usage) {
  const [pin, pout] = MODEL_PRICES[model] || MODEL_PRICES["claude-sonnet-4-6"];
  const input = (usage?.input_tokens || 0) + (usage?.cache_creation_input_tokens || 0) * 1.25 + (usage?.cache_read_input_tokens || 0) * 0.1;
  return (input * pin + (usage?.output_tokens || 0) * pout) / 1e6;
}

// Sends one Messages API request and returns the full reply:
// { text, usage, model, stopReason }. `betas` become the anthropic-beta header;
// `timeoutMs` aborts a request that takes too long.
export async function postToClaudeFull(body, { betas = [], timeoutMs = 0 } = {}) {
  const headers = {
    "Content-Type": "application/json",
    "x-api-key": process.env.ANTHROPIC_API_KEY,
    "anthropic-version": "2023-06-01",
  };
  if (betas.length) headers["anthropic-beta"] = betas.join(",");
  const ctrl = timeoutMs ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let response;
  try {
    response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`Claude API request failed (${response.status})`);
  }

  const data = await response.json();
  return {
    text: data.content?.find((block) => block.type === "text")?.text || "",
    usage: data.usage || {},
    model: data.model || body.model,
    stopReason: data.stop_reason || null,
  };
}

// Sends one Messages API request and returns the reply text.
export async function postToClaude(body) {
  return (await postToClaudeFull(body)).text;
}

// Main model, used by every engine and lesson.
export function callClaude(system, messages, maxTokens) {
  return postToClaude({ model: MAIN_MODEL, max_tokens: maxTokens, system, messages });
}
