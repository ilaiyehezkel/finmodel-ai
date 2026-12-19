"use client";

import { useState } from "react";
import { HONEYPOT_FIELD } from "../../../lib/signup";

// "Get updates" form. No account needed: the address goes to
// /api/signup, which stores it on the server. The hidden field is a
// honeypot: people never see it, bots that fill every field do.
export default function EmailSignup({ source = "/" }) {
  const [email, setEmail] = useState("");
  const [trap, setTrap] = useState("");
  const [state, setState] = useState({ status: "idle", message: "" });

  async function submit(e) {
    e.preventDefault();
    if (state.status === "sending") return;
    setState({ status: "sending", message: "" });
    try {
      const res = await fetch("/api/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, source, [HONEYPOT_FIELD]: trap }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't sign you up. Please try again later.");
      setState({ status: "done", message: body.message || "Thanks. We'll email you when new features launch." });
      setEmail("");
    } catch (err) {
      setState({ status: "error", message: err.message });
    }
  }

  return (
    <section className="band" aria-labelledby="signup-title">
      <div className="wrap">
        <form className="signup" onSubmit={submit}>
          <h2 id="signup-title" className="section-title">Get updates when new features launch</h2>
          <div className="signup-row">
            <label htmlFor="signup-email" className="sr-only">Email address</label>
            <input
              id="signup-email"
              className="signup-input"
              type="email"
              name="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <div className="signup-hp" aria-hidden="true">
              <label htmlFor="signup-website">Website</label>
              <input id="signup-website" type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} />
            </div>
            <button className="btn btn--primary" type="submit" disabled={state.status === "sending"}>
              {state.status === "sending" ? "Signing up…" : "Sign up"}
            </button>
          </div>
          <p className="signup-note">Only FinModel updates. Unsubscribe anytime.</p>
          <p className="signup-msg" role="status" aria-live="polite">{state.message}</p>
        </form>
      </div>
    </section>
  );
}
