"use client";

import { useCallback, useEffect, useState } from "react";
import { readCache, writeCache, clearCache, dropCache } from "../../../lib/clientCache";

const store = () => (typeof window !== "undefined" ? window.localStorage : null);

// GET `url` as JSON. A saved copy (if any) shows immediately; the network
// answer replaces it. { data, error, notice, loading, fromCache, setData }.
// `notice`: the company is no longer listed or covered, said plainly.
export default function useCachedJson(url, { enabled = true, cacheKey = url, errorText = "Couldn't load this page." } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: false, fromCache: false });
  useEffect(() => {
    if (!url || !enabled) { setState({ data: null, error: null, loading: false, fromCache: false }); return; }
    let cancelled = false;
    const saved = store() && readCache(store(), cacheKey);
    setState({ data: saved || null, error: null, loading: true, fromCache: !!saved });
    fetch(url)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(body.error || errorText);
          // No longer allowed to see this (the beta was turned off, or the
          // company isn't in it): the saved copy goes too, so it can't keep
          // showing after access ends.
          // The same for a company no longer listed or covered.
          err.gone = body.code === "not_covered";
          err.refused = res.status === 403 || res.status === 401 || err.gone;
          if (err.refused && store()) { if (body.code === "valuation_unavailable") clearCache(store()); else dropCache(store(), cacheKey); }
          throw err;
        }
        if (cancelled) return;
        if (store()) writeCache(store(), cacheKey, body);
        setState({ data: body, error: null, loading: false, fromCache: false });
      })
      .catch((err) => { if (!cancelled) setState((s) => (err.gone ? { data: null, error: null, notice: err.message, loading: false, fromCache: false } : err.refused ? { data: null, error: err.message, loading: false, fromCache: false } : { ...s, error: s.data ? null : err.message, loading: false })); });
    return () => { cancelled = true; };
  }, [url, enabled, cacheKey, errorText]);
  const setData = useCallback((f) => setState((s) => {
    const data = typeof f === "function" ? f(s.data) : f;
    if (store() && data) writeCache(store(), cacheKey, data);
    return { ...s, data };
  }), [cacheKey]);
  return { ...state, setData };
}
