"use client";

import { useEffect, useState } from "react";

// One editable percentage field. Clearing it keeps the last valid value
// (it never becomes 0), matching the model panel's behavior.
export function PctField({ label, value, onChange, note, step = 0.1 }) {
  const [text, setText] = useState((value * 100).toFixed(1));
  useEffect(() => { setText((value * 100).toFixed(1)); }, [value]);
  return (
    <label className="val-field">
      <span className="val-field-label">{label}</span>
      <span className="val-field-input">
        <input
          type="number" step={step} value={text}
          onChange={(e) => {
            setText(e.target.value);
            const n = parseFloat(e.target.value);
            if (Number.isFinite(n)) onChange(n / 100);
          }}
          onBlur={() => setText((value * 100).toFixed(1))}
        />%
      </span>
      {note && <span className="val-field-note">{note}</span>}
    </label>
  );
}

export default function AssumptionEditor({ assumptions, reasons, onChange, showGrowth = true, sourceText }) {
  const set = (key) => (v) => onChange({ ...assumptions, [key]: v });
  const setGrowth = (i) => (v) => onChange({ ...assumptions, revenueGrowth: assumptions.revenueGrowth.map((g, j) => (j === i ? v : g)) });
  return (
    <div className="val-card">
      <h3 className="val-h3">Assumptions</h3>
      <p className="val-muted">{sourceText} Edit any value and the result updates instantly.</p>
      {showGrowth && (
        <div className="val-growth">
          <span className="val-field-label">Revenue growth, years 1–5</span>
          <div className="val-growth-row">
            {assumptions.revenueGrowth.map((g, i) => (
              <PctField key={i} label={`Year ${i + 1}`} value={g} onChange={setGrowth(i)} />
            ))}
          </div>
          {reasons?.revenueGrowth && <span className="val-field-note">{reasons.revenueGrowth}</span>}
        </div>
      )}
      <div className="val-fields">
        <PctField label="EBITDA margin" value={assumptions.ebitdaMargin} onChange={set("ebitdaMargin")} note={reasons?.ebitdaMargin} />
        <PctField label="WACC (discount rate)" value={assumptions.wacc} onChange={set("wacc")} note={reasons?.wacc} />
        <PctField label="Terminal growth" value={assumptions.terminalGrowth} onChange={set("terminalGrowth")} note={reasons?.terminalGrowth} />
        <PctField label="Tax rate" value={assumptions.taxRate} onChange={set("taxRate")} note={reasons?.taxRate} />
        <PctField label="D&A (% of revenue)" value={assumptions.daPct} onChange={set("daPct")} note={reasons?.daPct} />
        <PctField label="CapEx (% of revenue)" value={assumptions.capexPct} onChange={set("capexPct")} note={reasons?.capexPct} />
        <PctField label="Change in working capital (% of revenue)" value={assumptions.nwcPct} onChange={set("nwcPct")} note={reasons?.nwcPct} />
      </div>
    </div>
  );
}

// Dividend discount model: years 1–5 growth, long-term growth, cost of equity.
export function DdmEditor({ assumptions, reasons, onChange, sourceText }) {
  const set = (key) => (v) => onChange({ ...assumptions, [key]: v });
  const broken = !(assumptions.costOfEquity > assumptions.longTermGrowth);
  return (
    <div className="val-card">
      <h3 className="val-h3">Assumptions</h3>
      <p className="val-muted">{sourceText} Edit any value and the result updates instantly.</p>
      <div className="val-fields">
        <PctField label="Dividend growth, years 1–5" value={assumptions.growth} onChange={set("growth")} note={reasons?.growth} />
        <PctField label="Long-term growth (after year 5)" value={assumptions.longTermGrowth} onChange={set("longTermGrowth")} note={reasons?.longTermGrowth} />
        <PctField label="Cost of equity" value={assumptions.costOfEquity} onChange={set("costOfEquity")} note={reasons?.costOfEquity} />
      </div>
      {broken && <div className="val-error" role="alert">Cost of equity must be above long-term growth. At or below it, the formula divides by zero or a negative number, so there&apos;s no value.</div>}
    </div>
  );
}
