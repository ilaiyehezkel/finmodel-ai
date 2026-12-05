import { createBrowserClient } from "@supabase/ssr";

let client;

// Browser Supabase client (singleton). Created lazily so a missing env var
// doesn't crash the build.
export function getSupabaseBrowserClient() {
  if (!client) {
    client = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    );
  }
  return client;
}
