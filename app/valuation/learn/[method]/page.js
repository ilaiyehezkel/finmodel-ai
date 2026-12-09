import { notFound } from "next/navigation";
import ValuationShell from "../../components/ValuationShell";
import Disclaimer from "../../components/Disclaimer";
import { METHOD_BY_ID } from "../../../../lib/valuation/content";

// Rendered per request so ?ticker= (the chosen company) carries through.
export const dynamic = "force-dynamic";

export function generateMetadata({ params }) {
  const m = METHOD_BY_ID[params.method];
  return { title: `${m ? m.fullName : "Method"} explained · FinModel AI` };
}

const SECTIONS = [
  ["whatItIs", "What it is"],
  ["whyItHelps", "Why it helps"],
  ["cons", "Cons"],
];

// Beginner explanation of one method. Text lives in lib/valuation/content.js.
export default function LearnPage({ params, searchParams }) {
  const m = METHOD_BY_ID[params.method];
  if (!m) notFound();
  const q = searchParams?.ticker ? `?ticker=${encodeURIComponent(searchParams.ticker)}` : "";
  return (
    <ValuationShell>
      <a className="val-back" href={`/valuation${q}`}>← All methods</a>
      <h1 className="account-title">{m.fullName}</h1>
      <p className="val-lead">{m.summary}</p>
      {SECTIONS.map(([key, title]) => (
        <section key={key} className="val-card">
          <h2 className="val-h3">{title}</h2>
          {key === "whatItIs"
            ? m.explanation[key].map((p, i) => <p key={i} className="val-para">{p}</p>)
            : <ul className="val-list">{m.explanation[key].map((p, i) => <li key={i}>{p}</li>)}</ul>}
        </section>
      ))}
      <div className="val-actions">
        <a className="panel-btn panel-btn--primary" href={`/valuation/use/${m.id}${q}`}>Use this method</a>
        <a className="panel-btn" href={`/valuation${q}`}>Back to methods</a>
      </div>
      <Disclaimer />
    </ValuationShell>
  );
}
