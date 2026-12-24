import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

// Server Supabase client for route handlers and server components. Acts as
// the signed-in user (via their session cookie), so Row Level Security applies.
export function getSupabaseServerClient() {
  const cookieStore = cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      // Never answered from Next's fetch cache: access checks (the valuation
      // beta switch, the allowlist) must see the database as it is now.
      global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // Called from a server component, where cookies are read-only.
            // The middleware refreshes the session, so this is safe to ignore.
          }
        },
      },
    }
  );
}
