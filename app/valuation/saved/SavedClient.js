"use client";

import { useEffect, useState } from "react";
import { listSaved, deleteSaved } from "../../../lib/valuation/saved";
import { price } from "../../../lib/valuation/wording";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import FootballField from "../components/FootballField";
import Disclaimer, { Sources } from "../components/Disclaimer";
import SignInPrompt from "../components/SignInPrompt";
import useSignedIn from "../components/useSignedIn";
import { downloadResult, downloadSummary } from "../components/download";

// Rebuilds a result object from a saved row so the Excel export works.
function savedToResult(row) {
  return { ...row.results, method: row.method, ticker: row.ticker, inputs: row.inputs?.inputs || [], extra: row.inputs?.extra || {} };
}

function SavedItem({ row, onDelete }) {
  const [open, setOpen] = useState(false);
  const r = row.results || {};
  const isSummary = row.method === "summary";
  const title = isSummary ? "Summary of methods" : r.methodName || row.method;
  return (
    <section className="val-card">
      <div className="val-company-bar">
        <div>
          <strong>{r.companyName} ({row.ticker})</strong> · {title}
          <div className="val-muted">Saved {new Date(row.created_at).toLocaleString()} · price then {price(r.price)}</div>
          {!isSummary && r.kind !== "growth" && <div>{price(r.low)} – {price(r.high)}{r.position ? ` · price ${r.position} the range` : ""}</div>}
        </div>
        <div className="val-actions">
          <button className="panel-btn" onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Show"}</button>
          <button className="panel-btn" onClick={() => (isSummary
            ? downloadSummary({ ticker: row.ticker, companyName: r.companyName, price: r.price, results: r.runs })
            : downloadResult(savedToResult(row)))}>Excel</button>
          <button className="panel-btn" onClick={() => onDelete(row.id)}>Delete</button>
        </div>
      </div>
      {open && (
        <div className="val-saved-body">
          {isSummary ? (
            <>
              <FootballField results={r.runs || []} currentPrice={r.price} />
              <p className="val-summary">{r.agreement}</p>
            </>
          ) : (
            <>
              <p className="val-summary">{r.summary}</p>
              {r.warnings?.map((w, i) => <p key={i} className="val-muted">{w.text}</p>)}
              <table className="val-table val-table--inputs">
                <tbody>{(row.inputs?.inputs || []).map((i) => <tr key={i.label}><td>{i.label}</td><td>{i.value}</td></tr>)}</tbody>
              </table>
              <Sources sources={r.sources} />
            </>
          )}
        </div>
      )}
    </section>
  );
}

export default function SavedClient() {
  const { ready, user } = useSignedIn();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!user) return;
    listSaved(getSupabaseBrowserClient()).then(setRows).catch((err) => setError(err.message || "Couldn't load saved valuations."));
  }, [user]);

  const remove = async (id) => {
    if (!window.confirm("Delete this saved valuation?")) return;
    try {
      await deleteSaved(getSupabaseBrowserClient(), id);
      setRows((rs) => rs.filter((r) => r.id !== id));
    } catch (err) {
      setError(err.message || "Couldn't delete.");
    }
  };

  return (
    <>
      <h1 className="account-title">Saved valuations</h1>
      {ready && !user && <SignInPrompt what="see your saved valuations" />}
      {error && <div className="val-card val-error">{error}</div>}
      {rows && !rows.length && (
        <div className="val-card"><p>Nothing saved yet. Run a method and press Save.</p><a className="panel-btn panel-btn--primary" href="/valuation">Go to methods</a></div>
      )}
      {rows?.map((row) => <SavedItem key={row.id} row={row} onDelete={remove} />)}
      <Disclaimer />
    </>
  );
}
