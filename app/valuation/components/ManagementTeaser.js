"use client";

import { useEffect, useState } from "react";
import { STATUS_ORDER } from "../../../lib/valuation/promises";
import StatusBadge from "./StatusBadge";

// The Management section of the company view: the tracker's stored summary
// for this company, if anyone has run it, and a link to the full timeline.
// Reads the stored result only (no AI, no message used).
export default function ManagementTeaser({ ticker }) {
  const [result, setResult] = useState(undefined);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/valuation/promises?ticker=${encodeURIComponent(ticker)}&fresh=0`)
      .then((r) => (r.ok ? r.json() : { result: null }))
      .then((d) => { if (!cancelled) setResult(d.result || null); })
      .catch(() => { if (!cancelled) setResult(null); });
    return () => { cancelled = true; };
  }, [ticker]);
  const href = `/valuation/management?ticker=${encodeURIComponent(ticker)}`;
  return (
    <section className="mt-teaser plan-card" aria-labelledby="mt-teaser-title">
      <h2 id="mt-teaser-title" className="section-label">Management</h2>
      {result === undefined ? <p className="muted">Loading…</p> : result ? (
        <>
          <p>{result.summary}</p>
          {result.record.total > 0 && (
            <dl className="mt-counts">
              {STATUS_ORDER.map((s) => (
                <div key={s} className="mt-count"><dt><StatusBadge status={s} /></dt><dd className="num num--lg">{result.record.counts[s] || 0}</dd></div>
              ))}
            </dl>
          )}
          {result.record.gaps[0] && <p className="muted">{result.record.gaps[0].text}</p>}
        </>
      ) : (
        <p>See what management said it would do in five years of SEC filings, and whether it happened.</p>
      )}
      <a className="btn" href={href}>{result ? "See every promise" : "Open the promise tracker"}</a>
    </section>
  );
}
