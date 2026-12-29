"use client";

import { useEffect, useState } from "react";

// One editable percentage, as a quiet inline input that highlights on
// focus. Clearing it keeps the last valid value (it never becomes 0),
// matching the model panel's behavior.
// Where an assumption came from: a link to the source, and the company's
// own guidance (quoted word for word) when there is any, to compare with.
export function Cite({ cite }) {
  if (!cite) return null;
  const external = /^https?:/.test(cite.url || "");
  return (
    <span className="afield-cite">
      <span>Source: {cite.url
        ? <a className="text-link" href={cite.url} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{cite.title}{external ? " ↗" : ""}</a>
        : cite.title}</span>
      {cite.guidance && <span className="afield-guidance">Company guidance: “{cite.guidance}”</span>}
    </span>
  );
}

// "-0.0" would read as a mistake: a tiny negative shows as 0.0.
const pctInput = (v) => (v * 100).toFixed(1).replace(/^-(?=0\.0$)/, "");

export function PctField({ label, value, onChange, note, cite, track, step = 0.1, compact = false }) {
  const [text, setText] = useState(pctInput(value));
  useEffect(() => { setText(pctInput(value)); }, [value]);
  return (
    <label className={`afield ${compact ? "afield--compact" : ""}`}>
      <span className="afield-text">
        <span className="afield-label">{label}</span>
        {note && <span className="afield-note">{note}</span>}
        <Cite cite={cite} />
        {track}
      </span>
      <span className="afield-input">
        <input
          type="number" step={step} value={text} inputMode="decimal"
          onChange={(e) => {
            setText(e.target.value);
            const n = parseFloat(e.target.value);
            if (Number.isFinite(n)) onChange(n / 100);
          }}
          onBlur={() => setText(pctInput(value))}
        />
        <span className="afield-unit">%</span>
      </span>
    </label>
  );
}

function EditorShell({ sourceText, children }) {
  return (
    <section className="editor">
      <div className="ledger-head">
        <h3 className="section-label">Assumptions</h3>
        <span className="muted">{sourceText} Edit any value; the result updates as you type.</span>
      </div>
      {children}
    </section>
  );
}

export default function AssumptionEditor({ assumptions, reasons, citations = {}, onChange, showGrowth = true, sourceText }) {
  const set = (key) => (v) => onChange({ ...assumptions, [key]: v });
  const setGrowth = (i) => (v) => onChange({ ...assumptions, revenueGrowth: assumptions.revenueGrowth.map((g, j) => (j === i ? v : g)) });
  return (
    <EditorShell sourceText={sourceText}>
      {showGrowth && (
        <div className="afield-group">
          <div className="afield-text">
            <span className="afield-label">Revenue growth, years 1–{assumptions.revenueGrowth.length}</span>
            {reasons?.revenueGrowth && <span className="afield-note">{reasons.revenueGrowth}</span>}
            <Cite cite={citations.revenueGrowth} />
          </div>
          <div className="afield-years">
            {assumptions.revenueGrowth.map((g, i) => (
              <PctField key={i} compact label={`Y${i + 1}`} value={g} onChange={setGrowth(i)} />
            ))}
          </div>
        </div>
      )}
      <div className="afields">
        <PctField label="Profit margin before interest, tax and wear (EBITDA margin)" value={assumptions.ebitdaMargin} onChange={set("ebitdaMargin")} note={reasons?.ebitdaMargin} cite={citations["ebitdaMargin"]} />
        <PctField label="Discount rate: what the company's money costs each year (WACC)" value={assumptions.wacc} onChange={set("wacc")} note={reasons?.wacc} cite={citations["wacc"]} />
        <PctField label="Long-term growth after the forecast years (terminal growth)" value={assumptions.terminalGrowth} onChange={set("terminalGrowth")} note={reasons?.terminalGrowth} cite={citations["terminalGrowth"]} />
        <PctField label="Tax rate" value={assumptions.taxRate} onChange={set("taxRate")} note={reasons?.taxRate} cite={citations["taxRate"]} />
        <PctField label="Wear on equipment, D&A (% of sales)" value={assumptions.daPct} onChange={set("daPct")} note={reasons?.daPct} cite={citations["daPct"]} />
        <PctField label={assumptions.capexFade && assumptions.revenueGrowth.length > 5 ? "Spending on equipment, capex (% of sales, years 1–5; eases toward D&A by year 10)" : "Spending on equipment, capex (% of sales)"} value={assumptions.capexPct} onChange={set("capexPct")} note={reasons?.capexPct} cite={citations["capexPct"]} />
        <PctField label="Extra cash tied up day to day, working capital (% of each year's extra sales)" value={assumptions.nwcPct} onChange={set("nwcPct")} note={reasons?.nwcPct} cite={citations["nwcPct"]} />
        {assumptions.terminalRoic != null && (
          <PctField label="Return on new investment after the forecast years (terminal reinvestment = growth ÷ this)" value={assumptions.terminalRoic} onChange={set("terminalRoic")} note={reasons?.terminalRoic} cite={citations["terminalRoic"]} />
        )}
      </div>
    </EditorShell>
  );
}

// Dividend discount model and total payout model: years 1–5 growth,
// long-term growth, cost of equity.
export function DdmEditor({ assumptions, reasons, citations = {}, onChange, sourceText, payout = false }) {
  const set = (key) => (v) => onChange({ ...assumptions, [key]: v });
  const broken = !(assumptions.costOfEquity > assumptions.longTermGrowth);
  return (
    <EditorShell sourceText={sourceText}>
      <div className="afields">
        <PctField label={payout ? "Payout growth, years 1–5" : "Dividend growth, years 1–5"} value={assumptions.growth} onChange={set("growth")} note={reasons?.growth} cite={citations.growth} />
        <PctField label="Long-term growth (after year 5)" value={assumptions.longTermGrowth} onChange={set("longTermGrowth")} note={reasons?.longTermGrowth} cite={citations.longTermGrowth} />
        <PctField label="Cost of equity: the return shareholders expect" value={assumptions.costOfEquity} onChange={set("costOfEquity")} note={reasons?.costOfEquity} cite={citations.costOfEquity} />
      </div>
      {broken && <div className="val-error" role="alert">Cost of equity must be above long-term growth. At or below it, the formula divides by zero or a negative number, so there&apos;s no value.</div>}
    </EditorShell>
  );
}

// Justified price-to-book (residual income): book value growth and cost of
// equity. ROE comes from the filings and fades to the industry median over 10 years.
export function JpbEditor({ assumptions, reasons, citations = {}, onChange, sourceText }) {
  const set = (key) => (v) => onChange({ ...assumptions, [key]: v });
  const broken = !(assumptions.costOfEquity > 0) || !(assumptions.costOfEquity > assumptions.growth);
  return (
    <EditorShell sourceText={sourceText}>
      <div className="afields">
        <PctField label="Cost of equity" value={assumptions.costOfEquity} onChange={set("costOfEquity")} note={reasons?.costOfEquity} cite={citations.costOfEquity} />
        <PctField label="Growth per year" value={assumptions.growth} onChange={set("growth")} note={reasons?.growth} cite={citations.growth} />
      </div>
      {broken && <div className="val-error" role="alert">The cost of equity must be above growth. Otherwise the value after year 10 can't be worked out.</div>}
    </EditorShell>
  );
}
