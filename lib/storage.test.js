import test from "node:test";
import assert from "node:assert/strict";
import {
  USER_FILES_BUCKET, conversationFolder, listAllFiles, deleteFolder,
  deleteConversationWithFiles, deleteAccountWithFiles,
} from "./storage.js";

// In-memory stand-in for the Supabase Storage API (list is one level deep,
// folders have id: null — same as the real API).
function fakeStorage(paths) {
  const files = new Set(paths);
  const buckets = [];
  return {
    files,
    buckets,
    from(bucket) {
      buckets.push(bucket);
      return {
        list: async (prefix, { limit, offset }) => {
          const entries = new Map();
          for (const p of files) {
            if (!p.startsWith(prefix + "/")) continue;
            const rest = p.slice(prefix.length + 1);
            const [head, ...tail] = rest.split("/");
            entries.set(head, tail.length ? { name: head, id: null } : { name: head, id: "file" });
          }
          return { data: [...entries.values()].slice(offset, offset + limit), error: null };
        },
        remove: async (list) => {
          list.forEach((p) => files.delete(p));
          return { data: list, error: null };
        },
      };
    },
  };
}

const U = "user-a";
const C = "conv-1";

test("conversation files live under <user>/conversations/<id>", () => {
  assert.equal(conversationFolder(U, C), "user-a/conversations/conv-1");
});

test("listAllFiles recurses into nested folders", async () => {
  const storage = fakeStorage([`${U}/a.txt`, `${U}/x/y/z.pdf`, "user-b/secret.txt"]);
  const files = await listAllFiles(storage, U);
  assert.deepEqual(files.sort(), [`${U}/a.txt`, `${U}/x/y/z.pdf`]);
  assert.ok(storage.buckets.every((b) => b === USER_FILES_BUCKET));
});

test("deleteFolder removes only files under the prefix", async () => {
  const storage = fakeStorage([`${U}/a.txt`, `${U}/b/c.txt`, "user-b/keep.txt"]);
  const n = await deleteFolder(storage, U);
  assert.equal(n, 2);
  assert.deepEqual([...storage.files], ["user-b/keep.txt"]);
});

function fakeSupabase(storage, { conversationExists = true } = {}) {
  const log = [];
  return {
    log,
    storage,
    from(table) {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: conversationExists ? { id: C } : null, error: null }),
        delete: () => ({
          eq: async () => {
            // The database trigger would refuse if files were left behind.
            const left = [...storage.files].some((p) => p.startsWith(conversationFolder(U, C) + "/"));
            log.push({ table, op: "delete", filesLeft: left });
            return { error: left ? new Error("files remain") : null };
          },
        }),
      };
      return q;
    },
    rpc: async (name) => {
      const left = [...storage.files].some((p) => p.startsWith(U + "/"));
      log.push({ rpc: name, filesLeft: left });
      return { error: left ? new Error("files remain") : null };
    },
  };
}

test("deleting a conversation deletes its files first, and only its files", async () => {
  const storage = fakeStorage([
    `${U}/conversations/${C}/model.xlsx`,
    `${U}/conversations/${C}/sub/notes.pdf`,
    `${U}/conversations/conv-2/other.pdf`,
    `${U}/avatar.png`,
  ]);
  const sb = fakeSupabase(storage);
  const r = await deleteConversationWithFiles(sb, U, C);
  assert.deepEqual(r, { found: true, filesDeleted: 2 });
  assert.deepEqual([...storage.files].sort(), [`${U}/avatar.png`, `${U}/conversations/conv-2/other.pdf`]);
  assert.deepEqual(sb.log, [{ table: "conversations", op: "delete", filesLeft: false }]);
});

test("deleting a conversation that isn't yours (or doesn't exist) touches nothing", async () => {
  const storage = fakeStorage([`${U}/conversations/${C}/model.xlsx`]);
  const sb = fakeSupabase(storage, { conversationExists: false });
  assert.deepEqual(await deleteConversationWithFiles(sb, U, C), { found: false });
  assert.equal(storage.files.size, 1);
  assert.equal(sb.log.length, 0);
});

test("deleting an account removes every file before calling delete_my_account", async () => {
  const storage = fakeStorage([`${U}/a.txt`, `${U}/conversations/${C}/b.txt`, "user-b/keep.txt"]);
  const sb = fakeSupabase(storage);
  const r = await deleteAccountWithFiles(sb, U);
  assert.equal(r.filesDeleted, 2);
  assert.deepEqual([...storage.files], ["user-b/keep.txt"]);
  assert.deepEqual(sb.log, [{ rpc: "delete_my_account", filesLeft: false }]);
});
