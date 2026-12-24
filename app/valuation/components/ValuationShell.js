import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../SiteFooter";
import { pageAccess } from "../../../lib/valuationPage";
import { betaView } from "../../../lib/valuationBeta";
import { companyAllowed } from "../../../lib/valuationAccess";
import ComingSoon from "../ComingSoon";
import ValuationNav from "./ValuationNav";
import BetaNotice from "./BetaNotice";
import NotInBeta from "./NotInBeta";
import { NarwhalCredit } from "./PriceSource";

// Header, section links, beta notice and footer shared by every valuation
// page, and the "Data by Narwhal API" link Narwhal's terms require wherever
// its prices show.
// `surface`: "product" (charcoal, default) or "editorial" (light).
// `ticker`: the company in the address (?ticker=). A beta user who asks for
// one outside the S&P 500 gets "Coming soon to the beta" instead of the page.
export default async function ValuationShell({ children, wide = false, surface = "product", ticker = null }) {
  const visitor = await pageAccess();
  if (visitor.access === "none") return <ComingSoon view={betaView(visitor)} />;
  const asked = [ticker].flat()[0];
  const closed = !!asked && !companyAllowed(visitor.access, { ticker: asked });
  return (
    <div className={`page-shell surface surface--${surface}`} data-surface={surface}>
      <SiteHeader />
      <ValuationNav />
      <main className={`val-main ${wide ? "val-main--wide" : ""}`}>
        <BetaNotice />
        {closed ? <NotInBeta ticker={String(asked).slice(0, 20).toUpperCase()} /> : children}
        <p className="price-credit muted">Share prices are the previous trading day&apos;s close. <NarwhalCredit /></p>
      </main>
      <SiteFooter />
    </div>
  );
}
