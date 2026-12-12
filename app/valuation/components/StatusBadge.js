import { STATUS } from "../../../lib/valuation/promises";

// A shape for each promise status, so the label never depends on color:
// filled dot = Kept, half-filled = Partly kept, ring with a slash = Missed,
// empty ring = Too early, dashed ring = Can't verify.
export function StatusGlyph({ status }) {
  const ring = (extra = {}) => <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.3" {...extra} />;
  if (status === "kept") return <circle cx="6" cy="6" r="5.1" fill="currentColor" />;
  if (status === "partly") return <g>{ring()}<path d="M 6 1.5 A 4.5 4.5 0 0 0 6 10.5 Z" fill="currentColor" /></g>;
  if (status === "missed") return <g>{ring()}<line x1="0.9" y1="11.1" x2="11.1" y2="0.9" stroke="currentColor" strokeWidth="1.3" /></g>;
  if (status === "too-early") return ring();
  return ring({ strokeDasharray: "2 1.6" });
}

export default function StatusBadge({ status }) {
  if (!STATUS[status]) return null;
  return (
    <span className={`fit-tag mt-status mt-status--${status}`}>
      <svg className="fit-marker" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><StatusGlyph status={status} /></svg>
      {STATUS[status]}
    </span>
  );
}
