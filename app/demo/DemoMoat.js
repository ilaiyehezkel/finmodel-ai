"use client";

import { MOAT_NOTE } from "../../lib/valuation/moatContent";
import { headlineFacts, GOODWILL_EXPLAINED } from "../../lib/valuation/moat";
import Disclaimer from "../valuation/components/Disclaimer";
import { MetricStrip, Tabs, Glossed } from "../valuation/components/report";
import { Advantages, NoSign, Numbers, TypeDetails, EvidenceMeta, fmtDate } from "../valuation/moat/MoatSections";
import ReportLinks from "./ReportLinks";

// The Moat page from the snapshot, without the user's own view.
export default function DemoMoat({ about, part }) {
  const { numbers: n, evidence: ev, tiles } = part;
  const used = new Set(); // each finance term gets its tooltip once per page
  const missing = <p className="muted">The quotes from {about.name}&apos;s yearly reports aren&apos;t in the demo.</p>;
  return (
    <>
      <p className="muted demo-note"><Glossed text={MOAT_NOTE} used={used} /></p>
      {ev ? <Advantages evidence={ev} loaded name={about.name} pendingNote={false} /> : <section className="plan-card">{missing}</section>}

      <section className="moat-backup" aria-labelledby="moat-numbers-title">
        <h2 id="moat-numbers-title" className="section-label">Do the numbers back it up?</h2>
        <p className="muted">A lasting advantage usually shows up in the numbers: profits well above what the money costs, and margins that hold steady for years.</p>
        <ul className="rpt-facts">{headlineFacts(n).map((f) => <li key={f}><Glossed text={`${f}.`} used={used} /></li>)}</ul>
        {!n.isFinancial && <p className="muted moat-gw-explain"><Glossed text={`${GOODWILL_EXPLAINED.with} ${GOODWILL_EXPLAINED.without}`} used={used} /></p>}
        <MetricStrip title="Business numbers" tiles={tiles} />
      </section>

      {part.pageNotes?.map((n) => <p key={n} className="note-block" role="note">{n}</p>)}

      {ev && <NoSign evidence={ev} />}

      <Tabs label="Moat details" tabs={[
        { id: "evidence", label: "All quotes", content: ev ? <TypeDetails evidence={ev} /> : missing },
        { id: "details", label: "Details", content: <Numbers n={n} /> },
        { id: "sources", label: "Sources", content: (
          <>
            {ev ? <EvidenceMeta evidence={ev} /> : missing}
            {ev?.filings?.length > 0 && (
              <ul className="moat-lines">{ev.filings.map((f) => <li key={f.accession}><a className="text-link" href={f.url} target="_blank" rel="noopener noreferrer">Yearly report (10-K) for {f.fiscalYear}, filed {fmtDate(f.filed)} ↗</a></li>)}</ul>
            )}
            <ReportLinks about={about} />
            <p className="muted">The numbers come from the financial statements the company files with the SEC. What the money costs is an industry estimate by Aswath Damodaran, a finance professor at NYU (January 2026).</p>
          </>
        ) },
      ]} />
      <Disclaimer />
    </>
  );
}
