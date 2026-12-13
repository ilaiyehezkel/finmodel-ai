"use client";

import { useEffect, useState } from "react";
import { trackScore, headline, accuracyLine } from "../../../lib/valuation/promises";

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
      {result === undefined ? <p className="muted">Loading…</p> : result ? (() => {
        const sc = trackScore(result.promises, { asOf: result.asOf });
        const acc = accuracyLine(result.promises, result.record);
        return (
          <div className="mt-teaser-body">
            <div className="mt-score mt-score--sm">
              <span className="mt-score-n num">{sc.enough ? sc.score : "—"}</span>
              <span className="mt-score-band">{sc.enough ? sc.band : "Not enough data"}</span>
            </div>
            <div>
              <p className="mt-headline mt-headline--sm">{headline(result.promises)}</p>
              {acc && <p className="mt-line">{acc}</p>}
            </div>
          </div>
        );
      })() : (
        <p>See what management said it would do in five years of SEC filings, and whether it happened.</p>
      )}
      <a className="btn" href={href}>{result ? "See the track record" : "Open the promise tracker"}</a>
    </section>
  );
}
