import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../SiteFooter";

// Shown on every /valuation page to visitors not on the allowlist.
export default function ComingSoon() {
  return (
    <div className="page-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <main className="wrap soon">
        <p className="eyebrow">Valuation</p>
        <h1 className="display">Valuation is coming soon.</h1>
        <p className="lead">
          We&apos;re finishing the tools for estimating what public companies may be worth from their SEC filings.
          In the meantime, you can build DCF, LBO, unit economics and cap table models in Modeling.
        </p>
        <div className="home-cta-row">
          <a className="btn btn--primary" href="/?choose=modeling">Go to Modeling</a>
          <a className="arrow-link" href="/about">About FinModel <span aria-hidden="true">→</span></a>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
