"use client";

import { motion, useReducedMotion } from "framer-motion";
import { AnimatedNumber, TweenText, EASE } from "../../components/motionKit";
import { price as fmtPrice, signedPct, pct } from "../../../lib/valuation/wording";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

function scale(values) {
  const v = values.filter(ok);
  let lo = Math.min(...v), hi = Math.max(...v);
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.1 || 1;
  lo = Math.max(0, lo - pad); hi += pad;
  return (x) => ((x - lo) / (hi - lo)) * 100;
}

// Low-to-high bar. On first show the range grows from its center, the base
// marker drops in, and the current price marker (periwinkle) slides in last.
// After that, positions tween when inputs change.
export function RangeBar({ low, base, high, current, fullLow, fullHigh, compact = false }) {
  const reduce = useReducedMotion();
  const full = ok(fullLow) && ok(fullHigh) && (fullLow < low || fullHigh > high);
  const pos = scale([low, high, base, current, ...(full ? [fullLow, fullHigh] : [])]);
  const move = reduce ? { duration: 0 } : { duration: 0.4, ease: EASE };
  const left = pos(low), right = pos(high);
  return (
    <div className={`rbar ${compact ? "rbar--compact" : full ? "rbar--full" : ""}`} role="img"
      aria-label={`Estimated range ${fmtPrice(low)} to ${fmtPrice(high)}, base ${fmtPrice(base)}${full ? `; full range of scenarios ${fmtPrice(fullLow)} to ${fmtPrice(fullHigh)}` : ""}; closing price ${fmtPrice(current)}`}>
      <div className="rbar-track" />
      {full && (
        <motion.div
          className="rbar-full"
          initial={{ opacity: 0 }}
          animate={{ left: `${pos(fullLow)}%`, width: `${pos(fullHigh) - pos(fullLow)}%`, opacity: 1 }}
          transition={{ ...move, opacity: { duration: 0.3 } }}
        >
        </motion.div>
      )}
      {full && !compact && <span className="rbar-full-label">Full range of scenarios <span className="num">{fmtPrice(fullLow)}–{fmtPrice(fullHigh)}</span></span>}
      <motion.div
        className="rbar-range"
        initial={{ left: `${left}%`, width: `${Math.max(right - left, 0.6)}%`, scaleX: 0, opacity: 0 }}
        animate={{ left: `${left}%`, width: `${Math.max(right - left, 0.6)}%`, scaleX: 1, opacity: 1 }}
        transition={{ ...move, scaleX: { duration: 0.45, ease: EASE }, opacity: { duration: 0.2 } }}
      />
      {ok(base) && (
        <motion.div
          className="rbar-base"
          initial={{ left: `${pos(base)}%`, y: -14, opacity: 0 }}
          animate={{ left: `${pos(base)}%`, y: 0, opacity: 1 }}
          transition={{ ...move, y: { duration: 0.3, delay: 0.3, ease: EASE }, opacity: { duration: 0.2, delay: 0.3 } }}
        >
          {!compact && <span className="rbar-base-label">Base</span>}
        </motion.div>
      )}
      {ok(current) && (
        <motion.div
          className="rbar-price"
          style={{ "--at": pos(current) }}
          initial={reduce ? { left: `${pos(current)}%`, opacity: 0 } : { left: "0%", opacity: 0 }}
          animate={{ left: `${pos(current)}%`, opacity: 1 }}
          transition={reduce ? { duration: 0.3, delay: 0.4 } : { duration: 0.45, delay: 0.55, ease: EASE }}
        >
          {!compact && <span className="rbar-price-label">Closing price <span className="num">{fmtPrice(current)}</span></span>}
        </motion.div>
      )}
    </div>
  );
}

function Figure({ label, value, current, strong }) {
  return (
    <div className={`rfig ${strong ? "rfig--base" : ""}`}>
      <div className="rfig-label">{label}</div>
      <div className="rfig-value num"><AnimatedNumber value={value} from={ok(value) ? 0 : undefined} duration={0.6} format={fmtPrice} /></div>
      <div className="rfig-change num"><TweenText text={ok(value) && current > 0 ? `${signedPct(value / current - 1)} vs price` : "—"} /></div>
    </div>
  );
}

export default function RangeHero({ low, base, high, current, fullLow, fullHigh }) {
  return (
    <div className="rhero">
      <div className="rfigs">
        <Figure label="Low" value={low} current={current} />
        <Figure label="Base" value={base} current={current} strong />
        <Figure label="High" value={high} current={current} />
      </div>
      <RangeBar low={low} base={base} high={high} current={current} fullLow={fullLow} fullHigh={fullHigh} />
    </div>
  );
}

// Reverse DCF: the growth the price assumes, against actual growth.
export function GrowthHero({ result }) {
  const reduce = useReducedMotion();
  const e = result.extra || {};
  const marks = [
    { label: "Last 5 years", value: e.cagr5 },
    { label: "Last 10 years", value: e.cagr10 },
    { label: "Similar companies, last year", value: e.industryMedianGrowth },
  ].filter((m) => ok(m.value));
  const pos = scale([e.impliedGrowth, ...marks.map((m) => m.value)].map((v) => v + 1));
  const at = (v) => `${pos(v + 1)}%`;
  return (
    <div className="rhero">
      <div className="rfigs rfigs--one">
        <div className="rfig rfig--base">
          <div className="rfig-label">Sales growth the price assumes, each year for 5 years</div>
          <div className="rfig-value num">{result.inputs[0].value}</div>
        </div>
      </div>
      {ok(e.impliedGrowth) && (
        <div className="rbar rbar--growth" role="img" aria-label={`Implied growth ${pct(e.impliedGrowth)}; ${marks.map((m) => `${m.label} ${pct(m.value)}`).join("; ")}`}>
          <div className="rbar-track" />
          {marks.map((m, i) => (
            <motion.div key={m.label} className={`rbar-mark rbar-mark--${i % 2 ? "low" : "high"}`} style={{ "--at": pos(m.value + 1) }} initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1, left: at(m.value) }} transition={{ duration: 0.3, delay: 0.1 * i }}>
              <span className="rbar-mark-label">{m.label} <span className="num">{pct(m.value)}</span></span>
            </motion.div>
          ))}
          <motion.div
            className="rbar-price"
            style={{ "--at": pos(e.impliedGrowth + 1) }}
            initial={reduce ? { left: at(e.impliedGrowth), opacity: 0 } : { left: "0%", opacity: 0 }}
            animate={{ left: at(e.impliedGrowth), opacity: 1 }}
            transition={reduce ? { duration: 0.3 } : { duration: 0.4, delay: 0.25, ease: EASE }}
          >
            <span className="rbar-price-label">What the price assumes</span>
          </motion.div>
        </div>
      )}
    </div>
  );
}
