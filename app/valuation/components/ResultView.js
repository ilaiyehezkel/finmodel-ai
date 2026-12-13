"use client";

import { motion } from "framer-motion";
import Disclaimer, { Sources } from "./Disclaimer";
import PeerStrip from "./PeerStrip";
import FitBadge from "./FitBadge";
import RangeHero, { GrowthHero, RangeBar } from "./RangeHero";
import { price } from "../../../lib/valuation/wording";
import { ledgerSections } from "../../../lib/valuation/ledger";
import { EASE, TweenText } from "../../components/motionKit";

function FitLine({ fit }) {
  if (!fit) return null;
  return <div className="result-fit"><FitBadge fit={fit} /><span>{fit.reason}</span></div>;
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
                <dt>{i.label}{i.note ? <span className="ledger-note">{i.note}</span> : null}</dt>
                <dd className="num"><TweenText text={i.value} /></dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

// The result of one method: fit, range hero, summary, actions, the
// assumption editor (if any), warnings, the inputs ledger, peers, sources.
export default function ResultView({ result, peers, actions, editor }) {
  if (!result) return editor || null;
  const kicker = <div className="result-kicker">{result.methodName} · {result.companyName} <span className="mono">({result.ticker})</span></div>;
  if (result.unavailable) {
    return (
      <article className="result">
        {kicker}
        <FitLine fit={result.fit} />
        <h2 className="result-headline">This method can&apos;t be calculated for {result.companyName} right now.</h2>
        <p className="result-summary">{result.reason}</p>
        {actions}
        {editor}
        <Disclaimer />
      </article>
    );
  }
  const isGrowth = result.kind === "growth";
  return (
    <article className="result">
      {kicker}
      <FitLine fit={result.fit} />
      {isGrowth ? <GrowthHero result={result} /> : <RangeHero low={result.low} base={result.base} high={result.high} current={result.price} fullLow={result.fullLow} fullHigh={result.fullHigh} />}
      <motion.p key={result.summary} className="result-summary" initial={{ opacity: 0.4 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, ease: EASE }}>
        {result.summary}
      </motion.p>
      {actions}
      {editor}

      {result.warnings?.length > 0 && (
        <div className="note-block" role="note">
          {result.warnings.map((w, i) => (
            <p key={i}><strong>{w.kind === "note" ? "Note" : "Heads up"}</strong> {w.text}{w.detail ? ` ${w.detail}` : ""}</p>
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

      <Ledger inputs={result.inputs} />

      {result.benchmark && result.method !== "reverse-dcf" && (
        <PeerStrip ticker={result.ticker} method={result.method} benchmark={result.benchmark} initialPeers={peers} />
      )}

      <Sources sources={result.sources} />
      <Disclaimer />
    </article>
  );
}
