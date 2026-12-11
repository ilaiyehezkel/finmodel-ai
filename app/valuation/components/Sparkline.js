"use client";

import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { EASE } from "../../components/motionKit";

// A 10-year sparkline: one thin line, a zero rule when values cross zero,
// and a hover readout of each year. Text stays in the text inks.
export default function Sparkline({ label, points, format }) {
  const [hover, setHover] = useState(null);
  const reduce = useReducedMotion();
  const pts = points.filter((p) => Number.isFinite(p.value));
  const W = 132, H = 36, P = 3;
  if (pts.length < 2) {
    return (
      <div className="spark">
        <div className="spark-label">{label}</div>
        <div className="spark-empty">Not enough history</div>
      </div>
    );
  }
  const vals = pts.map((p) => p.value);
  const lo = Math.min(0, ...vals) < 0 ? Math.min(...vals) : Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || Math.abs(hi) || 1;
  const x = (i) => P + (i / (pts.length - 1)) * (W - 2 * P);
  const y = (v) => H - P - ((v - lo) / span) * (H - 2 * P);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  const shown = hover ?? pts.length - 1;
  const crossesZero = lo < 0 && hi > 0;
  return (
    <div className="spark">
      <div className="spark-label">{label}</div>
      <div className="spark-row">
        <svg
          viewBox={`0 0 ${W} ${H}`} className="spark-svg" role="img"
          aria-label={`${label}, fiscal ${pts[0].year} to ${last.year}: ${format(pts[0].value)} to ${format(last.value)}`}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1));
            setHover(Math.max(0, Math.min(pts.length - 1, i)));
          }}
          onMouseLeave={() => setHover(null)}
        >
          {crossesZero && <line x1={0} x2={W} y1={y(0)} y2={y(0)} className="spark-zero" />}
          <motion.path d={d} className="spark-line" initial={reduce ? { opacity: 0 } : { pathLength: 0 }} animate={reduce ? { opacity: 1 } : { pathLength: 1 }} transition={{ duration: 0.6, delay: 0.2, ease: EASE }} />
          <circle cx={x(shown)} cy={y(pts[shown].value)} r="2.5" className="spark-dot" />
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="spark-cross" />}
        </svg>
        <div className="spark-value">
          <span className="num">{format(pts[shown].value)}</span>
          <span className="spark-year">FY{String(pts[shown].year).slice(-2)}</span>
        </div>
      </div>
    </div>
  );
}
