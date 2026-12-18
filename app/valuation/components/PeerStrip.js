"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { multiple } from "../../../lib/valuation/wording";

function why(b, sector) {
  if (b.level === "custom") return b.reason;
  if (b.level === "sector") return `Its industry has fewer than 8 companies with valid data, so all ${b.n} companies in the ${b.group_name} sector are used.`;
  return `Companies in the same industry, ${b.group_name}.`;
}

// Evenly spaced picks across the sorted list, always including the ends.
function sample(list, n) {
  if (list.length <= n) return list;
  return Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]);
}

// The peer group behind a comparison: why these peers, the percentiles, a
// strip of tickers with their multiples, and the full list on demand.
export default function PeerStrip({ ticker, method, benchmark, initialPeers }) {
  const [peers, setPeers] = useState(benchmark?.peers || initialPeers || null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!benchmark || peers) return;
    let cancelled = false;
    fetch(`/api/valuation/peers?ticker=${encodeURIComponent(ticker)}&method=${method}&level=${benchmark.level}`)
      .then((r) => r.json().then((d) => { if (!r.ok) throw new Error(d.error); return d; }))
      .then((d) => { if (!cancelled) setPeers(d.peers); })
      .catch((err) => { if (!cancelled) setError(err.message || "Couldn't load the similar companies."); });
    return () => { cancelled = true; };
  }, [benchmark, peers, ticker, method]);

  if (!benchmark) return null;
  const strip = peers ? sample(peers, 10) : [];
  return (
    <section className="peers">
      <div className="ledger-head">
        <h3 className="section-label">Similar companies</h3>
        <span className="peers-name">{benchmark.group_name} · <span className="num">{benchmark.n}</span> companies</span>
      </div>
      <p className="peers-why">{why(benchmark)}</p>
      <dl className="peers-stats">
        <div><dt>Low</dt><dd className="num">{multiple(benchmark.p25)}</dd></div>
        <div><dt>Middle</dt><dd className="num">{multiple(benchmark.median)}</dd></div>
        <div><dt>High</dt><dd className="num">{multiple(benchmark.p75)}</dd></div>
      </dl>
      {error && <p className="val-error">{error}</p>}
      {peers && (
        <>
          <ul className="peers-strip" aria-label="Some similar companies, from lowest to highest">
            {strip.map((p) => (
              <li key={p.ticker} className={p.ticker === ticker ? "is-self" : ""}>
                <span className="peers-ticker">{p.ticker}</span>
                <span className="num">{multiple(p.value)}</span>
              </li>
            ))}
          </ul>
          <button className="text-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "Hide the full list" : `Show all ${peers.length} companies`}
          </button>
          <AnimatePresence initial={false}>
            {open && (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.3 }} style={{ overflow: "hidden" }}>
                {benchmark.level !== "custom" && <p className="muted">Each company&apos;s figure is from the latest nightly update. Low, middle and high were worked out at the weekly update, so a few may differ slightly.</p>}
                <table className="ledger-table">
                  <thead><tr><th>Ticker</th><th>Company</th><th>Multiple</th></tr></thead>
                  <tbody>
                    {peers.map((p) => (
                      <tr key={p.ticker} className={p.ticker === ticker ? "is-self" : ""}><td className="mono">{p.ticker}</td><td>{p.name}</td><td className="num">{multiple(p.value)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}
    </section>
  );
}
