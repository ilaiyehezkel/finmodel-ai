// Per-user limit on companies opened with a share price: at most
// COMPANY_VIEWS_PER_HOUR different companies in any hour, so prices can't be
// scraped one company at a time. Opening the same company again doesn't
// count. Keyed to the signed-in user's ID.
//
// Two layers: this server instance's memory (always), and the database
// (public.note_company_view, migration 20261225000000) so the limit holds
// across server instances. If the database layer isn't there, the memory
// layer still applies.

export const COMPANY_VIEWS_PER_HOUR = 30;
const HOUR_MS = 3600_000;
const views = new Map(); // userId → Map(ticker → last opened, ms)

export const normalizeTicker = (t) => String(t || "").toUpperCase().replace(/\./g, "-").replace(/[^A-Z0-9-]/g, "").slice(0, 20);

export function memoryAllow(userId, ticker, now = Date.now(), max = COMPANY_VIEWS_PER_HOUR) {
  const mine = views.get(userId) || new Map();
  for (const [t, at] of mine) if (now - at >= HOUR_MS) mine.delete(t);
  views.set(userId, mine);
  if (mine.has(ticker)) return true;
  if (mine.size >= max) return false;
  mine.set(ticker, now);
  if (views.size > 10_000) for (const [u, m] of views) if (!m.size) views.delete(u);
  return true;
}

export function _resetCompanyViews() { views.clear(); }

// `db`: the service-role client, or null.
export async function companyViewAllowed(db, userId, ticker, { now = Date.now(), max = COMPANY_VIEWS_PER_HOUR } = {}) {
  if (!userId || !ticker) return false;
  if (!memoryAllow(userId, ticker, now, max)) return false;
  if (!db) return true;
  try {
    const { data, error } = await db.rpc("note_company_view", { p_user: userId, p_ticker: ticker, p_max: max });
    return error ? true : data !== false;
  } catch {
    return true;
  }
}
