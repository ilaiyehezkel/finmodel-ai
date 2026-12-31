// A company no longer listed or covered (lib/market/held.js).
export default function NotCovered({ text }) {
  return (
    <section className="plan-card">
      <p>{text}</p>
      <div className="action-bar"><a className="btn" href="/valuation">Choose another company</a></div>
    </section>
  );
}
