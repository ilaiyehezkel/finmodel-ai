import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../SiteFooter";
import ValuationNav from "./ValuationNav";
import { NarwhalCredit } from "./PriceSource";

// Header, section links and footer shared by every valuation page, and the
// "Data by Narwhal API" link Narwhal's terms require wherever its prices show.
// `surface`: "product" (charcoal, default) or "editorial" (light).
export default function ValuationShell({ children, wide = false, surface = "product" }) {
  return (
    <div className={`page-shell surface surface--${surface}`} data-surface={surface}>
      <SiteHeader />
      <ValuationNav />
      <main className={`val-main ${wide ? "val-main--wide" : ""}`}>
        {children}
        <p className="price-credit muted">Share prices are the previous trading day&apos;s close. <NarwhalCredit /></p>
      </main>
      <SiteFooter />
    </div>
  );
}
