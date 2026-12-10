import { FIT_DISPLAY } from "../../../lib/valuation/content";

// "● Best fit" / "◐ Use with caution" / "○ Doesn't fit": symbol plus text,
// so the label never depends on color alone.
export default function FitBadge({ fit }) {
  if (!fit) return null;
  const d = FIT_DISPLAY[fit.label];
  return <span className={`val-fit val-fit--${fit.label}`}><span aria-hidden="true">{d.symbol}</span> {d.text}</span>;
}
