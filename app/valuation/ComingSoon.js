import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../SiteFooter";
import { COMING_SOON_COPY } from "../../lib/valuationBeta";
import SignInButton from "./components/SignInButton";

// Shown on every /valuation page to visitors who can't use it. `view`:
// "soon", or "signin" when the beta is on and they only need to sign in.
export default function ComingSoon({ view = "soon" }) {
  const copy = COMING_SOON_COPY[view] || COMING_SOON_COPY.soon;
  return (
    <div className="page-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <main className="wrap soon">
        <p className="eyebrow">Valuation</p>
        <h1 className="display">{copy.title}</h1>
        <p className="lead">{copy.lead}</p>
        <div className="home-cta-row">
          {view === "signin" && <SignInButton />}
          <a className={view === "signin" ? "btn" : "btn btn--primary"} href="/?choose=modeling">Go to Modeling</a>
          <a className="arrow-link" href="/about">About FinModel <span aria-hidden="true">→</span></a>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
