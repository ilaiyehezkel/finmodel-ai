"use client";

import { GROUPS, trackScore } from "../../lib/valuation/promises";
import Disclaimer from "../valuation/components/Disclaimer";
import { MetricStrip, Tabs } from "../valuation/components/report";
import CapitalBody from "../valuation/management/CapitalBody";
import { ScoreCard, KeyLists, Overview, Timeline, TrackerSources } from "../valuation/management/ManagementSections";
import ReportLinks from "./ReportLinks";

// The Management page from the snapshot, without the user's view and notes.
export default function DemoManagement({ about, part }) {
  const { tracker: result, capital, tiles } = part;
  const missing = <p className="muted">What {about.name}&apos;s leaders promised isn&apos;t in the demo.</p>;
  // Without a score, the business numbers and how it spends its cash come
  // first, and the promises after them.
  const scored = !!result && trackScore(result.promises, { asOf: result.asOf }).enough;
  const card = result ? <ScoreCard result={result} /> : <section className="plan-card">{missing}</section>;
  const cash = { id: "capital", label: "Cash and insiders", content: capital ? (
    <section className="mt-capital" aria-labelledby="capital-title">
      <h2 id="capital-title" className="mt-section-title">How it spends its cash, and insider trades</h2>
      <CapitalBody r={capital} saved={false} />
    </section>
  ) : <p className="muted">How {about.name} spends its cash isn&apos;t in the demo.</p> };
  return (
    <>
      <p className="muted demo-note">What {about.name}&apos;s leaders said they would do{result ? ` over the last ${result.years === 10 ? "ten" : "five"} years` : ""}, and whether they did it. Open any promise to see the quote and the report it came from.</p>
      {scored && card}
      <MetricStrip title="Management numbers" tiles={scored ? tiles : tiles.filter((t) => t.id !== "score")} />
      {!scored && card}
      <Tabs label="Management details" tabs={[
        !scored && cash,
        { id: "promises", label: "Promises", content: result ? Object.keys(GROUPS).map((g) => <KeyLists key={g} group={g} promises={result.promises} />) : missing },
        result && { id: "all", label: `All ${result.promises.length} promises`, content: <Timeline result={result} /> },
        result && { id: "details", label: "Score details", content: <Overview result={result} howTo={false} /> },
        scored && cash,
        { id: "sources", label: "Sources", content: (
          <>
            {result ? <TrackerSources result={result} ticker={about.ticker} howTo={false} /> : missing}
            <ReportLinks about={about} />
          </>
        ) },
      ]} />
      <Disclaimer />
    </>
  );
}
