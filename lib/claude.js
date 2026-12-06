// Server-side Claude helpers (Messages API over fetch).

export const MAIN_MODEL = "claude-sonnet-4-6";

// Sends one Messages API request and returns the reply text.
export async function postToClaude(body) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`Claude API request failed (${response.status})`);
  }

  const data = await response.json();
  return data.content?.find((block) => block.type === "text")?.text || "";
}

// Main model, used by every engine and lesson.
export function callClaude(system, messages, maxTokens) {
  return postToClaude({ model: MAIN_MODEL, max_tokens: maxTokens, system, messages });
}
