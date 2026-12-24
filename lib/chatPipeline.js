import { assessSafety, CRISIS_RESPONSE } from "./safety.js";

// The order every chat message goes through:
//   1. Full safety check. The keyword check always runs; the AI screen
//      (Claude Haiku) also runs while the user is under the daily screen cap.
//      On a concern, reply with care and stop: no engine runs, and it
//      doesn't count against the daily message limit.
//   2. Daily usage limit.
//   3. Route to an engine (DCF, LBO, unit economics, cap table, or general).
//
// Dependencies are injected so tests can prove engines never run for
// concerning messages.
//   2b. (before 2) `gate()`: when AI is unavailable (spending or credit
//       limit) the reply is a friendly message and no daily message is used.
//       If `saved()` has the answer to exactly this request, that is used.
//   If the AI becomes unavailable mid-request, `refund()` gives the message back.
export async function runChatPipeline(messages, { classify, consumeSafetyScreen, consumeUsage, generate, saved = async () => null, gate = async () => null, refund = async () => {} }) {
  const safety = await assessSafety(messages, classify, consumeSafetyScreen);
  if (safety.concern) {
    return { status: "crisis", result: { reply: CRISIS_RESPONSE }, safety, usage: null };
  }

  const blocked = await gate().catch(() => null);
  if (blocked) {
    const result = await saved(messages).catch(() => null);
    if (result) return { status: "ok", result, safety, usage: null };
    return { status: "ai_unavailable", message: blocked.message, safety, usage: null };
  }

  let usage;
  try {
    usage = await consumeUsage();
  } catch {
    return { status: "usage_error", safety, usage: null };
  }
  if (!usage.allowed) return { status: "limit", safety, usage };

  try {
    return { status: "ok", result: await generate(messages), safety, usage };
  } catch (err) {
    if (err?.code === "ai_unavailable" || err?.code === "ai_paused") {
      await refund().catch(() => {});
      return { status: "ai_unavailable", message: err.message, safety, usage: null };
    }
    return { status: "generate_error", safety, usage };
  }
}
