import { pageAccess } from "../../lib/valuationPage";
import { betaView } from "../../lib/valuationBeta";
import ComingSoon from "./ComingSoon";

// Every page under /valuation is checked here, on the server: only people on
// the allowlist, or signed in while the beta is on, see the feature
// (lib/valuationAccess.js). Everyone else gets the "coming soon" page.
// ValuationShell checks again, because moving between pages in the browser
// doesn't re-run a layout. The /api/valuation routes run the same check, and
// the S&P 500 limit for beta users (lib/valuationGate.js).
export const dynamic = "force-dynamic";

export default async function ValuationLayout({ children }) {
  const visitor = await pageAccess();
  if (visitor.access === "none") return <ComingSoon view={betaView(visitor)} />;
  return children;
}
