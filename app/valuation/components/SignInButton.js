"use client";

import { signInWithGoogle } from "../../../lib/supabase/auth";

export default function SignInButton() {
  return <button className="btn btn--primary" onClick={() => signInWithGoogle(window.location.pathname + window.location.search)}>Sign in with Google</button>;
}
