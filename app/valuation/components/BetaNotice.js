"use client";

import { Suspense, useCallback, useId, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import useDialogFocus from "../../components/useDialogFocus";
import { BETA_NOTICE } from "../../../lib/valuationBeta";
import { METHODS, METHOD_BY_ID } from "../../../lib/valuation/content";
import { REPORT_MAX_CHARS } from "../../../lib/problemReports";

// The beta warning and "Report a problem", on every valuation, moat and
// management page (ValuationShell renders it).
export default function BetaNotice() {
  return (
    <div className="beta-notice" role="note" aria-label="Beta notice">
      <p>{BETA_NOTICE}</p>
      <Suspense fallback={null}><ReportButton /></Suspense>
    </div>
  );
}

function ReportButton() {
  const [open, setOpen] = useState(false);
  const page = usePathname();
  const ticker = useSearchParams().get("ticker") || "";
  const inPath = page.match(/^\/valuation\/(?:use|learn)\/([a-z0-9-]+)/)?.[1];
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className="text-btn" onClick={() => setOpen(true)} aria-haspopup="dialog">Report a problem</button>
      {open && <ReportDialog page={page} ticker={ticker} method={METHOD_BY_ID[inPath] ? inPath : ""} onClose={close} />}
    </>
  );
}

function ReportDialog({ page, ticker: startTicker, method: startMethod, onClose }) {
  const box = useRef(null);
  const id = useId();
  const [ticker, setTicker] = useState(startTicker.toUpperCase());
  const [method, setMethod] = useState(startMethod);
  const [message, setMessage] = useState("");
  const [state, setState] = useState({ status: "idle", error: null });
  useDialogFocus(box, onClose);

  const submit = async (e) => {
    e.preventDefault();
    if (state.status === "sending") return;
    setState({ status: "sending", error: null });
    try {
      const res = await fetch("/api/valuation/report", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page, ticker, method, message }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't send the report. Please try again.");
      setState({ status: "sent", error: null });
      // The form (and the focused button) is gone: keep focus in the dialog.
      box.current?.focus();
    } catch (err) {
      setState({ status: "error", error: err.message || "Couldn't send the report. Please try again." });
    }
  };

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !message.trim()) onClose(); }}>
      <div ref={box} className="agree-modal report-modal" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>
        <h2 id={`${id}-title`} className="agree-title">Report a problem</h2>
        {state.status === "sent" ? (
          <>
            <p className="agree-text" role="status">Thanks. Your report was saved, and we&apos;ll look into it.</p>
            <div className="agree-actions"><button type="button" className="btn btn--primary" onClick={onClose}>Close</button></div>
          </>
        ) : (
          <form className="report-form" onSubmit={submit}>
            <label htmlFor={`${id}-message`}>What looks wrong?</label>
            <textarea id={`${id}-message`} className="signup-input" rows={5} required maxLength={REPORT_MAX_CHARS} value={message} onChange={(e) => setMessage(e.target.value)} />
            <div className="report-row">
              <div>
                <label htmlFor={`${id}-ticker`}>Company ticker (optional)</label>
                <input id={`${id}-ticker`} className="signup-input" maxLength={20} autoComplete="off" value={ticker} onChange={(e) => setTicker(e.target.value)} />
              </div>
              <div>
                <label htmlFor={`${id}-method`}>Method (optional)</label>
                <select id={`${id}-method`} className="signup-input" value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="">None in particular</option>
                  {METHODS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </div>
            </div>
            <p className="signup-note">We save this message, the page you&apos;re on ({page}), and the company and method above with your account. Please leave out personal details.</p>
            {state.error && <p className="val-error" role="alert">{state.error}</p>}
            <div className="agree-actions">
              <button type="submit" className="btn btn--primary" disabled={state.status === "sending"}>{state.status === "sending" ? "Sending…" : "Send report"}</button>
              <button type="button" className="text-btn" onClick={onClose}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
