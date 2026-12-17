"use client";

import { useCallback, useEffect, useState } from "react";
import { readCache, writeCache } from "../../../lib/clientCache";

const store = () => (typeof window !== "undefined" ? window.localStorage : null);

// GET `url` as JSON. A saved copy (if any) shows immediately; the network
// answer replaces it. { data, error, loading, fromCache, setData }.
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
        if (!res.ok) throw new Error(body.error || errorText);
        if (cancelled) return;
        if (store()) writeCache(store(), cacheKey, body);
        setState({ data: body, error: null, loading: false, fromCache: false });
      })
      .catch((err) => { if (!cancelled) setState((s) => ({ ...s, error: s.data ? null : err.message, loading: false })); });
    return () => { cancelled = true; };
  }, [url, enabled, cacheKey, errorText]);
  const setData = useCallback((f) => setState((s) => {
    const data = typeof f === "function" ? f(s.data) : f;
    if (store() && data) writeCache(store(), cacheKey, data);
    return { ...s, data };
  }), [cacheKey]);
  return { ...state, setData };
}
