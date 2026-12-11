// Quiet shimmer placeholders for loading states (no spinners). Shapes match
// what is loading: the company strip, a list, or a result panel.
export function SkeletonLines({ lines = 3, label = "Loading" }) {
  return (
    <div className="skel" role="status" aria-label={label}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skel-line" style={{ width: `${[92, 78, 64, 86, 70][i % 5]}%` }} />
      ))}
    </div>
  );
}

export function CompanySkeleton() {
  return (
    <div className="skel" role="status" aria-label="Loading company data">
      <div className="skel-line skel-line--lg" />
      <div className="skel-line" style={{ width: "28%" }} />
      <div className="skel-line skel-line--block" style={{ marginTop: 12 }} />
      <div className="skel-line" style={{ marginTop: 24 }} />
      <div className="skel-line" style={{ width: "82%" }} />
      <div className="skel-line" style={{ width: "88%" }} />
      <div className="skel-line" style={{ width: "74%" }} />
    </div>
  );
}
