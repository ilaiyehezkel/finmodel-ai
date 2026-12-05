import { getSupabaseBrowserClient } from "./client";

export function signInWithGoogle(next = "/") {
  const supabase = getSupabaseBrowserClient();
  const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
  return supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
}

export function displayName(user) {
  const m = user?.user_metadata || {};
  return m.full_name || m.name || user?.email || "Account";
}

export function avatarUrl(user) {
  const m = user?.user_metadata || {};
  return m.avatar_url || m.picture || null;
}
