// Logs red flags (lib/valuation/checks.js) to public.valuation_flags for
// /admin/status. Service role only. One row per company, method and flag:
// seen again → last_seen moves; no longer raised → cleared_at is set.
// Fails quietly: a missing table (migration 20261226000000 not applied)
// never stops a page from loading.

export async function logFlags(db, c, flags, now = new Date()) {
  if (!db || !c?.cik) return { logged: 0 };
  const at = now.toISOString();
  const rows = flags.map((f) => ({
    cik: c.cik, ticker: c.ticker, method: f.method || "", code: f.code, severity: f.severity,
    message: String(f.message).slice(0, 600), details: f.details ?? null, last_seen: at, cleared_at: null,
  }));
  try {
    const { data: open, error } = await db.from("valuation_flags").select("method, code").eq("cik", c.cik).is("cleared_at", null);
    if (error) return { logged: 0, error: error.message };
    if (rows.length) {
      const res = await db.from("valuation_flags").upsert(rows, { onConflict: "cik,method,code" });
      if (res.error) return { logged: 0, error: res.error.message };
    }
    const key = (r) => `${r.method}|${r.code}`;
    const current = new Set(rows.map(key));
    for (const r of open || []) {
      if (!current.has(key(r))) await db.from("valuation_flags").update({ cleared_at: at }).eq("cik", c.cik).eq("method", r.method).eq("code", r.code);
    }
    return { logged: rows.length };
  } catch (e) {
    return { logged: 0, error: String(e?.message || e) };
  }
}

// The latest flags for /admin/status: open ones first, newest first.
export async function recentFlags(db, { limit = 200 } = {}) {
  const { data, error } = await db.from("valuation_flags")
    .select("ticker, method, code, severity, message, first_seen, last_seen, cleared_at")
    .order("last_seen", { ascending: false }).limit(limit);
  if (error) return { available: false, rows: [] };
  return { available: true, rows: (data || []).sort((a, b) => (a.cleared_at ? 1 : 0) - (b.cleared_at ? 1 : 0)) };
}
