"use client";

import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";

// { ready, user } for the current browser session.
export default function useSignedIn() {
  const [state, setState] = useState({ ready: false, user: null });
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    supabase.auth.getUser().then(({ data }) => setState({ ready: true, user: data?.user ?? null }));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => setState({ ready: true, user: session?.user ?? null }));
    return () => sub?.subscription?.unsubscribe();
  }, []);
  return state;
}
