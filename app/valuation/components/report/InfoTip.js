"use client";

import { useId, useState } from "react";

// A small "i" that shows a rule or explanation on hover, focus or tap.
export default function InfoTip({ text, label = "How this is worked out" }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className={`rpt-tip ${open ? "is-open" : ""}`} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="rpt-tip-btn" aria-label={label} aria-describedby={id} aria-expanded={open}
        onClick={() => setOpen((o) => !o)} onBlur={() => setOpen(false)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 7v4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /><circle cx="8" cy="4.6" r="0.95" fill="currentColor" /></svg>
      </button>
      <span role="tooltip" id={id} className="rpt-tip-text">{text}</span>
    </span>
  );
}
