import test from "node:test";
import assert from "node:assert/strict";
import { DAILY_MESSAGE_LIMIT, LIMIT_REACHED_MESSAGE, consumeDailyMessage } from "./usage.js";

// Mimics public.consume_ai_message: count only increases while under the limit.
function fakeSupabase() {
  let count = 0;
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (count < args.p_limit) {
        count += 1;
        return { data: [{ allowed: true, used: count }], error: null };
      }
      return { data: [{ allowed: false, used: count }], error: null };
    },
  };
}

test("daily limit is 30 and lives in one constant", () => {
  assert.equal(DAILY_MESSAGE_LIMIT, 30);
  assert.match(LIMIT_REACHED_MESSAGE, /30/);
});

test("allows exactly DAILY_MESSAGE_LIMIT messages, then refuses", async () => {
  const sb = fakeSupabase();
  for (let i = 1; i <= DAILY_MESSAGE_LIMIT; i++) {
    const r = await consumeDailyMessage(sb);
    assert.equal(r.allowed, true);
    assert.equal(r.used, i);
  }
  const over = await consumeDailyMessage(sb);
  assert.equal(over.allowed, false);
  assert.equal(over.used, DAILY_MESSAGE_LIMIT);
  assert.equal(sb.calls[0].name, "consume_ai_message");
  assert.deepEqual(sb.calls[0].args, { p_limit: DAILY_MESSAGE_LIMIT });
});

test("propagates database errors so the route fails closed", async () => {
  const sb = { rpc: async () => ({ data: null, error: new Error("db down") }) };
  await assert.rejects(() => consumeDailyMessage(sb), /db down/);
});

test("safety screen cap is 200 and separate from the message limit", async () => {
  const { SAFETY_SCREEN_DAILY_LIMIT, consumeSafetyScreen } = await import("./usage.js");
  assert.equal(SAFETY_SCREEN_DAILY_LIMIT, 200);
  const sb = fakeSupabase();
  for (let i = 1; i <= SAFETY_SCREEN_DAILY_LIMIT; i++) {
    assert.equal((await consumeSafetyScreen(sb)).allowed, true);
  }
  const over = await consumeSafetyScreen(sb);
  assert.equal(over.allowed, false);
  assert.equal(over.used, 200);
  assert.equal(sb.calls[0].name, "consume_safety_screen");
  assert.deepEqual(sb.calls[0].args, { p_limit: 200 });
});
