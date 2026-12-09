"use client";

import { signInWithGoogle } from "../../../lib/supabase/auth";

export default function SignInPrompt({ what = "use the valuation tools" }) {
  return (
    <div className="val-card val-center">
      <p>Sign in to {what}. Company data and saved valuations are available to signed-in users.</p>
      <button className="signin-btn" onClick={() => signInWithGoogle(window.location.pathname + window.location.search)}>Sign in with Google</button>
    </div>
  );
}
