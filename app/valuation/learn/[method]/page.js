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
    <ValuationShell surface="editorial">
      <header className="method-head learn-hero">
        <a className="back-link" href={`/valuation${q}`}>← All methods</a>
        <div className="hero">
          <div>
            <div className="eyebrow">Explanation</div>
            <h1 className="display display--md" style={{ marginTop: 16 }}>{m.fullName}</h1>
          </div>
          <p className="lead">{m.summary}</p>
        </div>
      </header>
      <div className="learn-body">
        {SECTIONS.map(([key, title], i) => (
          <section key={key} className="learn-section">
            <div className="learn-n counter">{String(i + 1).padStart(2, "0")} / {String(SECTIONS.length).padStart(2, "0")}</div>
            <div className="learn-text">
              <h2 className="section-title">{title}</h2>
              {key === "whatItIs"
                ? m.explanation[key].map((p, j) => <p key={j} className="learn-para">{p}</p>)
                : <ul className="learn-list">{m.explanation[key].map((p, j) => <li key={j}>{p}</li>)}</ul>}
            </div>
          </section>
        ))}
      </div>
      <div className="action-bar">
        <a className="btn btn--primary" href={`/valuation/use/${m.id}${q}`}>Use this method</a>
        <a className="btn" href={`/valuation${q}`}>Back to methods</a>
      </div>
      <Disclaimer />
    </ValuationShell>
  );
}
