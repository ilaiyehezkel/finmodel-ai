import SiteHeader from "./components/SiteHeader";
import SiteFooter from "./SiteFooter";
import LandingClient from "./components/landing/LandingClient";
import { getSupabaseServerClient } from "../lib/supabase/server";
import { canUseValuation } from "../lib/valuationAccess";

export const metadata = { title: "FinModel AI" };
// The Valuation button depends on who is signed in.
export const dynamic = "force-dynamic";

// Home: choose Valuation or Modeling. Valuation access is the same server
// check /valuation uses (lib/valuationAccess.js); people not on the
// allowlist see it labelled "coming soon".
export default async function Home() {
  let valuationOpen = false;
  try {
    const supabase = getSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    valuationOpen = await canUseValuation(supabase, user);
  } catch {
    valuationOpen = false;
  }
  return (
    <div className="page-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <LandingClient valuationOpen={valuationOpen} />
      <SiteFooter />
    </div>
  );
}
