#!/usr/bin/env node
// Live check against your Supabase project (run AFTER applying the migrations):
//   • the user-files bucket is private
//   • users can only reach their own files
//   • deleting a conversation deletes its files (and only its files)
//   • conversations can't be deleted while their files still exist
//   • delete_my_account(): signed-out users can't run it, it only deletes the
//     caller, and it removes all their rows, files, and login
//   • the daily usage counters (messages and safety screens) can't be written directly
//
// It creates two throwaway email/password users (verify-a-…@example.com and
// verify-b-…@example.com) and ALWAYS removes them and everything they created
// at the end — including after a failed check, an unexpected error, or Ctrl-C.
// It also removes leftovers from earlier interrupted runs, and then confirms
// nothing is left.
// Requires the Email auth provider to be enabled (Authentication → Providers).
//
// Usage:
//   SUPABASE_SECRET_KEY=sb_secret_... node --env-file=.env.local scripts/verify-supabase.mjs
// (the secret key is only used by this script, never by the app)

import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import {
  USER_FILES_BUCKET, conversationFolder, listAllFiles,
  deleteConversationWithFiles, deleteAccountWithFiles,
} from "../lib/storage.js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !publishableKey || !secretKey) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, or SUPABASE_SECRET_KEY.");
  process.exit(2);
}

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, secretKey, opts); // bypasses RLS — used only to inspect results and clean up
const anon = createClient(url, publishableKey, opts);

// Only addresses this script creates. example.com can never be a real user.
const TEST_EMAIL = /^verify-[ab]-[0-9a-f]{8}@example\.com$/;
const USER_TABLES = [
  ["profiles", "id"], ["conversations", "user_id"], ["messages", "user_id"],
  ["saved_valuations", "user_id"], ["usage_daily", "user_id"],
];

// ── Reporting ───────────────────────────────────────────────────

let failures = 0;
const show = (v) => {
  if (v instanceof Error || (v && typeof v === "object" && "message" in v && "code" in v)) {
    return [v.code, v.message].filter(Boolean).join(": ");
  }
  return JSON.stringify(v);
};
// `evidence` is printed only on failure: the actual errors and values seen.
function check(name, ok, evidence = {}) {
  if (ok) {
    console.log(`PASS  ${name}`);
    return;
  }
  failures++;
  const parts = Object.entries(evidence).map(([k, v]) => `${k}=${show(v)}`);
  console.log(`FAIL  ${name}${parts.length ? `\n        ${parts.join("\n        ")}` : ""}`);
}
// Runs one group of checks. An unexpected error fails that group but the
// remaining groups still run, so one problem can't hide others.
async function section(title, fn) {
  console.log(`\n── ${title}`);
  try {
    await fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${title}: unexpected error\n        ${err?.stack || err}`);
  }
}

const file = (text) => new Blob([text], { type: "text/plain" });

// ── Helpers ─────────────────────────────────────────────────────

const createdIds = new Set();

async function makeUser(label) {
  const email = `verify-${label}-${randomUUID().slice(0, 8)}@example.com`;
  const password = randomUUID() + "Aa1!";
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`createUser failed: ${error.message}`);
  createdIds.add(data.user.id); // tracked BEFORE sign-in, so it's cleaned up even if sign-in fails
  const client = createClient(url, publishableKey, opts);
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) {
    throw new Error(`Sign-in failed (${signInErr.message}). Enable the Email provider temporarily to run this script.`);
  }
  return { id: data.user.id, client };
}

// Uses a GET (not HEAD) request: a HEAD response has no body, so a failure
// would arrive with an empty error message and hide the real cause.
async function adminCount(table, column, id) {
  const { count, error, status } = await admin
    .from(table)
    .select(column, { count: "exact" })
    .eq(column, id)
    .limit(1);
  if (error) {
    const detail = [error.code, error.message, error.hint].filter(Boolean).join(" | ");
    throw new Error(`count ${table} failed (HTTP ${status}): ${detail || "no error details returned"}`);
  }
  return count ?? 0;
}

async function userExists(id) {
  const { data, error } = await admin.auth.admin.getUserById(id);
  return !error && !!data?.user;
}

async function listTestUserIds() {
  const ids = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers failed: ${error.message}`);
    for (const u of data.users) if (TEST_EMAIL.test(u.email || "")) ids.push(u.id);
    if (data.users.length < 1000) break;
  }
  return ids;
}

// Removes a test user's files, then the user. Their rows in every table go
// with them (each user_id column is ON DELETE CASCADE). Returns problems found.
async function removeTestUser(id) {
  const problems = [];
  try {
    const files = await listAllFiles(admin.storage, id);
    for (let i = 0; i < files.length; i += 100) {
      const { error } = await admin.storage.from(USER_FILES_BUCKET).remove(files.slice(i, i + 100));
      if (error) problems.push(`remove files: ${error.message}`);
    }
  } catch (err) {
    problems.push(`list files: ${err.message}`);
  }
  if (await userExists(id)) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) problems.push(`delete user: ${error.message}`);
  }
  return problems;
}

// Removes every test user (this run's and any left by earlier runs), then
// confirms no user, row, or file is left behind.
let cleanedUp = false;
async function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  console.log("\n── Cleanup");
  let ids = [...createdIds];
  try {
    ids = [...new Set([...ids, ...(await listTestUserIds())])];
  } catch (err) {
    console.log(`WARN  couldn't list users to find leftovers: ${err.message}`);
  }

  const problems = [];
  for (const id of ids) {
    for (const p of await removeTestUser(id)) problems.push(`${id}: ${p}`);
  }

  // Confirm everything is gone.
  for (const id of ids) {
    if (await userExists(id)) problems.push(`${id}: user still exists`);
    for (const [table, col] of USER_TABLES) {
      try {
        const n = await adminCount(table, col, id);
        if (n !== 0) problems.push(`${id}: ${table} still has ${n} row(s)`);
      } catch (err) {
        // Couldn't check — say so, rather than implying rows remain.
        problems.push(`${id}: couldn't verify ${table} is empty: ${err.message}`);
      }
    }
    const files = await listAllFiles(admin.storage, id).catch((e) => [e.message]);
    if (files.length) problems.push(`${id}: ${files.length} file(s) left: ${files.join(", ")}`);
  }

  if (problems.length) {
    failures++;
    console.log(`FAIL  cleanup incomplete:\n        ${problems.join("\n        ")}`);
  } else {
    console.log(`PASS  removed ${ids.length} test user(s); no users, rows, or files left behind`);
  }
}

// Ctrl-C / kill: clean up before exiting.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    console.log(`\nReceived ${signal}, cleaning up…`);
    await cleanup().catch((err) => console.error("Cleanup error:", err));
    process.exit(130);
  });
}

// ── Checks ──────────────────────────────────────────────────────

try {
  const leftovers = await listTestUserIds().catch(() => []);
  if (leftovers.length) {
    console.log(`Removing ${leftovers.length} test user(s) left by an earlier run…`);
    for (const id of leftovers) createdIds.add(id);
    for (const id of leftovers) await removeTestUser(id);
  }

  await section("Bucket", async () => {
    const { data: bucket, error } = await admin.storage.getBucket(USER_FILES_BUCKET);
    check("user-files bucket exists", !error && !!bucket, { error });
    check("user-files bucket is NOT public", bucket?.public === false, { public: bucket?.public });
  });

  // Setup that every later section depends on. If it fails, stop (cleanup still runs).
  const A = await makeUser("a");
  const B = await makeUser("b");
  const ins1 = await A.client.from("conversations").insert({ title: "verify 1" }).select().single();
  const ins2 = await A.client.from("conversations").insert({ title: "verify 2" }).select().single();
  check("user A can create conversations", !!ins1.data && !!ins2.data, { error1: ins1.error, error2: ins2.error });
  if (!ins1.data || !ins2.data) throw new Error("Setup failed: couldn't create conversations");
  const conv1 = ins1.data;
  const conv2 = ins2.data;

  const convFile = `${conversationFolder(A.id, conv1.id)}/model.txt`;
  const conv2File = `${conversationFolder(A.id, conv2.id)}/other.txt`;
  const looseFile = `${A.id}/loose.txt`;
  for (const p of [convFile, conv2File, looseFile]) {
    const { error } = await A.client.storage.from(USER_FILES_BUCKET).upload(p, file("hello"));
    check(`user A can upload to own folder: ${p.replace(A.id, "<A>")}`, !error, { error });
  }

  await section("Nobody else can reach A's files", async () => {
    const { data: anonData, error: anonDl } = await anon.storage.from(USER_FILES_BUCKET).download(looseFile);
    check("signed-out visitor cannot download A's file", !!anonDl, { gotData: !!anonData });
    const publicUrl = anon.storage.from(USER_FILES_BUCKET).getPublicUrl(looseFile).data.publicUrl;
    const pub = await fetch(publicUrl);
    check("public URL does not serve the file", pub.status !== 200, { httpStatus: pub.status });
    const { data: anonUpData, error: anonUp } = await anon.storage.from(USER_FILES_BUCKET).upload(`${A.id}/anon.txt`, file("x"));
    check("signed-out visitor cannot upload", !!anonUp, { uploaded: anonUpData });

    const { data: bData, error: bDl } = await B.client.storage.from(USER_FILES_BUCKET).download(looseFile);
    check("user B cannot download A's file", !!bDl, { gotData: !!bData });
    const { data: bList, error: bListErr } = await B.client.storage.from(USER_FILES_BUCKET).list(A.id);
    check("user B cannot list A's folder", (bList ?? []).length === 0, { listed: bList, error: bListErr });
    const { data: bUpData, error: bUp } = await B.client.storage.from(USER_FILES_BUCKET).upload(`${A.id}/intruder.txt`, file("x"));
    check("user B cannot upload into A's folder", !!bUp, { uploaded: bUpData });
    const { data: bRmData, error: bRm } = await B.client.storage.from(USER_FILES_BUCKET).remove([looseFile]);
    const aFiles = await listAllFiles(admin.storage, A.id);
    check("user B cannot delete A's file", aFiles.includes(looseFile), { removeResult: bRmData, removeError: bRm, aFilesNow: aFiles });
  });

  await section("Conversation deletion", async () => {
    const direct = await A.client.from("conversations").delete().eq("id", conv2.id).select();
    const conv2Count = await adminCount("conversations", "id", conv2.id);
    check("conversation with files cannot be deleted directly (trigger)", !!direct.error,
      { error: direct.error, deletedRows: direct.data, conv2RowsNow: conv2Count });
    check("...and it is still there", conv2Count === 1, { conv2RowsNow: conv2Count });

    // B tries to delete A's conversation, both through the app's helper and
    // straight through the API.
    const bAttempt = await deleteConversationWithFiles(B.client, B.id, conv1.id);
    const bDirect = await B.client.from("conversations").delete().eq("id", conv1.id).select();
    const conv1Count = await adminCount("conversations", "id", conv1.id);
    const conv1Files = await listAllFiles(admin.storage, conversationFolder(A.id, conv1.id));
    check("user B cannot delete A's conversation", bAttempt.found === false && conv1Count === 1 && conv1Files.length === 1,
      { helperResult: bAttempt, directDeleteRows: bDirect.data, directDeleteError: bDirect.error, conv1RowsNow: conv1Count, conv1FilesNow: conv1Files });

    const res = await deleteConversationWithFiles(A.client, A.id, conv1.id);
    const afterConvDelete = await listAllFiles(admin.storage, A.id);
    check("deleting a conversation reports its file deleted", res.found && res.filesDeleted === 1, { result: res });
    check("conversation's file is gone from storage", !afterConvDelete.includes(convFile), { aFilesNow: afterConvDelete });
    check("A's other files are untouched", afterConvDelete.includes(looseFile) && afterConvDelete.includes(conv2File), { aFilesNow: afterConvDelete });
    const conv1After = await adminCount("conversations", "id", conv1.id);
    check("conversation row is gone", conv1After === 0, { conv1RowsNow: conv1After });
  });

  await section("Usage counters", async () => {
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await A.client.rpc("consume_ai_message", { p_limit: 2 }));
    check("usage: allows up to the limit, then refuses",
      r[0].data?.[0]?.allowed === true && r[1].data?.[0]?.allowed === true && r[2].data?.[0]?.allowed === false,
      { results: r.map((x) => x.data ?? x.error) });
    const { error: usageInsert } = await A.client.from("usage_daily").insert({ user_id: A.id, day: "2000-01-01" });
    const upd = await A.client.from("usage_daily").update({ ai_messages: 0 }).eq("user_id", A.id).select();
    check("usage: users cannot write their own counts", !!usageInsert && (upd.data ?? []).length === 0,
      { insertError: usageInsert, updatedRows: upd.data, updateError: upd.error });
    const s = [];
    for (let i = 0; i < 3; i++) s.push(await A.client.rpc("consume_safety_screen", { p_limit: 2 }));
    check("safety screen cap: allows up to the cap, then refuses",
      s[0].data?.[0]?.allowed === true && s[1].data?.[0]?.allowed === true && s[2].data?.[0]?.allowed === false,
      { results: s.map((x) => x.data ?? x.error) });
    const anonScreen = await anon.rpc("consume_safety_screen", { p_limit: 200 });
    check("safety screen cap: signed-out visitors cannot call consume_safety_screen", !!anonScreen.error, { data: anonScreen.data });
    const anonUsage = await anon.rpc("consume_ai_message", { p_limit: 30 });
    check("usage: signed-out visitors cannot call consume_ai_message", !!anonUsage.error, { data: anonUsage.data });
  });

  await section("delete_my_account() security", async () => {
    const anonDelete = await anon.rpc("delete_my_account");
    check("signed-out visitor cannot run delete_my_account", !!anonDelete.error, { data: anonDelete.data });
    check("...and A still exists", await userExists(A.id));

    const earlyDelete = await A.client.rpc("delete_my_account");
    check("delete_my_account refuses while the user still has files", !!earlyDelete.error, { data: earlyDelete.data });
    check("...and A still exists", await userExists(A.id));

    // Snapshot A's state right before B deletes their account, then compare,
    // so this check doesn't depend on what earlier sections did.
    const aConvsBefore = await adminCount("conversations", "user_id", A.id);
    const aFilesBefore = (await listAllFiles(admin.storage, A.id)).sort();
    await deleteAccountWithFiles(B.client, B.id);
    check("B deleting their account removes B", !(await userExists(B.id)));
    const aConvsAfter = await adminCount("conversations", "user_id", A.id);
    const aFilesAfter = (await listAllFiles(admin.storage, A.id)).sort();
    const aExists = await userExists(A.id);
    check("...and does not touch A's login, data, or files",
      aExists && aConvsBefore > 0 && aConvsAfter === aConvsBefore &&
      aFilesBefore.length > 0 && JSON.stringify(aFilesAfter) === JSON.stringify(aFilesBefore),
      { aExists, aConvsBefore, aConvsAfter, aFilesBefore, aFilesAfter });
  });

  await section("Full account deletion", async () => {
    // Expect exactly the files A has right now (earlier sections may or may
    // not have removed some), and require there to be at least one, so the
    // check still proves account deletion removes real files.
    const filesBefore = await listAllFiles(admin.storage, A.id);
    const del = await deleteAccountWithFiles(A.client, A.id);
    check("account deletion removed all of A's remaining files",
      filesBefore.length > 0 && del.filesDeleted === filesBefore.length,
      { filesBefore, result: del });
    const left = await listAllFiles(admin.storage, A.id);
    check("A's storage folder is empty", left.length === 0, { filesLeft: left });
    check("A's login is deleted", !(await userExists(A.id)));
    for (const [table, col] of USER_TABLES) {
      const n = await adminCount(table, col, A.id);
      check(`A has no rows left in ${table}`, n === 0, { rows: n });
    }
  });
} catch (err) {
  failures++;
  console.log(`\nFAIL  stopped early: ${err?.message || err}`);
} finally {
  await cleanup().catch((err) => {
    failures++;
    console.log(`FAIL  cleanup crashed: ${err?.stack || err}`);
  });
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
