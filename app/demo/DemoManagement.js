"use client";

import { GROUPS } from "../../lib/valuation/promises";
import Disclaimer from "../valuation/components/Disclaimer";
import { MetricStrip, Tabs } from "../valuation/components/report";
import CapitalBody from "../valuation/management/CapitalBody";
import { ScoreCard, KeyLists, Overview, Timeline, TrackerSources, ScoreHidden } from "../valuation/management/ManagementSections";
import ReportLinks from "./ReportLinks";

// The Management page from the snapshot, without the user's view and notes.
export default function DemoManagement({ about, part }) {
  const { tracker: result, capital, tiles } = part;
  const missing = <p className="muted">What {about.name}&apos;s leaders promised isn&apos;t in the demo.</p>;
  // The demo shows no promise score: the card counts the results instead.
  const card = result ? <ScoreCard result={result} /> : <section className="plan-card">{missing}</section>;
  const cash = { id: "capital", label: "Cash and insiders", content: capital ? (
    <section className="mt-capital" aria-labelledby="capital-title">
      <h2 id="capital-title" className="mt-section-title">How it spends its cash, and insider trades</h2>
      <CapitalBody r={capital} saved={false} />
    </section>
  ) : <p className="muted">How {about.name} spends its cash isn&apos;t in the demo.</p> };
  return (
    <ScoreHidden.Provider value>
      <p className="muted demo-note">What {about.name}&apos;s leaders said they would do{result ? ` over the last ${result.years === 10 ? "ten" : "five"} years` : ""}, and whether they did it. Open any promise to see the quote and the report it came from.</p>
      {card}
      <MetricStrip title="Management numbers" tiles={tiles.filter((t) => t.id !== "score")} />
      <Tabs label="Management details" tabs={[
        { id: "promises", label: "Promises", content: result ? Object.keys(GROUPS).map((g) => <KeyLists key={g} group={g} promises={result.promises} />) : missing },
        result && { id: "all", label: `All ${result.promises.length} promises`, content: <Timeline result={result} /> },
        result && { id: "details", label: "Promise details", content: <Overview result={result} howTo={false} /> },
        cash,
        { id: "sources", label: "Sources", content: (
          <>
            {result ? <TrackerSources result={result} ticker={about.ticker} howTo={false} /> : missing}
            <ReportLinks about={about} />
          </>
        ) },
      ]} />
      <Disclaimer />
    </ScoreHidden.Provider>
  );
}
