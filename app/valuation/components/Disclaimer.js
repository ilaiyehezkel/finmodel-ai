import { DISCLAIMER } from "../../../lib/valuation/wording";

export default function Disclaimer() {
  return <p className="val-disclaimer">{DISCLAIMER}</p>;
}

export function Sources({ sources }) {
  if (!sources?.length) return null;
  return (
    <div className="val-sources">
      <div className="val-sources-title">Data sources and as-of dates</div>
      <ul>
        {sources.map((s) => (
          <li key={s.label}><span>{s.label}:</span> {s.detail}</li>
        ))}
      </ul>
    </div>
  );
}
