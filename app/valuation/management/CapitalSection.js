"use client";

import { useEffect, useState } from "react";
import { CODE_TEXT } from "../../../lib/valuation/capital";
import { Glossed } from "../components/report";

// Capital allocation and insider trades, from SEC data (no AI). Facts with a
// short note on why each matters; nothing is labeled good or bad.

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const money = (v) => {
  if (!ok(v)) return "—";
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return `${v < 0 ? "−" : ""}$${s}`;
};
const shares = (v) => (!ok(v) ? "—" : v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.round(v).toLocaleString("en-US"));
const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const SHOW = 12;

export default function CapitalSection({ ticker }) {
  const [state, setState] = useState({ loading: true });
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    fetch(`/api/valuation/capital?ticker=${encodeURIComponent(ticker)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!live) return;
        setState(res.ok ? { result: data.result } : { error: data.error || "Couldn't load the company's reports." });
      })
      .catch(() => live && setState({ error: "Couldn't load the company's reports." }));
    return () => { live = false; };
  }, [ticker]);

  return (
    <section className="mt-capital" aria-labelledby="capital-title">
      <h2 id="capital-title" className="mt-section-title">How it spends its cash, and insider trades</h2>
      {state.loading && <p className="muted">Reading the reports filed with the SEC. The first visit for a company can take up to a minute.</p>}
      {state.error && <p className="val-error">{state.error}</p>}
      {state.result && <Body r={state.result} all={all} setAll={setAll} />}
    </section>
  );
}

function Why({ children }) {
  return <p className="mt-why"><span className="mt-why-label">Why it matters</span> {children}</p>;
}

function Body({ r, all, setAll }) {
  const ins = r.insiders;
  const rows = all ? ins.rows : ins.rows.slice(0, SHOW);
  const priced = r.years.filter((y) => y.priceLine);
  return (
    <>
      <div className="mt-cap-block">
        <h3 className="mt-cap-title">Share count</h3>
        <p><Glossed text={r.shares?.text || "There isn't enough data on the number of shares for this company."} /></p>
        {r.years.length > 0 && (
          <div className="mt-table-wrap">
            <table className="mt-table">
              <thead><tr><th>Year</th><th>Shares</th><th>Spent on buybacks</th><th>Paid to employees in shares</th></tr></thead>
              <tbody>
                {r.years.map((y) => (
                  <tr key={y.end}>
                    <td>{y.label.replace("fiscal year ended ", "")}</td>
                    <td className="num">{shares(y.dilutedShares)}</td>
                    <td className="num">{money(y.buybackUsd)}</td>
                    <td className="num">{money(y.sbcUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r.splits.length > 0 && <p className="muted">Share counts are adjusted for stock splits in this period ({r.splits.map((s) => (s.ratio >= 1 ? `${+s.ratio.toFixed(2)}-for-1` : `1-for-${+(1 / s.ratio).toFixed(2)}`)).join(", ")}), so every year is on today&apos;s basis.</p>}
        <Why>{r.why.shares}</Why>
      </div>

      <div className="mt-cap-block">
        <h3 className="mt-cap-title">Buyback prices</h3>
        {priced.length ? (
          <ul className="mt-cap-list">
            {priced.map((y) => <li key={y.end}><span className="mt-cap-year">{y.label.replace("fiscal year ended ", "")}</span> {y.priceLine}</li>)}
          </ul>
        ) : <p>No buybacks in this period.</p>}
        <p className="muted">Average price is the dollars paid divided by the shares bought back, both from the same note in the yearly report. It is compared with a FinModel estimate you saved during that year. Save estimates from the method pages to build this up over time.</p>
        <Why>{r.why.prices}</Why>
      </div>

      <div className="mt-cap-block">
        <h3 className="mt-cap-title">Insider trades, last 12 months</h3>
        <p>{ins.text}</p>
        {ins.rows.length > 0 && (
          <div className="mt-table-wrap">
            <table className="mt-table">
              <thead><tr><th>Date</th><th>Name and role</th><th>Trade</th><th>Shares</th><th>Price</th><th>Amount</th><th>Notes</th></tr></thead>
              <tbody>
                {rows.map((t, i) => (
                  <tr key={`${t.accession}-${i}`}>
                    <td>{fmtDate(t.date)}</td>
                    <td>{t.name}<span className="muted"> · {t.role}</span></td>
                    <td>{CODE_TEXT[t.code]}</td>
                    <td className="num">{ok(t.shares) ? Math.round(t.shares).toLocaleString("en-US") : "—"}</td>
                    <td className="num">{ok(t.price) ? `$${t.price.toFixed(2)}` : "—"}</td>
                    <td className="num">{money(t.value)}</td>
                    <td>
                      {[t.plan ? "Planned in advance (10b5-1 plan)" : null, t.tax ? "To cover taxes" : null].filter(Boolean).join(" · ")}
                      {" "}<a className="text-link" href={t.url} target="_blank" rel="noopener noreferrer">Form 4 ↗</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {ins.rows.length > SHOW && (
          <button className="btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${ins.rows.length} trades`}</button>
        )}
        <p className="muted">From {r.form4Read} Form 4 reports{r.form4Capped ? " (the most recent 400)" : ""}, which insiders must file when they trade. Officers and directors only. Shares they were given aren&apos;t listed. Net is purchases minus sales. Shares the company kept back for tax are listed, but they weren&apos;t sold on the market.</p>
        <Why>{r.why.insiders}</Why>
      </div>
    </>
  );
}
