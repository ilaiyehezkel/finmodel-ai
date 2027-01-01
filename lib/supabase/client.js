import { createBrowserClient } from "@supabase/ssr";

let client;

// A save (PATCH) sent just before leaving the page must still arrive, so the
// browser is told to finish it. Browsers allow that up to 64 KB.
export function fetchKeepingSaves(url, options) {
  const small = typeof options?.body === "string" && new Blob([options.body]).size < 60000;
  return fetch(url, options?.method === "PATCH" && small ? { ...options, keepalive: true } : options);
}

// Browser Supabase client (singleton). Created lazily so a missing env var
// doesn't crash the build.
export function getSupabaseBrowserClient() {
  if (!client) {
    client = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      { global: { fetch: fetchKeepingSaves } }
    );
  }
  return client;
}
