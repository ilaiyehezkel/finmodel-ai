import { closeDate } from "../../lib/valuation/wording";

// The company's own latest reports, for every section's Sources.
export default function ReportLinks({ about }) {
  return (
    <div className="val-sources">
      <div className="val-sources-title">Reports on the SEC&apos;s website</div>
      <ul>
        {about.reports.map((r) => (
          <li key={r.url}><a className="text-link" href={r.url} target="_blank" rel="noopener noreferrer">{r.form === "10-K" ? "Yearly" : "Quarterly"} report ({r.form}) for the period to {closeDate(r.periodEnd)}, filed {closeDate(r.filed)} ↗</a></li>
        ))}
      </ul>
    </div>
  );
}
