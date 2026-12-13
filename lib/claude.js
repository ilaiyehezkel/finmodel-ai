// Server-side transport for the Messages API (fetch). Don't call this
// directly from features: use lib/ai (aiCall), which picks the model, caps
// output, caches, logs cost and handles spending limits.

import { PRICES } from "./ai/config.js";

// Dollar cost of one reply's usage. Cache writes cost 1.25× input; cache
// reads cost the model's cache-read price (0.1× input when not given).
export function costOf(model, usage, prices = PRICES) {
  const p = prices[model];
  if (!p) return 0;
  const [pin, pout, pread = pin * 0.1] = p;
  const input = ((usage?.input_tokens || 0) + (usage?.cache_creation_input_tokens || 0) * 1.25) * pin + (usage?.cache_read_input_tokens || 0) * pread;
  return (input + (usage?.output_tokens || 0) * pout) / 1e6;
}

// Thrown for a non-2xx reply: status, Anthropic's error type and message
// (never the request or any key).
export class ClaudeApiError extends Error {
  constructor(status, type, apiMessage) {
    super(`Claude API request failed (${status}${type ? `, ${type}` : ""})`);
    this.name = "ClaudeApiError";
    this.status = status;
    this.type = type || null;
    this.apiMessage = apiMessage ? String(apiMessage).slice(0, 300) : null;
  }
}

// Sends one Messages API request and returns the full reply:
// { text, usage, model, stopReason, warnings }. `betas` become the
// anthropic-beta header; `timeoutMs` aborts a request that takes too long.
export async function postToClaudeFull(body, { betas = [], timeoutMs = 0, apiKey = process.env.ANTHROPIC_API_KEY } = {}) {
  const headers = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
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
    const err = await response.json().catch(() => ({}));
    throw new ClaudeApiError(response.status, err?.error?.type, err?.error?.message);
  }

  const data = await response.json();
  return {
    text: data.content?.find((block) => block.type === "text")?.text || "",
    usage: data.usage || {},
    model: data.model || body.model,
    stopReason: data.stop_reason || null,
    // Deprecation notices, when Anthropic sends them.
    warnings: [response.headers.get("anthropic-deprecation"), response.headers.get("warning")].filter(Boolean),
  };
}
