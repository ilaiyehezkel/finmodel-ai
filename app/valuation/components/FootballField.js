"use client";

import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { EASE } from "../../components/motionKit";
import { price as fmtPrice } from "../../../lib/valuation/wording";
import { FIT_DISPLAY } from "../../../lib/valuation/content";
import { FitGlyph } from "./FitBadge";

// Football field chart: one horizontal bar per method (low to high), a tick
// at the base estimate, and a vertical line at the current price. A single
// series, so identity comes from the row labels rather than color; a table
// with the same numbers sits under the chart. Bars draw in one by one and
// the price line is drawn last. Bars are a neutral grey so nothing reads as
// good or bad; periwinkle marks only the current price. Each row carries its fit
// marker (filled / half / slashed dot) and label, never color alone.

// Colors come from the surface (CSS classes ff-*), so the chart reads on
// the charcoal product surface: grey bars, light base tick, periwinkle price.

function niceTicks(lo, hi, count = 5) {
  const span = hi - lo || 1;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const start = Math.ceil(lo / step) * step;
  const ticks = [];
  for (let v = start; v <= hi + 1e-9; v += step) ticks.push(v);
  return ticks;
}

export default function FootballField({ results, currentPrice }) {
  const [hover, setHover] = useState(null);
  const reduce = useReducedMotion();
  const rows = results.filter((r) => Number.isFinite(r.low) && Number.isFinite(r.high));
  if (!rows.length) return null;

  const hasFull = (r) => Number.isFinite(r.fullLow) && Number.isFinite(r.fullHigh) && (r.fullLow < r.low || r.fullHigh > r.high);
  const anyFull = rows.some(hasFull);
  const values = rows.flatMap((r) => (hasFull(r) ? [r.low, r.high, r.fullLow, r.fullHigh] : [r.low, r.high])).concat(Number.isFinite(currentPrice) ? [currentPrice] : []);
  const pad = (Math.max(...values) - Math.min(...values)) * 0.08 || Math.max(...values) * 0.1 || 1;
  const lo = Math.max(0, Math.min(...values) - pad);
  const hi = Math.max(...values) + pad;
  const W = 720, LABEL = 150, RIGHT = 24, TOP = 28, ROW = 44, AXIS = 28;
  const H = TOP + rows.length * ROW + AXIS;
  const x = (v) => LABEL + ((v - lo) / (hi - lo)) * (W - LABEL - RIGHT);
  const ticks = niceTicks(lo, hi);

  return (
    <div className="val-chart">
      <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={TOP - 6} y2={H - AXIS} className="ff-grid" strokeWidth="1" />
            <text x={x(t)} y={H - 8} className="ff-muted" fontSize="11" textAnchor="middle" fontFamily="var(--mono)">{fmtPrice(t).replace(/\.00$/, "")}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = TOP + i * ROW + ROW / 2;
          const x1 = x(r.low), x2 = x(r.high);
          return (
            <g key={r.method} onMouseEnter={() => setHover({ r, i })} onMouseLeave={() => setHover(null)}>
              <rect x={0} y={y - ROW / 2} width={W} height={ROW} fill="transparent" />
              <text x={6} y={r.fit ? y - 3 : y + 4} className="ff-label" fontSize="12.5">{r.methodName}</text>
              {r.fit && (
                <g>
                  <g className="ff-muted"><FitGlyph label={r.fit.label} cx={11} cy={y + 9} r={3.6} /></g>
                  <text x={20} y={y + 12.5} className="ff-muted" fontSize="10.5">{FIT_DISPLAY[r.fit.label].text}</text>
                </g>
              )}
              {hasFull(r) && (
                <motion.rect
                  x={x(r.fullLow)} y={y - 4} width={Math.max(x(r.fullHigh) - x(r.fullLow), 3)} height={6} rx="3" className="ff-full"
                  initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, delay: i * 0.12 }}
                >
                  <title>Full range of scenarios {fmtPrice(r.fullLow)}–{fmtPrice(r.fullHigh)}</title>
                </motion.rect>
              )}
              <motion.rect
                x={x1} y={y - 7} width={Math.max(x2 - x1, 3)} height={12} rx="6" className="ff-bar"
                style={{ originX: 0, transformBox: "fill-box" }}
                initial={{ scaleX: 0, opacity: 0 }}
                animate={{ scaleX: 1, opacity: hover && hover.i !== i ? 0.55 : 1 }}
                transition={{ duration: 0.4, delay: i * 0.12, ease: EASE }}
              />
              {Number.isFinite(r.base) && (
                <motion.line
                  x1={x(r.base)} x2={x(r.base)} y1={y - 10} y2={y + 10} className="ff-base" strokeWidth="2" strokeLinecap="round"
                  initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2, delay: i * 0.12 + 0.3 }}
                />
              )}
            </g>
          );
        })}
        {Number.isFinite(currentPrice) && (
          <g>
            <motion.line
              x1={x(currentPrice)} x2={x(currentPrice)} y1={TOP - 10} y2={H - AXIS} className="ff-price" strokeWidth="2" strokeDasharray="4 3"
              initial={reduce ? { opacity: 0 } : { y2: TOP - 10, opacity: 0 }} animate={{ y2: H - AXIS, opacity: 1 }}
              transition={{ duration: 0.4, delay: rows.length * 0.12 + 0.2, ease: EASE }}
            />
            <motion.text
              x={x(currentPrice)} y={TOP - 14} className="ff-price-text" fontSize="11.5" fontWeight="500"
              textAnchor={x(currentPrice) > W - 90 ? "end" : x(currentPrice) < LABEL + 90 ? "start" : "middle"}
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, delay: rows.length * 0.12 + 0.4 }}
            >
              Closing price {fmtPrice(currentPrice)}
            </motion.text>
          </g>
        )}
      </svg>
      {hover && (
        <div className="val-tooltip" style={{ left: `${(x(hover.r.high) / W) * 100}%`, top: TOP + hover.i * ROW }}>
          <strong>{hover.r.methodName}</strong>
          <div>Low {fmtPrice(hover.r.low)} · Base {fmtPrice(hover.r.base)} · High {fmtPrice(hover.r.high)}</div>
          {hasFull(hover.r) && <div>Full range of scenarios {fmtPrice(hover.r.fullLow)}–{fmtPrice(hover.r.fullHigh)}</div>}
          {hover.r.fit && <div>{FIT_DISPLAY[hover.r.fit.label].text}: {hover.r.fit.reason}</div>}
        </div>
      )}
      <table className="sr-only">
        <caption>Estimated share price range for each method{Number.isFinite(currentPrice) ? `; closing price ${fmtPrice(currentPrice)}` : ""}</caption>
        <thead><tr><th scope="col">Method</th><th scope="col">Low</th><th scope="col">Base</th><th scope="col">High</th><th scope="col">Full range of scenarios</th><th scope="col">Fit</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.methodName}>
              <th scope="row">{r.methodName}</th>
              <td>{fmtPrice(r.low)}</td><td>{fmtPrice(r.base)}</td><td>{fmtPrice(r.high)}</td>
              <td>{hasFull(r) ? `${fmtPrice(r.fullLow)} to ${fmtPrice(r.fullHigh)}` : "—"}</td>
              <td>{r.fit ? `${FIT_DISPLAY[r.fit.label].text}: ${r.fit.reason}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="chart-key">Bars run from the low to the high estimate; the light tick marks the base estimate; the dashed blue line is the previous trading day&apos;s closing price.{anyFull ? " For methods with a sensitivity grid, the bar runs from the 25th to the 75th percentile of the scenarios, and the faint thinner band behind it is the full range of scenarios (lowest to highest)." : ""} Under each method: how well it suits this company&apos;s numbers (filled dot: best fit, half-filled: use with caution, slashed: doesn&apos;t fit).</p>
    </div>
  );
}
