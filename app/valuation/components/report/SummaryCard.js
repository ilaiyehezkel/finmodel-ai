"use client";

// The one card at the top of Moat and Management (and later the full
// report): an eyebrow, optional score block, and up to three plain facts.
export default function SummaryCard({ eyebrow, score, facts = [], children }) {
  return (
    <section className="rpt-card" aria-label={eyebrow || "Summary"}>
      {score && <div className="rpt-card-score">{score}</div>}
      <div className="rpt-card-body">
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        {facts.length > 0 && <ul className="rpt-facts">{facts.map((f) => <li key={f}>{f}</li>)}</ul>}
        {children}
      </div>
    </section>
  );
}
