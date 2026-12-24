import { cache } from "react";
import { getSupabaseServerClient } from "./supabase/server";
import { valuationAccess, betaOpen } from "./valuationAccess";

// What a page needs to know about the visitor: { access, open, signedIn }.
// Asked once per request (React's cache lasts for one request only), so
// turning the beta off shows on the next page load.
export const pageAccess = cache(async () => {
  try {
    const supabase = getSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    const [access, open] = await Promise.all([valuationAccess(supabase, user), betaOpen(supabase)]);
    return { access, open, signedIn: !!user };
  } catch {
    return { access: "none", open: false, signedIn: false };
  }
});
