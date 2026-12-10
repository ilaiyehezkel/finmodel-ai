"use client";

import { useState } from "react";
import { price as fmtPrice } from "../../../lib/valuation/wording";
import { FIT_DISPLAY } from "../../../lib/valuation/content";

// Football field chart: one horizontal bar per method (low to high), a tick
// at the base estimate, and a vertical line at the current price. A single
// series, so identity comes from the row labels rather than color; a table
// with the same numbers sits under the chart.

const BAR = "#13a594";      // app teal, stepped to pass the dark-surface lightness band
const SURFACE = "#151a21";
const INK = "#e6e9ed";
const MUTED = "#8a94a3";
const GRID = "#262d38";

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
  const rows = results.filter((r) => Number.isFinite(r.low) && Number.isFinite(r.high));
  if (!rows.length) return null;

  const values = rows.flatMap((r) => [r.low, r.high]).concat(Number.isFinite(currentPrice) ? [currentPrice] : []);
  const pad = (Math.max(...values) - Math.min(...values)) * 0.08 || Math.max(...values) * 0.1 || 1;
  const lo = Math.max(0, Math.min(...values) - pad);
  const hi = Math.max(...values) + pad;
  const W = 720, LABEL = 150, RIGHT = 24, TOP = 28, ROW = 44, AXIS = 28;
  const H = TOP + rows.length * ROW + AXIS;
  const x = (v) => LABEL + ((v - lo) / (hi - lo)) * (W - LABEL - RIGHT);
  const ticks = niceTicks(lo, hi);

  return (
    <div className="val-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Estimated share price range for each method, with the current price">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={TOP - 6} y2={H - AXIS} stroke={GRID} strokeWidth="1" />
            <text x={x(t)} y={H - 8} fill={MUTED} fontSize="11" textAnchor="middle">{fmtPrice(t).replace(/\.00$/, "")}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = TOP + i * ROW + ROW / 2;
          const x1 = x(r.low), x2 = x(r.high);
          return (
            <g key={r.method} onMouseEnter={() => setHover({ r, i })} onMouseLeave={() => setHover(null)}>
              <rect x={0} y={y - ROW / 2} width={W} height={ROW} fill="transparent" />
              <text x={LABEL - 12} y={r.fit ? y - 2 : y + 4} fill={INK} fontSize="12" textAnchor="end">{r.methodName}</text>
              {r.fit && (
                <text x={LABEL - 12} y={y + 12} fill={MUTED} fontSize="10" textAnchor="end">
                  {FIT_DISPLAY[r.fit.label].symbol} {FIT_DISPLAY[r.fit.label].text}
                </text>
              )}
              <rect x={x1} y={y - 7} width={Math.max(x2 - x1, 3)} height={14} rx="4" fill={BAR} opacity={hover && hover.i !== i ? 0.55 : 1} />
              {Number.isFinite(r.base) && (
                <line x1={x(r.base)} x2={x(r.base)} y1={y - 10} y2={y + 10} stroke={INK} strokeWidth="2" style={{ paintOrder: "stroke" }} />
              )}
            </g>
          );
        })}
        {Number.isFinite(currentPrice) && (
          <g>
            <line x1={x(currentPrice)} x2={x(currentPrice)} y1={TOP - 10} y2={H - AXIS} stroke={INK} strokeWidth="2" strokeDasharray="4 3" />
            <text x={x(currentPrice)} y={TOP - 14} fill={INK} fontSize="11" fontWeight="600"
              textAnchor={x(currentPrice) > W - 90 ? "end" : x(currentPrice) < LABEL + 90 ? "start" : "middle"}>
              Current price {fmtPrice(currentPrice)}
            </text>
          </g>
        )}
      </svg>
      {hover && (
        <div className="val-tooltip" style={{ left: `${(x(hover.r.high) / W) * 100}%`, top: TOP + hover.i * ROW, background: SURFACE }}>
          <strong>{hover.r.methodName}</strong>
          <div>Low {fmtPrice(hover.r.low)} · Base {fmtPrice(hover.r.base)} · High {fmtPrice(hover.r.high)}</div>
          {hover.r.fit && <div>{FIT_DISPLAY[hover.r.fit.label].text}</div>}
        </div>
      )}
      <p className="val-muted val-chart-key">Bars run from the low to the high estimate; the white tick marks the base estimate; the dashed line is the current price. Under each method: how well it suits this company's numbers.</p>
    </div>
  );
}
