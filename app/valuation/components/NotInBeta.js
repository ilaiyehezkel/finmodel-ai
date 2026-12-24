import { BETA_ONLY_TEXT } from "../../../lib/valuationAccess";

// A company the beta doesn't cover yet.
export default function NotInBeta({ ticker }) {
  return (
    <section className="plan-card">
      <h1 className="section-title">{BETA_ONLY_TEXT}</h1>
      <p><span className="mono">{ticker}</span> isn&apos;t covered yet. For now the beta covers S&amp;P 500 companies.</p>
      <div className="action-bar"><a className="btn btn--primary" href="/valuation">Choose another company</a></div>
    </section>
  );
}
