// A small browser cache for page data (company figures, moat evidence,
// tracker results): the last answer shows at once on a repeat visit while a
// fresh copy loads. Public filing data only, nothing personal; cleared on
// sign-out and kept at most MAX_AGE_MS and MAX_ENTRIES.

export const CACHE_PREFIX = "finmodel.cache.";
// A modeling message being typed, kept for the tab (sessionStorage). Personal:
// cleared when it is sent and on sign-out.
export const DRAFT_KEY = "finmodel.draft";
export const MAX_AGE_MS = 12 * 60 * 60 * 1000;
export const MAX_ENTRIES = 12;

export function readCache(storage, key, now = Date.now()) {
  try {
    const v = JSON.parse(storage.getItem(CACHE_PREFIX + key));
    if (!v || typeof v.at !== "number" || now - v.at > MAX_AGE_MS) return null;
    return v.data;
  } catch { return null; }
}

export function writeCache(storage, key, data, now = Date.now()) {
  try {
    storage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: now, data }));
    const keys = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(CACHE_PREFIX)) keys.push(k); }
    if (keys.length > MAX_ENTRIES) {
      const aged = keys.map((k) => { try { return [k, JSON.parse(storage.getItem(k)).at || 0]; } catch { return [k, 0]; } }).sort((a, b) => a[1] - b[1]);
      for (const [k] of aged.slice(0, keys.length - MAX_ENTRIES)) storage.removeItem(k);
    }
  } catch { /* full or unavailable: the page still works */ }
}

export function dropCache(storage, key) {
  try { storage.removeItem(CACHE_PREFIX + key); } catch { /* ignore */ }
}

// Every saved entry, or only those whose key starts with `prefix`.
export function clearCache(storage, prefix = "") {
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(CACHE_PREFIX + prefix)) keys.push(k); }
    for (const k of keys) storage.removeItem(k);
  } catch { /* ignore */ }
}
