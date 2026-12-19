"use client";

import { useEffect, useState } from "react";
import { listSaved, deleteSaved } from "../../../lib/valuation/saved";
import { price, closingPriceLabel } from "../../../lib/valuation/wording";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import FootballField from "../components/FootballField";
import { Ledger } from "../components/ResultView";
import { RangeBar } from "../components/RangeHero";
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
    <li className="saved-item">
      <div className="saved-row">
        <div className="saved-id">
          <span className="saved-co">{r.companyName} <span className="mono co-ticker">{row.ticker}</span></span>
          <span className="saved-method">{title}</span>
        </div>
        <div className="saved-figs">
          {!isSummary && r.kind !== "growth" && <span className="num">{price(r.low)} – {price(r.high)}</span>}
          <span className="muted">{r.priceDate ? closingPriceLabel(r.priceDate) : "Price then"} <span className="num">{price(r.price)}</span> · saved {new Date(row.created_at).toLocaleDateString()}</span>
        </div>
        <div className="saved-actions">
          <button className="text-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide" : "Show"}</button>
          <button className="text-btn" onClick={() => (isSummary
            ? downloadSummary({ ticker: row.ticker, companyName: r.companyName, price: r.price, results: r.runs })
            : downloadResult(savedToResult(row)))}>Excel</button>
          <button className="text-btn" onClick={() => onDelete(row.id)}>Delete</button>
        </div>
      </div>
      {open && (
        <div className="saved-body">
          {isSummary ? (
            <>
              <FootballField results={r.runs || []} currentPrice={r.price} />
              <p className="result-summary">{r.agreement}</p>
            </>
          ) : (
            <>
              {r.kind !== "growth" && Number.isFinite(r.low) && <RangeBar low={r.low} base={r.base} high={r.high} current={r.price} fullLow={r.fullLow} fullHigh={r.fullHigh} />}
              <p className="result-summary">{r.summary}</p>
              {r.warnings?.map((w, i) => <p key={i} className="muted">{w.text}</p>)}
              <Ledger inputs={row.inputs?.inputs || []} />
              <Sources sources={r.sources} />
            </>
          )}
        </div>
      )}
    </li>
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
      <header className="method-head">
        <div className="hero">
          <h1 className="display display--md">Saved valuations</h1>
          <p className="lead">Results you saved, with the price and data as they were at the time.</p>
        </div>
      </header>
      {ready && !user && <SignInPrompt what="see your saved valuations" />}
      {error && <p className="val-error">{error}</p>}
      {rows && !rows.length && (
        <section className="plan-card"><p>Nothing saved yet. Run a method and press Save.</p><div className="action-bar"><a className="btn btn--primary" href="/valuation">Go to methods</a></div></section>
      )}
      {rows?.length > 0 && <ul className="saved-list">{rows.map((row) => <SavedItem key={row.id} row={row} onDelete={remove} />)}</ul>}
      <Disclaimer />
    </>
  );
}
