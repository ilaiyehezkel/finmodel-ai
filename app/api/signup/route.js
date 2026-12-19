import { NextResponse } from "next/server";
import { rateLimit } from "../../../lib/rateLimit";
import { getSupabaseServerClient } from "../../../lib/supabase/server";
import { adminClient } from "../../../lib/valuation/promiseStore";
import { cleanEmail, cleanSource, isBot, SIGNUP_OK, SIGNUP_INVALID } from "../../../lib/signup";

// Email updates list (the form on the home page). No account needed.
// • Writes with the secret key: public.email_signups has RLS on and no
//   policies, so nobody can read or write it from the browser.
// • Same answer for a new address and one already on the list.
// • A hidden honeypot field: if it's filled, answer OK and store nothing.
// • Rate limited per visitor (the signed-in user's ID, else the IP address
//   Vercel sets, which the browser can't change) and across all visitors.
export const dynamic = "force-dynamic";

const tooMany = (wait) => NextResponse.json(
  { error: "Too many requests. Please wait a moment and try again.", code: "rate_limited" },
  { status: 429, headers: { "Retry-After": String(wait) } },
);

export async function POST(request) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const visitor = user ? `user:${user.id}` : `ip:${request.ip || request.headers.get("x-real-ip") || "unknown"}`;
  const wait = rateLimit("all", "signupAll") || rateLimit(visitor, "signup");
  if (wait) return tooMany(wait);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: SIGNUP_INVALID }, { status: 400 });
  if (isBot(body)) return NextResponse.json(SIGNUP_OK);
  const email = cleanEmail(body.email);
  if (!email) return NextResponse.json({ error: SIGNUP_INVALID }, { status: 400 });

  const db = adminClient();
  if (!db) return NextResponse.json({ error: "Signup isn't available right now. Please try again later." }, { status: 503 });
  const { error } = await db
    .from("email_signups")
    .upsert({ email, source: cleanSource(body.source) }, { onConflict: "email", ignoreDuplicates: true });
  if (error) return NextResponse.json({ error: "Couldn't sign you up. Please try again later." }, { status: 500 });
  return NextResponse.json(SIGNUP_OK);
}
