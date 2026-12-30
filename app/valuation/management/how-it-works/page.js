import ValuationShell from "../../components/ValuationShell";
import Disclaimer from "../../components/Disclaimer";
import { TRACKER_EXPLAINER } from "../../../../lib/valuation/promiseContent";
import { PROMISES_RECHECK, RECHECK_TEXT } from "../../../../lib/valuation/promisesRecheck";

export const metadata = { title: "How the management promise tracker works · FinModel AI" };
export const dynamic = "force-dynamic";

// Plain-English explanation of the promise tracker and its limits. Text
// lives in lib/valuation/promiseContent.js (scanned by the wording tests).
export default function HowItWorksPage({ searchParams }) {
  const q = searchParams?.ticker ? `?ticker=${encodeURIComponent(searchParams.ticker)}` : "";
  return (
    <ValuationShell surface="editorial">
      <header className="method-head learn-hero">
        <a className="back-link" href={`/valuation/management${q}`}>← Management promise tracker</a>
        <div className="hero">
          <div>
            <div className="eyebrow">Explanation</div>
            <h1 className="display display--md" style={{ marginTop: 16 }}>How the promise tracker works</h1>
          </div>
          <p className="lead">{TRACKER_EXPLAINER.lead}</p>
          {PROMISES_RECHECK && <p>{RECHECK_TEXT} Until then the scores and promises aren't shown, and the tracker can't be run.</p>}
        </div>
      </header>
      <div className="learn-body">
        {TRACKER_EXPLAINER.sections.map((s, i) => (
          <section key={s.title} id={s.id} className="learn-section">
            <div className="learn-n counter">{String(i + 1).padStart(2, "0")} / {String(TRACKER_EXPLAINER.sections.length).padStart(2, "0")}</div>
            <div className="learn-text">
              <h2 className="section-title">{s.title}</h2>
              {s.paras?.map((p, j) => <p key={j} className="learn-para">{p}</p>)}
              {s.list && <ul className="learn-list">{s.list.map((p, j) => <li key={j}>{p}</li>)}</ul>}
            </div>
          </section>
        ))}
      </div>
      <div className="action-bar">
        <a className="btn btn--primary" href={`/valuation/management${q}`}>Open the tracker</a>
        <a className="btn" href={`/valuation${q}`}>Back to methods</a>
      </div>
      <Disclaimer />
    </ValuationShell>
  );
}
