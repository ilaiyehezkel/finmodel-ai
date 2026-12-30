"use client";

import { useMemo } from "react";
import { motion } from "framer-motion";
import Disclaimer, { Sources } from "./Disclaimer";
import PeerStrip from "./PeerStrip";
import FitBadge from "./FitBadge";
import RangeHero, { GrowthHero, RangeBar } from "./RangeHero";
import { price } from "../../../lib/valuation/wording";
import { ledgerSections } from "../../../lib/valuation/ledger";
import { EASE, TweenText } from "../../components/motionKit";
import { keyStats } from "../../../lib/valuation/grades";
import { impliedGrowth10, impliedGrowthLine, impliedGrowthTip, meaningSentences, sensitivityGrid } from "../../../lib/valuation/meaning";
import { MetricStrip, InfoTip, Tabs, Glossed } from "./report";
import { priceGapSentence, farFutureSentence, ownedStockSentence } from "../../../lib/valuation/compute";
import MethodCompare from "./MethodCompare";

function FitLine({ fit }) {
  if (!fit) return null;
  return <div className="result-fit"><FitBadge fit={fit} /><span>{fit.reason}</span></div>;
}

// Red flags (lib/valuation/checks.js): shown above the range, before anyone
// reads the number, saying what looks unusual and why.
export function FlagBlock({ flags }) {
  if (!flags?.length) return null;
  return (
    <div className="note-block flag-block" role="note" aria-label="Check this result">
      <strong>Check this result</strong>
      {flags.map((f) => <p key={f.code}>{f.message}</p>)}
    </div>
  );
}

// Inputs as a ledger: one block per section, label left, value right.
export function Ledger({ inputs }) {
  return (
    <section className="ledger">
      {ledgerSections(inputs).map((s) => (
        <div key={s.title} className="ledger-section">
          <h3 className="section-label">{s.title}</h3>
          <dl className="ledger-rows">
            {s.rows.map((i) => (
              <div key={i.label} className="ledger-row">
                <dt>{i.label}{i.note ? <span className="ledger-note">{i.note}{i.url ? <> <a className="text-link" href={i.url} target="_blank" rel="noopener noreferrer">SEC filing</a></> : null}</span> : null}</dt>
                <dd className="num"><TweenText text={i.value} /></dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

// The result of one method. The top (fit, range hero) is unchanged; below
// it, plain-language meaning, the key stats strip and the growth the price
// implies, then tabs: Summary (default), Assumptions, Sensitivity, Sources.
//
// `view`: { implied: { line, tip }, stats, compare, gap } worked out beforehand,
// for the public demo, which shows a saved snapshot and has no `company`.
export default function ResultView({ result, company, actions, editor, sourcesUsed, view = null }) {
  const implied = useMemo(() => {
    if (view) return view.implied;
    const g = company ? impliedGrowth10(company) : null;
    return g && { line: impliedGrowthLine(g), tip: impliedGrowthTip(g) };
  }, [company, view]);
  const stats = useMemo(() => (view ? view.stats : company ? keyStats(company) : null), [company, view]);
  if (!result) return editor || null;
  const kicker = <div className="result-kicker">{result.methodName} · {result.companyName} <span className="mono">({result.ticker})</span></div>;
  if (result.unavailable) {
    return (
      <article className="result">
        {kicker}
        <FitLine fit={result.fit} />
        <h2 className="result-headline">This method can&apos;t be calculated for {result.companyName} right now.</h2>
        <p className="result-summary">{result.reason}</p>
        <MethodCompare company={company} result={result} comparison={view?.compare} />
        {actions}
        {editor}
        <Disclaimer />
      </article>
    );
  }
  const isGrowth = result.kind === "growth";
  const meaning = meaningSentences(result);
  const grid = sensitivityGrid(result);
  const used = new Set(); // each finance term gets its tooltip once per page
  // A DCF base under half the price or over double it: the growth the
  // price implies, with this DCF's own assumptions, right under the range.
  const gap = view ? view.gap : priceGapSentence(result.extra?.priceGap);
  // Over 75% of a DCF from after the forecast years: one plain line, with
  // the base at a discount rate 1 point lower and higher.
  const far = farFutureSentence(result.extra);
  const notCounted = ownedStockSentence(result.extra?.ownedStock);
  const tabs = [
    { id: "summary", label: "Summary", content: <SummaryTab result={result} used={used} /> },
    { id: "assumptions", label: "Assumptions", content: <>{editor}<Ledger inputs={result.inputs} /></> },
    { id: "sensitivity", label: "Sensitivity", content: <SensitivityTab result={result} grid={grid} /> },
    { id: "sources", label: "Sources", content: <><Sources sources={result.sources} />{sourcesUsed}</> },
  ];
  return (
    <article className="result">
      {kicker}
      <FitLine fit={result.fit} />
      <FlagBlock flags={result.flags} />
      {isGrowth ? <GrowthHero result={result} /> : <RangeHero low={result.low} base={result.base} high={result.high} current={result.price} fullLow={result.fullLow} fullHigh={result.fullHigh} />}
      {result.extra?.reviewedNote && <p className="note-block" role="note">{result.extra.reviewedNote}</p>}
      {result.extra?.pageNotes?.map((n) => <p key={n} className="note-block" role="note">{n}</p>)}
      {notCounted && <p className="rpt-implied">{notCounted}</p>}
      {far && <p className="rpt-implied rpt-far"><Glossed text={far} used={used} /></p>}
      {gap && <p className="rpt-implied rpt-gap"><Glossed text={gap} used={used} /></p>}

      <section className="rpt-meaning" aria-label="What this means">
        <h2 className="section-label">What this means</h2>
        {meaning.map((t) => (
          <motion.p key={t} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, ease: EASE }}><Glossed text={t} used={used} /></motion.p>
        ))}
        {implied && result.method !== "reverse-dcf" && !gap && (
          <p className="rpt-implied rpt-implied--tip">
            <span><Glossed text={implied.line} used={used} /></span>
            <InfoTip text={implied.tip} label="What the implied growth means" />
          </p>
        )}
      </section>

      <MethodCompare company={company} result={result} comparison={view?.compare} />

      {stats && <MetricStrip title="Key stats" tiles={stats} legendNote="Only the debt tile is about the business itself, so it's the only one coloured. Numbers based on the share price are never coloured." />}

      {actions}

      <Tabs tabs={tabs} label="Result details" />
      <Disclaimer />
    </article>
  );
}

function SummaryTab({ result, used }) {
  return (
    <>
      <MainInputs inputs={result.inputs} />
      {result.warnings?.length > 0 && (
        <div className="note-block" role="note">
          {result.warnings.map((w, i) => (
            <p key={i}><strong>{w.kind === "note" ? "Note" : "Worth knowing"}</strong> <Glossed text={`${w.text}${w.detail ? ` ${w.detail}` : ""}`} used={used} /></p>
          ))}
        </div>
      )}
      {result.alternative && (
        <section className="alt-block">
          <h3 className="section-label">{result.alternative.label}</h3>
          <p className="muted">{result.alternative.explanation}</p>
          <div className="alt-figs num">{price(result.alternative.low)} · <strong>{price(result.alternative.base)}</strong> · {price(result.alternative.high)}</div>
          <RangeBar low={result.alternative.low} base={result.alternative.base} high={result.alternative.high} current={result.price} compact />
        </section>
      )}
      {result.benchmark && result.method !== "reverse-dcf" && (
        <PeerStrip ticker={result.ticker} benchmark={result.benchmark} />
      )}
      <p className="muted">Every input is in the Assumptions tab. To see how the range moves when the main rates change, open Sensitivity.</p>
    </>
  );
}

// The first few inputs, as a short list; the rest are in Assumptions.
function MainInputs({ inputs = [] }) {
  const rows = inputs.filter((i) => i.value && i.value !== "—").slice(0, 5);
  if (!rows.length) return null;
  return (
    <section className="ledger">
      <div className="ledger-section">
        <h3 className="section-label">Main inputs</h3>
        <dl className="ledger-rows">
          {rows.map((i) => <div key={i.label} className="ledger-row"><dt>{i.label}</dt><dd className="num">{i.value}</dd></div>)}
        </dl>
      </div>
    </section>
  );
}

function SensitivityTab({ result, grid }) {
  const hasBand = Number.isFinite(result.fullLow) && Number.isFinite(result.fullHigh);
  const rangeNote = result.inputs?.find((i) => /^(Low and high|Similar companies' .*low \/ middle \/ high)/.test(i.label));
  return (
    <>
      {grid ? (
        <>
          <p className="muted">The value of one share for each pair of rates. The middle cell is the main estimate. The low and high of the range leave out the most extreme quarter of cells at each end. The full range below runs from the lowest cell to the highest.</p>
          <div className="table-scroll">
            <table className="sens-grid">
              <caption className="sr-only">{grid.rowLabel} down the side, {grid.colLabel} across the top</caption>
              <thead>
                <tr><th scope="col"><span className="muted">{grid.rowLabel} ↓ · {grid.colLabel} →</span></th>{grid.cols.map((c) => <th key={c} scope="col" className="num">{c}</th>)}</tr>
              </thead>
              <tbody>
                {grid.rows.map((r, i) => (
                  <tr key={r}>
                    <th scope="row" className="num">{r}</th>
                    {grid.cells[i].map((v, j) => (
                      <td key={j} className={`num ${i === Math.floor(grid.rows.length / 2) && j === Math.floor(grid.cols.length / 2) ? "is-base" : ""}`}>{v === null ? <span className="muted" title="The discount rate is too close to the growth rate for this pair, so there is no value">n/a</span> : price(v)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="muted">{result.kind === "growth" ? "This method works out a growth rate, so it has no grid of values." : "This method has no grid of scenarios. Its range comes from the prices of similar companies."}{rangeNote ? ` ${rangeNote.label}: ${rangeNote.value}.` : ""}</p>
      )}
      {hasBand && (
        <section className="alt-block">
          <h3 className="section-label">Full range of scenarios</h3>
          <div className="alt-figs num">{price(result.fullLow)} to {price(result.fullHigh)}</div>
          <RangeBar low={result.fullLow} base={result.base} high={result.fullHigh} current={result.price} compact />
        </section>
      )}
    </>
  );
}
