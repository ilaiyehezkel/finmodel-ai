"use client";

import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AnimatedNumber, EASE } from "../motionKit";
import { FitGlyph } from "../../valuation/components/FitBadge";
import SHOWCASE from "./showcase.json";

// Home page visuals built from real data: SHOWCASE is a dated snapshot
// (scripts/build-showcase.mjs) of one company's football field and DCF,
// from SEC filings with FinModel's history-based assumptions. Each preview
// takes { active, cycle, still } from usePreviewLoop: `cycle` restarts the
// animation; `still` shows the finished frame without movement.

export { SHOWCASE };
// Editorial surface colors (see app/globals.css :root).
const NAVY = "#2F4FA8";
const BAR = "#8F8A80";
const INK = "#1B1B1B";
const MUTED = "#55524C";
const RULE = "#E4E1DA";

const usd = (v) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const dateText = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const co = SHOWCASE.company;

export const SHOWCASE_CAPTION = `${co.name} (${co.ticker}) · SEC financials through ${dateText(SHOWCASE.financialsThrough)} · price as of ${dateText(SHOWCASE.priceTime)}`;

function niceTicks(lo, hi, count = 4) {
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

// ── Valuation: the company's football field, drawing in row by row ──

// Ticker tape: scrolls while the preview is playing, still otherwise.
function PreviewTape({ items = [], active }) {
  const list = items.map((t) => `${t.ticker}${Number.isFinite(t.price) ? ` ${t.price.toFixed(2)}` : ""}`);
  return (
    <div className="pv-tape">
      <motion.div
        className="pv-tape-track"
        animate={active ? { x: ["0%", "-50%"] } : { x: "0%" }}
        transition={active ? { duration: 40, ease: "linear", repeat: Infinity } : { duration: 0.3 }}
      >
        {[...list, ...list].map((t, i) => <span key={i} className="pv-tape-item">{t}</span>)}
      </motion.div>
    </div>
  );
}

export function ValuationPreview({ cycle, still, active, tape }) {
  const reduce = useReducedMotion();
  const rows = SHOWCASE.field;
  const price = SHOWCASE.price;
  const values = rows.flatMap((r) => [r.low, r.high]).concat(price);
  const pad = (Math.max(...values) - Math.min(...values)) * 0.06;
  const lo = Math.max(0, Math.min(...values) - pad);
  const hi = Math.max(...values) + pad;
  const W = 640, L = 150, R = 16, TOP = 30, ROW = 34, AXIS = 26;
  const H = TOP + rows.length * ROW + AXIS;
  const x = (v) => L + ((v - lo) / (hi - lo)) * (W - L - R);
  const lastDelay = 0.2 + rows.length * 0.12;
  return (
    <div className="pv" aria-hidden="true">
      <PreviewTape items={tape} active={active} />
      <svg viewBox={`0 0 ${W} ${H}`} className="pv-svg" preserveAspectRatio="xMidYMid meet">
        {niceTicks(lo, hi).map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={TOP - 8} y2={H - AXIS} stroke={RULE} />
            <text x={x(t)} y={H - 6} fill={MUTED} fontSize="12" textAnchor="middle" fontFamily="var(--mono)">{usd(t)}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = TOP + i * ROW + ROW / 2;
          return (
            <g key={`${cycle}-${r.method}`}>
              {r.fit && <g style={{ color: INK }}><FitGlyph label={r.fit.label} cx={7} cy={y} r={4} /></g>}
              <text x={20} y={y + 4.5} fill={INK} fontSize="13.5" fontFamily="var(--sans)">{r.methodName}</text>
              <motion.rect
                x={x(r.low)} y={y - 7} height={14} rx={7} width={Math.max(3, x(r.high) - x(r.low))} fill={BAR}
                style={{ originX: 0, transformBox: "fill-box" }}
                initial={still ? false : { scaleX: 0 }} animate={{ scaleX: 1 }}
                transition={{ duration: 0.4, delay: 0.2 + i * 0.12, ease: EASE }}
              />
              <motion.line
                x1={x(r.base)} x2={x(r.base)} y1={y - 10} y2={y + 10} stroke={INK} strokeWidth="2"
                initial={still ? false : { opacity: 0 }} animate={{ opacity: 1 }}
                transition={{ duration: 0.2, delay: 0.45 + i * 0.12 }}
              />
            </g>
          );
        })}
        <motion.g key={`price-${cycle}`} initial={still ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, delay: lastDelay }}>
          <motion.line
            x1={x(price)} x2={x(price)} y1={TOP - 12} stroke={NAVY} strokeWidth="2"
            initial={still || reduce ? false : { y2: TOP - 12 }} animate={{ y2: H - AXIS }}
            transition={{ duration: 0.4, delay: lastDelay, ease: EASE }}
          />
          <text x={x(price)} y={TOP - 16} fill={NAVY} fontSize="12.5" fontWeight="600" textAnchor={x(price) > W - 110 ? "end" : "middle"} fontFamily="var(--sans)">
            Price {usd(price)}
          </text>
        </motion.g>
      </svg>
      <p className="pv-caption">{SHOWCASE_CAPTION}. Grey bars run from low to high, the dark tick is the base case, and the blue line is the price.</p>
    </div>
  );
}

// ── Modeling: the company's five-year DCF, filling in row by row ──

function DcfTable({ cycle, still, rowDelay, count = true, highlight = null, rows = SHOWCASE.dcf.rows }) {
  return (
    <table className="pv-table">
      <thead>
        <tr><th>$ billions</th>{SHOWCASE.dcf.years.map((y) => <th key={y}>Y{y}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map(([label, vals], i) => (
          <motion.tr
            key={`${cycle}-${label}`}
            className={highlight === i ? "pv-row--on" : ""}
            initial={still ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, delay: rowDelay(i), ease: EASE }}
          >
            <td>{label}</td>
            {vals.map((v, j) => (
              <td key={j}>{count && !still ? <CountFrom value={v} delay={rowDelay(i)} /> : v.toFixed(1)}</td>
            ))}
          </motion.tr>
        ))}
      </tbody>
    </table>
  );
}

function CountFrom({ value, delay }) {
  const [go, setGo] = useState(false);
  useEffect(() => { const t = setTimeout(() => setGo(true), delay * 1000); return () => clearTimeout(t); }, [delay]);
  return <AnimatedNumber value={go ? value : 0} from={0} format={(v) => v.toFixed(1)} duration={0.6} />;
}

const DCF_CAPTION = `${co.name} (${co.ticker}): five years projected from SEC figures, starting at ${(SHOWCASE.dcf.assumptions.growthY1 * 100).toFixed(1)}% revenue growth with a ${(SHOWCASE.dcf.assumptions.wacc * 100).toFixed(0)}% discount rate.`;

export function ModelingPreview({ cycle, still }) {
  return (
    <div className="pv" aria-hidden="true">
      <DcfTable cycle={cycle} still={still} rowDelay={(i) => 0.15 + i * 0.35} />
      <div className="pv-foot">
        <span>{DCF_CAPTION}</span>
        <span className="pv-num">${SHOWCASE.dcf.impliedSharePrice.toFixed(2)}</span>
      </div>
    </div>
  );
}

// Build: the whole model snaps into place at once.
export function BuildPreview({ cycle, still }) {
  return (
    <div className="pv" aria-hidden="true">
      <motion.div
        key={cycle}
        initial={still ? false : { opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.3, ease: EASE }}
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
      >
        <DcfTable cycle={cycle} still rowDelay={() => 0} count={false} />
        <div className="pv-foot">
          <span>Implied value per share, every table filled in at once</span>
          <span className="pv-num">${SHOWCASE.dcf.impliedSharePrice.toFixed(2)}</span>
        </div>
      </motion.div>
    </div>
  );
}

// Learn: one line at a time, with a counter ("03 / 08") and a moving highlight.
const first = (label) => SHOWCASE.dcf.rows.find((r) => r[0] === label)?.[1]?.[0];
const a = SHOWCASE.dcf.assumptions;
const LEARN_STEPS = [
  ["Revenue", `$${first("Revenue")?.toFixed(1)}B`],
  ["Growth", `${(a.growthY1 * 100).toFixed(1)}%`],
  ["EBITDA margin", `${(a.ebitdaMargin * 100).toFixed(1)}%`],
  ["EBITDA", `$${first("EBITDA")?.toFixed(1)}B`],
  ["Taxes", `$${first("Taxes")?.toFixed(1)}B`],
  ["Capital spending", `$${first("Capital spending")?.toFixed(1)}B`],
  ["Free cash flow", `$${first("Free cash flow")?.toFixed(1)}B`],
  ["Present value", `$${first("Present value")?.toFixed(1)}B`],
];
export const LEARN_STEP_MS = 650;
const two = (n) => String(n).padStart(2, "0");

export function LearnPreview({ cycle, still }) {
  const [step, setStep] = useState(LEARN_STEPS.length - 1);
  useEffect(() => {
    if (still) { setStep(LEARN_STEPS.length - 1); return; }
    setStep(0);
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      if (i >= LEARN_STEPS.length) return clearInterval(t);
      setStep(i);
    }, LEARN_STEP_MS);
    return () => clearInterval(t);
  }, [cycle, still]);
  return (
    <div className="pv" aria-hidden="true">
      <div className="counter">{two(step + 1)} / {two(LEARN_STEPS.length)} · year 1 of {co.name}&apos;s DCF</div>
      <ul className="pv-learn">
        {LEARN_STEPS.map(([label, value], i) => (
          <li key={label} className={i <= step ? "is-shown" : ""}>
            {i === step && <motion.span layoutId={`learn-hi-${cycle}`} className="pv-learn-hi" transition={{ duration: 0.3, ease: EASE }} />}
            <span className="counter">{two(i + 1)}</span>
            <span>{label}</span>
            <span className="pv-learn-val">{value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
