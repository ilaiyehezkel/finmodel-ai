"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import useDialogFocus from "../../components/useDialogFocus";
import { AnimatePresence, motion } from "framer-motion";

function useCompanySearch(q) {
  const [results, setResults] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!q.trim()) { setResults([]); setBusy(false); return; }
    setBusy(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/valuation/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setResults(data.results || []);
        setError(null);
      } catch (err) {
        if (err.name !== "AbortError") setError(err.message || "Search failed.");
      } finally {
        setBusy(false);
      }
    }, 120);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q]);
  return { results, error, busy };
}

// Ticker or name search with instant results: ticker, name, sector and
// market cap. `size="hero"` is the large command-palette style box.
export default function CompanySearch({ onSelect, autoFocus = false, size = "normal", placeholder, inputRef }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const { results, error, busy } = useCompanySearch(q);
  const ownRef = useRef(null);
  const ref = inputRef || ownRef;
  useEffect(() => { setActive(0); }, [results]);

  // `soon`: outside the S&P 500, not in the beta yet. Listed, never opened.
  const pick = (r) => { if (r.soon) return; setQ(""); onSelect(r); };
  const open = q.trim() && (results.length > 0 || (!busy && !error));

  return (
    <div className={`cmd cmd--${size}`}>
      <div className="cmd-box">
        <svg className="cmd-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M13 13l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        <input
          ref={ref}
          className="cmd-input"
          placeholder={placeholder || "Search a company by ticker or name"}
          value={q}
          autoFocus={autoFocus}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === "Enter" && results[active]) pick(results[active]);
            if (e.key === "Escape") setQ("");
          }}
          role="combobox"
          aria-expanded={!!open}
          aria-controls="cmd-results"
          aria-autocomplete="list"
          aria-label="Company search"
        />
        {size === "hero" && <kbd className="cmd-kbd" aria-hidden="true">⌘K</kbd>}
      </div>
      {error && <div className="val-error">{error}</div>}
      <AnimatePresence>
        {open && (
          <motion.ul
            id="cmd-results"
            className="cmd-results"
            role="listbox"
            initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            {results.length === 0 && <li className="cmd-empty">No companies match “{q}”.</li>}
            {results.map((r, i) => (
              <motion.li
                key={r.ticker} role="option" aria-selected={i === active} aria-disabled={r.soon || undefined} className={`${i === active ? "is-active" : ""} ${r.soon ? "is-soon" : ""}`}
                onMouseDown={(e) => { e.preventDefault(); pick(r); }} onMouseEnter={() => setActive(i)}
                initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: i * 0.02, ease: "easeOut" }}
              >
                <span className="cmd-ticker">{r.ticker}</span>
                <span className="cmd-name">{r.name}</span>
                <span className="cmd-sector">{r.soon ? "Coming soon to the beta" : r.sector}</span>
              </motion.li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

// ⌘K / Ctrl+K opens a search palette over the page.
export function CommandPalette({ onSelect }) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  const boxRef = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDialogFocus(boxRef, close, open);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o); }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="palette-overlay" onMouseDown={() => setOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
          <motion.div
            ref={boxRef} className="palette" role="dialog" aria-modal="true" aria-label="Search companies"
            onMouseDown={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.2, ease: "easeOut" }}
          >
            <CompanySearch size="hero" autoFocus inputRef={inputRef} onSelect={(r) => { setOpen(false); onSelect(r); }} />
            <div className="palette-hint">↑ ↓ to move · Enter to choose · Esc to close</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
