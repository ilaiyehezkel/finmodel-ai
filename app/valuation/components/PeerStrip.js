"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { multiple, money } from "../../../lib/valuation/wording";

function why(b) {
  if (b.level === "custom") return b.reason;
  if (b.level === "sector") return `Its industry has fewer than 8 companies with valid data, so the largest companies by revenue in the ${b.group_name} sector are used (up to 20).`;
  return `The largest companies by revenue in the same industry, ${b.group_name} (up to 20).`;
}

// The peer group behind a comparison: why these peers, low / middle / high,
// and the companies in it (ticker, name and SEC revenue). Peers' prices and
// multiples are never sent to the page, only the statistics.
export default function PeerStrip({ ticker, benchmark }) {
  const [open, setOpen] = useState(false);
  if (!benchmark) return null;
  const peers = benchmark.peers || [];
  // P/E peers whose earnings had one-time items taken out (lib/market/coreEarnings.js).
  const adjusted = benchmark.metric === "pe" ? peers.filter((p) => typeof p.oneTime === "number" && p.ticker !== ticker) : [];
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
      {adjusted.length > 0 && (
        <p className="muted peers-onetime">
          {adjusted.length === 1 ? "1 of these companies' P/E uses" : `${adjusted.length} of these companies' P/Es use`} earnings without a one-time item, the same rule as this company&apos;s: {adjusted.map((p) => `${p.ticker} (earnings exclude a one-time ${p.oneTime >= 0 ? "gain" : "charge"} of ${money(Math.abs(p.oneTime))})`).join(", ")}. Source: their 10-K and 10-Q filings with the SEC.
        </p>
      )}
      {peers.length > 0 && (
        <>
          <ul className="peers-strip" aria-label="Some of the similar companies, largest by revenue first">
            {peers.slice(0, 10).map((p) => (
              <li key={p.ticker} className={p.ticker === ticker ? "is-self" : ""}>
                <span className="peers-ticker">{p.ticker}</span>
              </li>
            ))}
          </ul>
          <button className="text-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "Hide the full list" : `Show all ${peers.length} companies`}
          </button>
          <AnimatePresence initial={false}>
            {open && (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.3 }} style={{ overflow: "hidden" }}>
                <p className="muted">Low, middle and high are worked out from these companies&apos; previous closing prices and their latest SEC filings. A company without a figure for this multiple (for example, a loss for P/E) is left out of it.</p>
                <table className="ledger-table">
                  <thead><tr><th>Ticker</th><th>Company</th><th>Revenue (last 12 months)</th></tr></thead>
                  <tbody>
                    {peers.map((p) => (
                      <tr key={p.ticker}><td className="mono">{p.ticker}</td><td>{p.name}</td><td className="num">{p.revenue != null ? money(p.revenue) : "—"}</td></tr>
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
