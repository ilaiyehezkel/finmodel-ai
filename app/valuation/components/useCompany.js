"use client";

import { useEffect, useState } from "react";

// Loads one company from /api/valuation/company. { company, error, loading }
export default function useCompany(ticker, enabled = true) {
  const [state, setState] = useState({ company: null, error: null, loading: false });
  useEffect(() => {
    if (!ticker || !enabled) { setState({ company: null, error: null, loading: false }); return; }
    let cancelled = false;
    setState({ company: null, error: null, loading: true });
    fetch(`/api/valuation/company?ticker=${encodeURIComponent(ticker)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Couldn't load the company.");
        if (!cancelled) setState({ company: data.company, error: null, loading: false });
      })
      .catch((err) => { if (!cancelled) setState({ company: null, error: err.message, loading: false }); });
    return () => { cancelled = true; };
  }, [ticker, enabled]);
  return state;
}
