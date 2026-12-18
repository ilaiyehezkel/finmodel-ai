"use client";

import { useEffect, useId, useRef, useState } from "react";

// Accessible tabs: arrow keys, Home and End move between tabs; the chosen
// tab is kept in the URL hash (#tab-<id>) so a link opens it.
// tabs: [{ id, label, content }]
export default function Tabs({ tabs, initial, label = "Sections" }) {
  const base = useId();
  const visible = tabs.filter(Boolean);
  const [active, setActive] = useState(initial || visible[0]?.id);
  const refs = useRef({});
  useEffect(() => {
    const h = typeof window !== "undefined" ? window.location.hash.replace(/^#tab-/, "") : "";
    if (h && visible.some((t) => t.id === h)) setActive(h);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const choose = (id, focus) => {
    setActive(id);
    if (typeof window !== "undefined") window.history.replaceState(null, "", `#tab-${id}`);
    if (focus) refs.current[id]?.focus();
  };
  const onKey = (e, i) => {
    const n = visible.length;
    const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    choose(visible[to].id, true);
  };
  const current = visible.find((t) => t.id === active) || visible[0];
  return (
    <div className="rpt-tabs">
      <div className="rpt-tablist" role="tablist" aria-label={label}>
        {visible.map((t, i) => (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`${base}-tab-${t.id}`} data-tab-id={t.id}
            aria-selected={t.id === current?.id} aria-controls={`${base}-panel-${t.id}`} tabIndex={t.id === current?.id ? 0 : -1}
            className={`rpt-tab ${t.id === current?.id ? "is-on" : ""}`} onClick={() => choose(t.id)} onKeyDown={(e) => onKey(e, i)}>
            {t.label}
          </button>
        ))}
      </div>
      {current && (
        <div role="tabpanel" id={`${base}-panel-${current.id}`} aria-labelledby={`${base}-tab-${current.id}`} className="rpt-panel" tabIndex={0}>
          {current.content}
        </div>
      )}
    </div>
  );
}
