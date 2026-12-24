import SiteHeader from "./components/SiteHeader";
import SiteFooter from "./SiteFooter";
import LandingClient from "./components/landing/LandingClient";
import { pageAccess } from "../lib/valuationPage";
import { betaView } from "../lib/valuationBeta";

export const metadata = { title: "FinModel AI" };
// The Valuation button depends on who is signed in.
export const dynamic = "force-dynamic";

// Home: choose Valuation or Modeling. Valuation access is the same server
// check /valuation uses (lib/valuationAccess.js). What the page says about
// the beta follows the switch and the visitor (lib/valuationBeta.js).
export default async function Home() {
  const view = betaView(await pageAccess());
  return (
    <div className="page-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <LandingClient view={view} />
      <SiteFooter />
    </div>
  );
}
