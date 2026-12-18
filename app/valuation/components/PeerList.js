"use client";

import { useState } from "react";
import { multiple } from "../../../lib/valuation/wording";

// "See the N peers" toggle that loads the companies behind a peer statistic.
export default function PeerList({ ticker, method, benchmark, initialPeers }) {
  const [open, setOpen] = useState(false);
  const [peers, setPeers] = useState(initialPeers || null);
  const [error, setError] = useState(null);
  if (!benchmark) return null;

  const toggle = async () => {
    setOpen((o) => !o);
    if (peers || open) return;
    try {
      const res = await fetch(`/api/valuation/peers?ticker=${encodeURIComponent(ticker)}&method=${method}&level=${benchmark.level}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setPeers(data.peers);
    } catch (err) {
      setError(err.message || "Couldn't load the similar companies.");
    }
  };

  return (
    <div className="val-peers">
      <p>
        Peers: <strong>{benchmark.n}</strong> companies in <strong>{benchmark.group_name}</strong> ({benchmark.level}
        {benchmark.level === "sector" ? ", because the industry has fewer than 8 companies with valid data" : ""}).
      </p>
      <button className="panel-btn" onClick={toggle}>{open ? "Hide peer list" : "See the peer list"}</button>
      {open && error && <div className="val-error">{error}</div>}
      {open && peers && (
        <>
          <p className="val-muted">
            Each company&apos;s figure is from the latest nightly update. Low, middle and high above were worked out at the weekly update, so a few may differ slightly.
          </p>
          <table className="val-table val-table--compact">
            <thead><tr><th>Ticker</th><th>Company</th><th>Multiple</th></tr></thead>
            <tbody>
              {peers.map((p) => (
                <tr key={p.ticker} className={p.ticker === ticker ? "val-row-self" : ""}>
                  <td>{p.ticker}</td><td>{p.name}</td><td>{multiple(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
