// Basic per-user rate limiting for API routes, keyed to the signed-in user's
// ID (never to an IP or a header the browser can fake). It lives in each
// server instance's memory, so it limits bursts from one user; the hard
// daily limits (messages, AI budget) are in the database.
export const RATE_LIMITS = {
  api: { max: 120, windowMs: 60_000 }, // any API route
  ai: { max: 20, windowMs: 60_000 },   // routes that can call the AI
  report: { max: 5, windowMs: 600_000 }, // "Report a problem", per user
  signup: { max: 5, windowMs: 600_000 }, // email signup form, per visitor
  signupAll: { max: 60, windowMs: 60_000 }, // email signup form, all visitors on one server
};

const hits = new Map(); // `${bucket}:${userId}` → [timestamps]

// → seconds to wait, or 0 when the request may go ahead (and is counted).
export function rateLimit(userId, bucket = "api", now = Date.now()) {
  const { max, windowMs } = RATE_LIMITS[bucket] || RATE_LIMITS.api;
  if (!userId) return 0;
  const key = `${bucket}:${userId}`;
  const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 1000));
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] >= windowMs) hits.delete(k);
  return 0;
}

export function _resetRateLimits() { hits.clear(); }
