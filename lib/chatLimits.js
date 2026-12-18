// Size limits for what the browser sends to /api/chat, so nobody can send a
// huge prompt. The newest message must fit; older history is trimmed to the
// most recent messages that fit (the conversation itself is saved in full).
export const MAX_MESSAGE_CHARS = 8000;   // one message typed by the user
export const MAX_HISTORY_MESSAGES = 30;  // messages sent to the model
export const MAX_HISTORY_CHARS = 60000;  // all of them together
export const MAX_BODY_BYTES = 1_000_000; // the whole request

// → { messages } or { error, status }.
export function sanitizeMessages(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "Something was wrong with that request. Please try again.", status: 400 };
  const clean = [];
  for (const m of raw) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) return { error: "Something was wrong with that request. Please try again.", status: 400 };
    if (typeof m.content !== "string" || !m.content.trim()) return { error: "Something was wrong with that request. Please try again.", status: 400 };
    clean.push({ role: m.role, content: m.content });
  }
  const last = clean[clean.length - 1];
  if (last.role !== "user") return { error: "Something was wrong with that request. Please try again.", status: 400 };
  if (last.content.length > MAX_MESSAGE_CHARS) {
    return { error: `That message is too long. Please keep it under ${MAX_MESSAGE_CHARS.toLocaleString("en-US")} characters.`, status: 413 };
  }
  // Newest first, until the count or size limit; each older message is cut
  // to the per-message size.
  const kept = [last];
  let size = last.content.length;
  for (let i = clean.length - 2; i >= 0 && kept.length < MAX_HISTORY_MESSAGES; i--) {
    const content = clean[i].content.slice(0, MAX_MESSAGE_CHARS);
    if (size + content.length > MAX_HISTORY_CHARS) break;
    size += content.length;
    kept.unshift({ role: clean[i].role, content });
  }
  // The model expects the conversation to start with the user.
  while (kept.length > 1 && kept[0].role !== "user") kept.shift();
  return { messages: kept };
}
