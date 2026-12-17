"use client";

// One short line saying what is being read right now, announced politely.
export default function ProgressLine({ text, done = false }) {
  if (!text) return null;
  return (
    <p className={`rpt-progress ${done ? "is-done" : ""}`} role="status" aria-live="polite">
      {!done && <span className="rpt-progress-dot" aria-hidden="true" />}
      {text}
    </p>
  );
}
