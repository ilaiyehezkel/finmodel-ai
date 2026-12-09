"use client";

import { useEffect, useRef, useState } from "react";

// Ticker or name search with autocomplete over the companies table.
export default function CompanySearch({ onSelect, autoFocus = true }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState(null);
  const timer = useRef(null);

  useEffect(() => {
    clearTimeout(timer.current);
    if (!q.trim()) { setResults([]); return; }
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/valuation/search?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setResults(data.results || []);
        setActive(0);
        setError(null);
      } catch (err) {
        setError(err.message || "Search failed.");
      }
    }, 180);
    return () => clearTimeout(timer.current);
  }, [q]);

  const pick = (r) => { setQ(""); setResults([]); onSelect(r); };

  return (
    <div className="val-search">
      <input
        className="val-input"
        placeholder="Search by ticker or company name (e.g. AAPL or Apple)"
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === "Enter" && results[active]) pick(results[active]);
        }}
        aria-label="Company search"
      />
      {error && <div className="val-error">{error}</div>}
      {results.length > 0 && (
        <ul className="val-suggest" role="listbox">
          {results.map((r, i) => (
            <li key={r.ticker} role="option" aria-selected={i === active} className={i === active ? "active" : ""}
              onMouseDown={() => pick(r)} onMouseEnter={() => setActive(i)}>
              <span className="val-ticker">{r.ticker}</span>
              <span className="val-name">{r.name}</span>
              <span className="val-muted">{r.industry}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
