"use client";

import Disclaimer, { Sources } from "./Disclaimer";
import PeerList from "./PeerList";
import FitBadge from "./FitBadge";
import { price, signedPct } from "../../../lib/valuation/wording";

function RangeTable({ low, base, high, current }) {
  const change = (v) => (Number.isFinite(v) && current > 0 ? signedPct(v / current - 1) : "—");
  return (
    <table className="val-table">
      <thead><tr><th></th><th>Low</th><th>Base</th><th>High</th></tr></thead>
      <tbody>
        <tr><td>Estimated share price</td><td>{price(low)}</td><td>{price(base)}</td><td>{price(high)}</td></tr>
        <tr><td>Change from current price</td><td>{change(low)}</td><td>{change(base)}</td><td>{change(high)}</td></tr>
      </tbody>
    </table>
  );
}

// The result of one method: range, current price, change to each end,
// one-sentence summary, warnings, inputs, peers, sources and the disclaimer.
export default function ResultView({ result, peers, actions }) {
  if (!result) return null;
  if (result.unavailable) {
    return (
      <div className="val-card">
        <h3 className="val-h3">{result.methodName} can't be calculated for {result.companyName} right now</h3>
        {result.fit && <div className="val-fit-line"><FitBadge fit={result.fit} /> <span className="val-muted">{result.fit.reason}</span></div>}
        <p>{result.reason}</p>
        {actions}
        <Disclaimer />
      </div>
    );
  }
  const isGrowth = result.kind === "growth";
  return (
    <div className="val-card val-result">
      <div className="val-result-head">
        <div>
          <div className="val-muted">{result.methodName} · {result.companyName} ({result.ticker})</div>
          {result.fit && <div className="val-fit-line"><FitBadge fit={result.fit} /> <span className="val-muted">{result.fit.reason}</span></div>}
          {!isGrowth && <div className="val-range">{price(result.low)} – {price(result.high)}</div>}
          {isGrowth && <div className="val-range">{result.inputs[0].value} a year</div>}
        </div>
        <div className="val-price">
          <div className="val-muted">Current price</div>
          <div className="val-price-num">{price(result.price)}</div>
          {result.position && <div className={`val-pos val-pos--${result.position}`}>{result.position} the range</div>}
        </div>
      </div>

      <p className="val-summary">{result.summary}</p>
      {!isGrowth && <RangeTable low={result.low} base={result.base} high={result.high} current={result.price} />}

      {result.warnings?.length > 0 && (
        <div className="val-warn" role="note">
          {result.warnings.map((w, i) => (
            <p key={i}><strong>{w.kind === "note" ? "Note:" : "Heads up:"}</strong> {w.text}{w.detail ? ` ${w.detail}` : ""}</p>
          ))}
        </div>
      )}
      {result.alternative && (
        <div className="val-alt">
          <h4>{result.alternative.label}</h4>
          <p className="val-muted">{result.alternative.explanation}</p>
          <RangeTable low={result.alternative.low} base={result.alternative.base} high={result.alternative.high} current={result.price} />
        </div>
      )}

      <h4 className="val-h4">Inputs used</h4>
      <table className="val-table val-table--inputs">
        <tbody>
          {result.inputs.map((i) => (
            <tr key={i.label}><td>{i.label}{i.note ? <div className="val-field-note">{i.note}</div> : null}</td><td>{i.value}</td></tr>
          ))}
        </tbody>
      </table>

      {result.benchmark && result.method !== "reverse-dcf" && (
        <PeerList ticker={result.ticker} method={result.method} benchmark={result.benchmark} initialPeers={peers} />
      )}

      {actions}
      <Sources sources={result.sources} />
      <Disclaimer />
    </div>
  );
}
