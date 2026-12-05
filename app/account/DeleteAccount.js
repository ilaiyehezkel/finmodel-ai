"use client";

import { useState } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase/client";

const CONFIRM_WORD = "DELETE";

export default function DeleteAccount() {
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const handleDelete = async () => {
    if (confirmText !== CONFIRM_WORD || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/account/delete", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not delete your account.");
      // Clear any client-side session state too.
      await getSupabaseBrowserClient().auth.signOut({ scope: "local" }).catch(() => {});
      window.location.href = "/";
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="account-delete">
      <label className="account-confirm">
        <span>Type <strong>{CONFIRM_WORD}</strong> to confirm</span>
        <input
          className="dcf-input dcf-input-text"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <button
        className="danger-btn"
        onClick={handleDelete}
        disabled={confirmText !== CONFIRM_WORD || busy}
      >
        {busy ? "Deleting…" : "Permanently delete my account"}
      </button>
      {error && <div className="error-msg">{error}</div>}
    </div>
  );
}
