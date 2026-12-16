"use client";

import { useCallback, useEffect, useState } from "react";
import { VERDICTS } from "../../../lib/valuation/accuracy";

const STATUS = { kept: "Kept", partly: "Partly kept", missed: "Missed" };
const pct = (x) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const range = (iv) => (iv ? `${pct(iv[0])}–${pct(iv[1])}` : "—");

function Rates({ title, groups }) {
  const rows = Object.entries(groups || {});
  if (!rows.length) return null;
  return (
    <div className="table-wrap" style={{ marginBottom: 16 }}>
      <table className="val-table val-table--compact">
        <thead><tr><th>{title}</th><th>Reviewed</th><th>Errors</th><th>Error rate</th><th>95% range</th>{Object.values(VERDICTS).slice(1).map((v) => <th key={v}>{v}</th>)}</tr></thead>
        <tbody>
          {rows.map(([k, r]) => (
            <tr key={k}>
              <td>{STATUS[k] || k}</td><td>{r.n}</td><td>{r.errors}</td><td>{pct(r.rate)}</td><td>{range(r.interval)}</td>
              {Object.keys(VERDICTS).slice(1).map((v) => <td key={v}>{r.byVerdict[v]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Item({ item, onSaved }) {
  const j = item.judgment || {};
  const [note, setNote] = useState(item.review?.note || "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const save = async (verdict) => {
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/admin/accuracy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sampleId: item.id, verdict, note }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setErr(body.error || "Couldn't save.");
    onSaved(item.id, { verdict, note, reviewed_at: new Date().toISOString() });
  };
  const ev = Array.isArray(j.evidence) ? j.evidence : [];
  return (
    <div className="note-block" style={{ marginBottom: 14 }}>
      <p style={{ marginTop: 0 }}>
        <strong>#{item.position} · {item.ticker}</strong> · {j.metric_label}{j.item ? ` (${j.item})` : ""} · {item.category === "goals" ? "Growth and strategy goal" : "Financial guidance"}
        {" · "}<strong>{STATUS[item.status] || item.status}</strong> · {item.confidence}
        <span className="muted"> ({j.confidence_basis}; tracker version {j.tracker_version})</span>
      </p>
      <p>“{j.quote}”</p>
      <p className="muted">
        Made {j.date_made} in {j.filing_url ? <a href={j.filing_url} target="_blank" rel="noreferrer">{j.source_label}</a> : j.source_label}
        {j.target_text ? ` · target ${j.target_text}` : ""}{j.deadline_period_end ? ` · period ending ${j.deadline_period_end}` : ""}
      </p>
      <p>
        <strong>Actual:</strong> {j.actual_text || (j.actual_value != null ? `${j.actual_value}${j.unit ? ` (${j.unit})` : ""}` : "—")}
        {j.result_public_date ? <span className="muted"> · public {j.result_public_date}</span> : null}
      </p>
      {ev.length > 0 && (
        <ul>
          {ev.map((e, i) => (
            <li key={i}>
              {e.quote ? `“${e.quote}”` : e.label} {e.url ? <a href={e.url} target="_blank" rel="noreferrer">{e.label || "filing"}{e.filed ? `, ${e.filed}` : ""}</a> : null}
            </li>
          ))}
        </ul>
      )}
      {j.note && <p className="muted">Tracker note: {j.note}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {Object.entries(VERDICTS).map(([k, label]) => (
          <button key={k} type="button" className={item.review?.verdict === k ? "btn--primary" : "btn"} style={item.review?.verdict === k ? undefined : { border: "1px solid var(--border-2)", borderRadius: 6, padding: "8px 14px" }} aria-pressed={item.review?.verdict === k} disabled={busy} onClick={() => save(k)}>{label}</button>
        ))}
      </div>
      <textarea aria-label="Note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="Note (saved with the verdict)" rows={2} style={{ width: "100%", marginTop: 8 }} />
      {item.review && <p className="muted" style={{ marginBottom: 0 }}>Saved: {VERDICTS[item.review.verdict]}, {new Date(item.review.reviewed_at).toLocaleString()}</p>}
      {err && <p className="muted">{err}</p>}
    </div>
  );
}

export default function AccuracyClient() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [sample, setSample] = useState(null);
  // Reviewed promises (including verdicts carried over from an earlier
  // sample) are hidden unless asked for.
  const [showReviewed, setShowReviewed] = useState(false);
  const load = useCallback((name) => {
    fetch(`/api/admin/accuracy${name ? `?sample=${encodeURIComponent(name)}` : ""}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "Couldn't load the sample.");
        setData(body);
        setSample(body.sample);
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => { load(new URLSearchParams(window.location.search).get("sample")); }, [load]);
  // A saved review reloads the rates.
  const onSaved = () => load(sample);

  if (error) return <p className="muted">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  if (!data.sample) return <p className="muted">No sample yet. Create one with scripts/sample-accuracy.mjs --save.</p>;
  const { rates } = data;
  const items = showReviewed ? data.items : data.items.filter((i) => !i.review);
  return (
    <div>
      <h1>Accuracy check</h1>
      <p className="muted">
        Sample{" "}
        <select aria-label="Sample" value={sample || ""} onChange={(e) => load(e.target.value)}>
          {data.samples.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        {" · "}{rates.reviewed} of {rates.total} reviewed. An error is any verdict but Correct.
      </p>
      <h2>Error rate</h2>
      <Rates title="Overall" groups={{ "All reviewed": rates.overall }} />
      <Rates title="Confidence" groups={rates.byConfidence} />
      <Rates title="Category" groups={Object.fromEntries(Object.entries(rates.byCategory).map(([k, v]) => [k === "goals" ? "Growth and strategy goals" : "Financial guidance", v]))} />
      <Rates title="Status" groups={rates.byStatus} />
      <h2>Promises</h2>
      <p className="muted">{data.items.length - rates.reviewed} left to review.</p>
      <label><input type="checkbox" checked={showReviewed} onChange={(e) => setShowReviewed(e.target.checked)} /> Also show reviewed promises</label>
      <div style={{ marginTop: 12 }}>
        {items.map((i) => <Item key={i.id} item={i} onSaved={onSaved} />)}
      </div>
    </div>
  );
}
