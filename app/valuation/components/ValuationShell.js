import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../SiteFooter";
import ValuationNav from "./ValuationNav";

// Header, section links and footer shared by every valuation page.
// `surface`: "product" (charcoal, default) or "editorial" (light).
export default function ValuationShell({ children, wide = false, surface = "product" }) {
  return (
    <div className={`page-shell surface surface--${surface}`} data-surface={surface}>
      <SiteHeader />
      <ValuationNav />
      <main className={`val-main ${wide ? "val-main--wide" : ""}`}>{children}</main>
      <SiteFooter />
    </div>
  );
}
