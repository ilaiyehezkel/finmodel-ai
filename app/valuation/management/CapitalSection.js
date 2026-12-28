"use client";

import { useEffect, useState } from "react";
import CapitalBody from "./CapitalBody";

// Capital allocation and insider trades, from SEC data (no AI). Facts with a
// short note on why each matters; nothing is labeled good or bad.

export default function CapitalSection({ ticker }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    fetch(`/api/valuation/capital?ticker=${encodeURIComponent(ticker)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!live) return;
        setState(res.ok ? { result: data.result } : { error: data.error || "Couldn't load the company's reports." });
      })
      .catch(() => live && setState({ error: "Couldn't load the company's reports." }));
    return () => { live = false; };
  }, [ticker]);

  return (
    <section className="mt-capital" aria-labelledby="capital-title">
      <h2 id="capital-title" className="mt-section-title">How it spends its cash, and insider trades</h2>
      {state.loading && <p className="muted">Reading the reports filed with the SEC. The first visit for a company can take up to a minute.</p>}
      {state.error && <p className="val-error">{state.error}</p>}
      {state.result && <CapitalBody r={state.result} />}
    </section>
  );
}
