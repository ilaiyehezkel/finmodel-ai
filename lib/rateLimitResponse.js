import { NextResponse } from "next/server";
import { rateLimit } from "./rateLimit";

// A 429 response when the signed-in user is over the limit, else null.
export function rateLimited(user, bucket = "api") {
  const wait = rateLimit(user?.id, bucket);
  if (!wait) return null;
  return NextResponse.json({ error: "Too many requests. Please wait a moment and try again.", code: "rate_limited" }, { status: 429, headers: { "Retry-After": String(wait) } });
}
