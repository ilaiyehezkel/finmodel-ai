"use client";

import { GRADES } from "../../../../lib/valuation/grades";

// Shape as well as colour, so a grade never depends on colour alone:
// Strong = check in a circle, Average = bar in a circle, Weak = ! in a triangle.
export function GradeIcon({ grade }) {
  const common = { width: 14, height: 14, viewBox: "0 0 16 16", "aria-hidden": true, focusable: "false", className: "rpt-icon" };
  if (grade === "strong") return <svg {...common}><circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" stroke="var(--grade-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  if (grade === "average") return <svg {...common}><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M4.8 8h6.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>;
  if (grade === "weak") return <svg {...common}><path d="M8 1.5l7 12.5H1z" fill="currentColor" /><path d="M8 6v3.6" stroke="var(--grade-ink)" strokeWidth="1.8" strokeLinecap="round" /><circle cx="8" cy="11.8" r="1" fill="var(--grade-ink)" /></svg>;
  return null;
}

// "Strong" / "Average" / "Weak" (or a band's own word) with its icon and colour.
export default function GradeBadge({ grade, word }) {
  if (!grade || !GRADES[grade]) return null;
  return (
    <span className={`rpt-grade rpt-grade--${grade}`}>
      <GradeIcon grade={grade} />
      <span>{word || GRADES[grade].word}</span>
    </span>
  );
}

// The small key under a strip.
export function GradeLegend({ note }) {
  return (
    <p className="rpt-legend">
      {["strong", "average", "weak"].map((r) => <GradeBadge key={r} grade={r} />)}
      <span className="muted">{note || "Business numbers only. Price-based numbers are never coloured."}</span>
    </p>
  );
}
