import SiteHeader from "./components/SiteHeader";
import SiteFooter from "./SiteFooter";
import LandingClient from "./components/landing/LandingClient";

export const metadata = { title: "FinModel AI" };

// Home: choose Valuation or Modeling.
export default function Home() {
  return (
    <div className="page-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <LandingClient />
      <SiteFooter />
    </div>
  );
}
