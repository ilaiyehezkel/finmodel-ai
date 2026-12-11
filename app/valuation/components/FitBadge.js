import { FIT_DISPLAY } from "../../../lib/valuation/content";

// The shape of each fit level, so the label never depends on color:
// filled dot = Best fit, half-filled dot = Use with caution, empty dot with a
// slash = Doesn't fit. Drawn in a 12×12 box centered on (cx, cy) so the same
// shapes work inside HTML (FitMarker) and inside the football field SVG.
export function FitGlyph({ label, cx = 6, cy = 6, r = 4.5 }) {
  const ring = <circle cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" strokeWidth="1.3" />;
  if (label === "best") return <circle cx={cx} cy={cy} r={r + 0.65} fill="currentColor" />;
  if (label === "caution") {
    return (
      <g>
        {ring}
        <path d={`M ${cx} ${cy - r} A ${r} ${r} 0 0 0 ${cx} ${cy + r} Z`} fill="currentColor" />
      </g>
    );
  }
  return (
    <g>
      {ring}
      <line x1={cx - r - 0.6} y1={cy + r + 0.6} x2={cx + r + 0.6} y2={cy - r - 0.6} stroke="currentColor" strokeWidth="1.3" />
    </g>
  );
}

export function FitMarker({ label }) {
  return (
    <svg className="fit-marker" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <FitGlyph label={label} />
    </svg>
  );
}

// Marker plus label text, e.g. "● Best fit".
export default function FitBadge({ fit, label }) {
  const key = fit?.label || label;
  if (!key || !FIT_DISPLAY[key]) return null;
  return <span className={`fit-tag fit-tag--${key}`}><FitMarker label={key} />{FIT_DISPLAY[key].text}</span>;
}
