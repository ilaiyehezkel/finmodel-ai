// Shared file-storage helpers. Used by the API routes and by
// scripts/verify-storage.mjs, so the script tests the exact code the app runs.
//
// Layout of the private `user-files` bucket:
//   <user id>/...                                    any file a user owns
//   <user id>/conversations/<conversation id>/...    files tied to a conversation

export const USER_FILES_BUCKET = "user-files";

export function userFolder(userId) {
  return `${userId}`;
}

export function conversationFolder(userId, conversationId) {
  return `${userId}/conversations/${conversationId}`;
}

// Recursively collect every object path under `prefix`.
export async function listAllFiles(storage, prefix) {
  const paths = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await storage.from(USER_FILES_BUCKET).list(prefix, { limit: pageSize, offset });
    if (error) throw error;
    for (const entry of data) {
      const full = `${prefix}/${entry.name}`;
      // Folders come back with a null id.
      if (entry.id === null) paths.push(...(await listAllFiles(storage, full)));
      else paths.push(full);
    }
    if (data.length < pageSize) break;
  }
  return paths;
}

// Delete every file under `prefix`. Returns how many were removed.
export async function deleteFolder(storage, prefix) {
  const files = await listAllFiles(storage, prefix);
  for (let i = 0; i < files.length; i += 100) {
    const { error } = await storage.from(USER_FILES_BUCKET).remove(files.slice(i, i + 100));
    if (error) throw error;
  }
  return files.length;
}

// Delete a conversation and its files. `supabase` must be a client acting as
// the signed-in user, so Row Level Security limits everything to their rows.
export async function deleteConversationWithFiles(supabase, userId, conversationId) {
  const { data: conv, error: findErr } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .maybeSingle();
  if (findErr) throw findErr;
  if (!conv) return { found: false };

  const filesDeleted = await deleteFolder(supabase.storage, conversationFolder(userId, conversationId));
  const { error } = await supabase.from("conversations").delete().eq("id", conversationId);
  if (error) throw error;
  return { found: true, filesDeleted };
}

// Delete the signed-in user's files, then all their data and their login.
export async function deleteAccountWithFiles(supabase, userId) {
  const filesDeleted = await deleteFolder(supabase.storage, userFolder(userId));
  const { error } = await supabase.rpc("delete_my_account");
  if (error) throw error;
  return { filesDeleted };
}
