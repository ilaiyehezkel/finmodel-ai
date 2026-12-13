// Records one finished job in public.pipeline_runs, for the admin status page.
//   node scripts/record-run.mjs <kind> <succeeded|partial|failed> [message]
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY; does nothing without them.

import { createClient } from "@supabase/supabase-js";

const [kind, status, message] = process.argv.slice(2);
if (!kind || !["succeeded", "partial", "failed"].includes(status)) {
  console.error("Usage: node scripts/record-run.mjs <kind> <succeeded|partial|failed> [message]");
  process.exit(1);
}
const env = process.env;
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
  console.log("Supabase isn't configured; not recorded.");
  process.exit(0);
}
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const now = new Date().toISOString();
const { error } = await db.from("pipeline_runs").insert({
  kind, status, started_at: now, finished_at: now,
  error_count: status === "succeeded" ? 0 : 1,
  errors: status === "succeeded" ? null : [{ message: String(message || "").slice(0, 500) }],
  details: message ? { message: String(message).slice(0, 500) } : null,
});
if (error) console.error(`Couldn't record the run: ${error.message}`);
else console.log(`Recorded ${kind}: ${status}.`);
