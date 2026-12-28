import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deletePersonalRows, EMAIL_TABLES } from "./accountData.js";
import { cacheKey } from "./ai/index.js";

const ID = "11111111-2222-3333-4444-555555555555";
const fake = (fail) => {
  const done = [];
  return { done, from: (t) => ({ delete: () => ({
    eq: async (k, v) => { done.push([t, k, v]); return { error: t === fail ? new Error("down") : null }; },
    like: async (k, v) => { done.push([t, k, v]); return { error: null }; },
  }) }) };
};

test("deleting an account removes the email signup, access list entries and saved AI answers", async () => {
  const db = fake();
  await deletePersonalRows(db, { id: ID, email: " Test@Example.com" });
  assert.deepEqual(db.done, [...EMAIL_TABLES.map((t) => [t, "email", "test@example.com"]), ["ai_cache", "key", `%:u:${ID}:%`]]);
  await assert.rejects(deletePersonalRows(fake("valuation_allowlist"), { id: ID, email: "a@example.com" }));
  await assert.rejects(deletePersonalRows(fake(), { id: "%", email: "a@example.com" }), /No signed-in user/);
  await assert.rejects(deletePersonalRows(null, { id: ID }));
  // No email: nothing is matched by an empty address.
  const none = fake(); await deletePersonalRows(none, { id: ID }); assert.equal(none.done.length, 1);
});

test("saved answers from the chat carry the account's ID and fit the key column", () => {
  const key = cacheKey("engine-interpret", { a: 1 }, ID);
  assert.ok(key.includes(`:u:${ID}:`) && key.length <= 100, key);
  assert.notEqual(key, cacheKey("engine-interpret", { a: 1 }, ID.replace("1", "9")), "never shared between accounts");
  assert.doesNotMatch(cacheKey("moat-filter", { a: 1 }), /:u:/);
  const chat = readFileSync(new URL("../app/api/chat/route.js", import.meta.url), "utf8");
  assert.equal((chat.match(/cache: true/g) || []).length, (chat.match(/cache: true,\s*owner,/g) || []).length, "every saved chat answer has its owner");
});
