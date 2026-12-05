// Daily AI message limit per account. Change this one number to adjust it.
export const DAILY_MESSAGE_LIMIT = 30;

// Daily cap on AI safety screens (Claude Haiku) per account. After this,
// only the keyword safety check runs, which has no limit.
export const SAFETY_SCREEN_DAILY_LIMIT = 200;

export const LIMIT_REACHED_MESSAGE =
  `You've used all ${DAILY_MESSAGE_LIMIT} of today's AI messages. ` +
  "Your conversations and models are all saved, and you can keep editing models in the panel. " +
  "Your allowance resets at midnight UTC.";

// Uses one message from the signed-in user's daily allowance, atomically,
// in Supabase. Returns { allowed, used, limit }.
export async function consumeDailyMessage(supabase, limit = DAILY_MESSAGE_LIMIT) {
  const { data, error } = await supabase.rpc("consume_ai_message", { p_limit: limit });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return { allowed: !!row?.allowed, used: row?.used ?? 0, limit };
}

// Uses one AI safety screen from the signed-in user's daily cap, atomically,
// in Supabase. Returns { allowed, used, limit }.
export async function consumeSafetyScreen(supabase, limit = SAFETY_SCREEN_DAILY_LIMIT) {
  const { data, error } = await supabase.rpc("consume_safety_screen", { p_limit: limit });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return { allowed: !!row?.allowed, used: row?.used ?? 0, limit };
}
