import { getSupabaseServerClient } from "../../lib/supabase/server";
import { canUseValuation } from "../../lib/valuationAccess";
import ComingSoon from "./ComingSoon";

// Every page under /valuation is checked here, on the server: only users on
// the allowlist (public.valuation_allowlist, via lib/valuationAccess.js) see the feature. Everyone else,
// signed in or not, gets the "coming soon" page. The /api/valuation routes
// run the same check (lib/valuationGate.js).
export const dynamic = "force-dynamic";

export default async function ValuationLayout({ children }) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!(await canUseValuation(supabase, user))) return <ComingSoon />;
  return children;
}
