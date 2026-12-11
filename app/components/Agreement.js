"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase/client";
import { TERMS_VERSION, PRIVACY_VERSION, AGREEMENT_FIELDS, needsAgreement } from "../../lib/legal";

// Terms and Privacy agreement, asked for at the first real use rather than
// at sign-in: the first time someone clicks Use on a valuation method or
// sends their first message in Modeling. Browsing stays open. The API routes
// run the same check on the server.
//
//   const { requireAgreement } = useAgreement();
//   if (!(await requireAgreement())) return;   // false if they close it

const AgreementContext = createContext({ status: "ok", requireAgreement: async () => true, markNeeded: () => {} });

export function useAgreement() {
  return useContext(AgreementContext);
}

export function AgreementProvider({ children }) {
  // unknown | signedout | ok | needed
  const [state, setState] = useState({ status: "unknown", updated: false });
  const [open, setOpen] = useState(false);
  const waiters = useRef([]);
  const statusRef = useRef("unknown");
  const checked = useRef(null);

  const check = useCallback(async (session) => {
    const user = session?.user;
    if (!user) {
      statusRef.current = "signedout";
      setState({ status: "signedout", updated: false });
      return "signedout";
    }
    const { data, error } = await getSupabaseBrowserClient().from("profiles").select(AGREEMENT_FIELDS).eq("id", user.id).maybeSingle();
    const status = !error && !needsAgreement(data) ? "ok" : "needed";
    statusRef.current = status;
    setState({ status, updated: !!data?.legal_accepted_at });
    return status;
  }, []);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    checked.current = supabase.auth.getSession().then(({ data }) => check(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") checked.current = check(session);
    });
    return () => sub.subscription.unsubscribe();
  }, [check]);

  const settle = (value) => {
    const list = waiters.current;
    waiters.current = [];
    list.forEach((resolve) => resolve(value));
  };

  // Resolves true when the user may go ahead: signed out (sign-in prompts
  // take over), already agreed, or agrees now. False if they close the modal.
  const requireAgreement = useCallback(async () => {
    if (statusRef.current === "unknown" && checked.current) await checked.current;
    if (statusRef.current !== "needed") return true;
    setOpen(true);
    return new Promise((resolve) => { waiters.current.push(resolve); });
  }, []);

  // For a 403 "agreement_required" from the API (e.g. after a version bump).
  const markNeeded = useCallback(() => {
    statusRef.current = "needed";
    setState((s) => ({ ...s, status: "needed" }));
  }, []);

  const onAccepted = () => {
    statusRef.current = "ok";
    setState((s) => ({ ...s, status: "ok" }));
    setOpen(false);
    settle(true);
  };
  const onClose = () => { setOpen(false); settle(false); };

  return (
    <AgreementContext.Provider value={{ status: state.status, requireAgreement, markNeeded }}>
      {children}
      {open && <AgreementModal updated={state.updated} onAccepted={onAccepted} onClose={onClose} />}
    </AgreementContext.Provider>
  );
}

function AgreementModal({ updated, onAccepted, onClose }) {
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const box = useRef(null);

  useEffect(() => {
    const prev = document.activeElement;
    box.current?.querySelector("input")?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && box.current) {
        const f = [...box.current.querySelectorAll("a, button, input")].filter((el) => !el.disabled);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus?.(); };
  }, [onClose]);

  const accept = async () => {
    if (!checked || saving) return;
    setSaving(true);
    setError(null);
    const { error: rpcError } = await getSupabaseBrowserClient()
      .rpc("accept_legal_terms", { p_terms: TERMS_VERSION, p_privacy: PRIVACY_VERSION });
    setSaving(false);
    if (rpcError) setError("Couldn't save your agreement. Please try again.");
    else onAccepted();
  };

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="agree-modal" role="dialog" aria-modal="true" aria-labelledby="agree-title" ref={box}>
        <p className="eyebrow">{updated ? "Updated terms" : "Before you start"}</p>
        <h2 id="agree-title" className="agree-title">{updated ? "Our terms have changed." : "One quick agreement."}</h2>
        <p className="agree-text">
          {updated
            ? "The Terms of Service or Privacy Policy changed since you last agreed. Please read them and agree to continue."
            : "FinModel is an educational tool, not investment advice. Please read how it works and how we handle your data."}
        </p>
        <ul className="agree-docs">
          <li><a className="arrow-link" href="/terms" target="_blank" rel="noopener">Terms of Service</a><span className="mono">v{TERMS_VERSION}</span></li>
          <li><a className="arrow-link" href="/privacy" target="_blank" rel="noopener">Privacy Policy</a><span className="mono">v{PRIVACY_VERSION}</span></li>
        </ul>
        <label className="agree-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>I agree to the Terms of Service and Privacy Policy.</span>
        </label>
        {error && <p className="val-error" role="alert">{error}</p>}
        <div className="agree-actions">
          <button className="btn btn--primary" disabled={!checked || saving} onClick={accept}>{saving ? "Saving…" : "Agree and continue"}</button>
          <button className="text-btn" onClick={onClose}>Not now</button>
        </div>
      </div>
    </div>
  );
}
