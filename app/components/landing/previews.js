"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { EASE } from "../motionKit";
import { FitGlyph } from "../../valuation/components/FitBadge";
import SHOWCASE from "./showcase.json";
import { displayName } from "../../../lib/valuation/companyName";

// Home page visuals built from real data: SHOWCASE is a dated snapshot
// (scripts/build-showcase.mjs) of one company's football field and DCF,
// from SEC filings with FinModel's history-based assumptions. It holds no
// market prices: those aren't shown on public pages. Each preview
// takes { active, cycle, still } from usePreviewLoop: `cycle` restarts the
// animation; `still` shows the finished frame without movement.

export { SHOWCASE };
// Editorial surface colors (see app/globals.css :root).
const BAR = "#8F8A80";
const INK = "#1B1B1B";
const MUTED = "#55524C";
const RULE = "#E4E1DA";

const two = (n) => String(n).padStart(2, "0");
const usd = (v) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const dateText = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const co = { ...SHOWCASE.company, name: displayName(SHOWCASE.company.name) };

export const SHOWCASE_CAPTION = `${co.name} (${co.ticker}) · SEC financials through ${dateText(SHOWCASE.financialsThrough)}`;

function niceTicks(lo, hi, count = 4) {
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

// ── Valuation: the company's football field, drawing in row by row ──
// Only methods built from SEC figures alone (DCF, DDM, Total Payout), so
// nothing on this public page comes from market prices.

// Ticker tape (tickers only): scrolls while the preview is playing.
function PreviewTape({ items = [], active }) {
  const list = items.map((t) => t.ticker);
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

// True on phone-width screens, where the chart puts each method's name above
// its bar so the bars and labels stay readable.
function useNarrow(maxWidth = 600) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [maxWidth]);
  return narrow;
}

export function ValuationPreview({ cycle, still, active, tape }) {
  const narrow = useNarrow();
  const rows = SHOWCASE.field;
  // No share price on the public home page (market prices aren't shown publicly).
  const values = rows.flatMap((r) => [r.low, r.high]);
  const pad = (Math.max(...values) - Math.min(...values)) * 0.06;
  const lo = 0; // start at $0 so short bars (DDM) still read against the axis
  const hi = Math.max(...values) + pad;
  // Narrow: names sit above the bars, so the bars use the full width.
  const W = narrow ? 340 : 640, L = narrow ? 8 : 150, R = 16, TOP = narrow ? 8 : 24, AXIS = 26;
  const ROW = narrow ? 50 : rows.length <= 4 ? 56 : 34;
  const H = TOP + rows.length * ROW + AXIS;
  const x = (v) => L + ((v - lo) / (hi - lo)) * (W - L - R);
  return (
    <div className="pv" aria-hidden="true">
      <PreviewTape items={tape} active={active} />
      <p className="pv-label">{co.name} ({co.ticker}) · value per share by method</p>
      <svg viewBox={`0 0 ${W} ${H}`} className="pv-svg pv-svg--field" preserveAspectRatio="xMinYMin meet">
        {niceTicks(lo, hi).map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={TOP - 8} y2={H - AXIS} stroke={RULE} />
            <text x={x(t)} y={H - 6} fill={MUTED} fontSize="12" textAnchor="middle" fontFamily="var(--mono)">{usd(t)}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = TOP + i * ROW + ROW / 2 + (narrow ? 8 : 0);
          const ly = narrow ? y - 16 : y;
          return (
            <g key={`${cycle}-${r.method}`}>
              {r.fit && <g style={{ color: INK }}><FitGlyph label={r.fit.label} cx={narrow ? 12 : 7} cy={ly} r={4} /></g>}
              <text x={narrow ? 22 : 20} y={ly + 4.5} fill={INK} fontSize="13.5" fontFamily="var(--sans)">{r.methodName}</text>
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
      </svg>
      <p className="pv-caption">{SHOWCASE_CAPTION}. Three methods that use only SEC filings: grey bars run from the low to the high estimate; the dark tick is the base case.</p>
    </div>
  );
}

// ── Modeling: one DCF calculation (SHOWCASE.dcf, from computeDcf in
// scripts/build-showcase.mjs) feeds every modeling preview. The table is
// shown once, in the Build card; Learn walks through its first year; the
// Modeling panel quotes its result. Numbers are always shown at their final value
// (no count-up), so a preview never shows a number the model didn't produce.

const DCF_PRICE = `$${SHOWCASE.dcf.impliedSharePrice.toFixed(2)}`;

function DcfTable({ cycle, still, rowDelay, highlight = null, rows = SHOWCASE.dcf.rows }) {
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
              <td key={j}>{v.toFixed(1)}</td>
            ))}
          </motion.tr>
        ))}
      </tbody>
    </table>
  );
}

const DCF_YEARS = SHOWCASE.dcf.years.length === 10 ? "ten" : "five";
const DCF_CAPTION = `${co.name} (${co.ticker}): ${DCF_YEARS} years projected from SEC figures, starting at ${(SHOWCASE.dcf.assumptions.growthY1 * 100).toFixed(1)}% revenue growth with a ${(SHOWCASE.dcf.assumptions.wacc * 100).toFixed(1)}% discount rate (Damodaran industry data).`;

// The four model types, all shown at once. The DCF line quotes the same
// result as the Build and Learn previews.
const MODEL_TYPES = [
  ["DCF", `${co.name}: ${DCF_PRICE} implied value per share`],
  ["LBO", "Returns from buying a business with debt"],
  ["Unit economics", "What each customer brings in and costs"],
  ["Cap table", "Who owns what after each funding round"],
];

export function ModelingPreview() {
  return (
    <div className="pv" aria-hidden="true">
      <ul className="pv-types">
        {MODEL_TYPES.map(([label, value], i) => (
          <li key={label}>
            <span className="counter">{two(i + 1)}</span>
            <span className="pv-types-name">{label}</span>
            <span className="pv-types-what">{value}</span>
          </li>
        ))}
      </ul>
      <p className="pv-caption">{DCF_CAPTION}</p>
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
        <DcfTable cycle={cycle} still rowDelay={() => 0} />
        <div className="pv-foot">
          <span>Implied value per share, every table filled in at once</span>
          <span className="pv-num">{DCF_PRICE}</span>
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
