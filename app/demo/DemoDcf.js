"use client";

import ResultView from "../valuation/components/ResultView";
import ReportLinks from "./ReportLinks";

// The DCF result page with FinModel's starting assumptions, from the snapshot.
export default function DemoDcf({ about, part }) {
  return (
    <>
      <p className="muted demo-note">A DCF (discounted cash flow) guesses the cash a company will make in future years and works out what that cash is worth today. These guesses start from {about.name}&apos;s own history, with no AI. In the full version you can change every one of them.</p>
      <ResultView result={part.result} view={part.view} sourcesUsed={<ReportLinks about={about} />} />
    </>
  );
}
