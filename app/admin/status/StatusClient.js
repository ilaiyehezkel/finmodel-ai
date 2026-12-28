"use client";

import { useEffect, useState } from "react";
import { modelLabel, MONTHLY_CAP_MAX_USD } from "../../../lib/ai/config";

const usd = (x) => (x == null ? "—" : `$${x < 1 ? x.toFixed(4) : x.toFixed(2)}`);
const usd2 = (x) => (x == null ? "—" : `$${x.toFixed(2)}`);
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const when = (t) => (t ? new Date(t).toLocaleString() : "—");
const STATUS_COLORS = { ok: "#3fb950", succeeded: "#3fb950", warn: "#d29922", partial: "#d29922", running: "#8b949e", fail: "#f85149", failed: "#f85149" };

function Pill({ status }) {
  const label = status || "never run";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: STATUS_COLORS[status] || "#8b949e" }} />
      {label}
    </span>
  );
}

function Table({ head, rows }) {
  return (
    <div className="table-wrap">
      <table className="val-table val-table--compact">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

const SQL = (on) => `update public.valuation_settings set beta_open = ${on}, updated_at = now() where id = 1;`;

// The switch for the valuation beta (public.valuation_settings). Turning it
// on asks first; turning it off doesn't.
function BetaSwitch({ initial }) {
  const [beta, setBeta] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const change = async (open) => {
    if (open && !window.confirm("Open valuation to every signed-in user, for S&P 500 companies?")) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/valuation-beta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ open }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "The switch didn't change.");
      setBeta(body.beta);
    } catch (e) {
      setError(`${e.message} Reload this page to see the current setting.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2>Valuation beta</h2>
      {beta ? (
        <>
          <p role="status"><strong>{beta.open ? "On" : "Off"}</strong>{beta.open ? ": every signed-in user can use valuation for S&P 500 companies." : ": only accounts on the allowlist can use valuation."} <span className="muted">Last changed {when(beta.updatedAt)}.</span></p>
          <p><button type="button" className="btn btn--primary" disabled={busy} onClick={() => change(!beta.open)}>{busy ? "Changing…" : beta.open ? "Turn the beta off" : "Turn the beta on"}</button></p>
        </>
      ) : <p className="muted">The setting can&apos;t be read. If migration 20261228000000_valuation_beta.sql isn&apos;t applied yet, the beta is off.</p>}
      {error && <p className="val-error" role="alert">{error}</p>}
      <p className="muted">Or in the SQL editor. On: <code>{SQL(true)}</code> Off: <code>{SQL(false)}</code></p>
    </>
  );
}

// The monthly AI spending cap (public.ai_settings). Raising it asks first;
// the server checks that too, against the cap saved at that moment.
function MonthlyCap({ initial }) {
  const [month, setMonth] = useState(initial);
  const [value, setValue] = useState(initial ? String(initial.capUsd) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (!month) return <p className="muted">This month&apos;s AI spend can&apos;t be read right now. No new AI calls are made until it can.</p>;
  const reached = month.usd >= month.capUsd;
  const save = async (e) => {
    e.preventDefault();
    const capUsd = value.trim() === "" ? NaN : Number(value);
    if (!(capUsd >= 0 && capUsd <= MONTHLY_CAP_MAX_USD)) { setError(`Enter an amount from $0 to $${MONTHLY_CAP_MAX_USD.toLocaleString("en-US")}.`); return; }
    const ask = (from) => window.confirm(`Raise the monthly AI cap from ${usd2(from)} to ${usd2(capUsd)}? AI features could then spend up to ${usd2(capUsd)} a month.`);
    const send = async (confirmed) => {
      const res = await fetch("/api/admin/ai-cap", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ capUsd, confirmed }) });
      return { ok: res.ok, body: await res.json().catch(() => ({})) };
    };
    const raising = capUsd > month.capUsd;
    if (raising && !ask(month.capUsd)) return;
    setBusy(true);
    setError(null);
    try {
      let out = await send(raising);
      // The saved cap is lower than this page showed.
      if (out.body.needsConfirm) {
        setMonth(out.body.aiMonth);
        if (!ask(out.body.aiMonth.capUsd)) return;
        out = await send(true);
      }
      if (!out.ok) throw new Error(out.body.error || "The cap didn't change.");
      setMonth(out.body.aiMonth);
      setValue(String(out.body.aiMonth.capUsd));
    } catch (err) {
      setError(`${err.message} Reload this page to see the current cap.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p role="status">
        {month.month} (UTC): <strong>{usd2(month.usd)}</strong> of the {usd2(month.capUsd)} monthly cap{month.capUsd > 0 ? ` (${pct(month.usd / month.capUsd)})` : ""}.{" "}
        {reached && <strong>No new AI calls until the 1st, or until you raise the cap. Saved results still work.</strong>}
      </p>
      <form onSubmit={save} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <label htmlFor="ai-cap">Monthly cap in dollars</label>
        <input id="ai-cap" className="val-input" style={{ width: 120 }} type="number" inputMode="decimal" min="0" max={MONTHLY_CAP_MAX_USD} step="0.01" required value={value} onChange={(e) => setValue(e.target.value)} />
        <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
      {error && <p className="val-error" role="alert">{error}</p>}
      <p className="muted">
        For all users and nightly jobs together. 0 means no new AI calls, including the AI safety screen; the keyword safety check keeps running. The daily limits still apply.{" "}
        {month.updatedAt ? `Last saved ${when(month.updatedAt)}.` : "This is the default. To change it, apply migration 20261229000000_ai_monthly_cap.sql first."}
      </p>
    </>
  );
}

export default function StatusClient() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    fetch("/api/admin/status")
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "Couldn't load the status.");
        setData(body);
      })
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <p className="muted">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const { jobs, health, spend, aiStatus, issuesToken, emailSignups, narwhal } = data;
  const maxDay = Math.max(...spend.byDay.map((d) => d.usd), 0.0001);

  return (
    <div>
      <h1>Status</h1>
      <p className="muted">Updated {when(data.generatedAt)}.</p>
      {aiStatus?.unavailable_since && (
        <div className="note-block"><p><strong>AI unavailable since {when(aiStatus.unavailable_since)}.</strong> {aiStatus.reason}</p></div>
      )}

      {issuesToken && (
        <p>
          GitHub issues token (budget alerts): expires {issuesToken.expires},{" "}
          <strong>{issuesToken.daysLeft > 0 ? `${issuesToken.daysLeft} days left` : "expired"}</strong>
          {issuesToken.daysLeft <= issuesToken.warnFrom ? ". Replace it soon." : "."}
          {!issuesToken.configured && <span className="muted"> GITHUB_ISSUES_TOKEN isn&apos;t set on this server.</span>}
        </p>
      )}

      <p>
        Email updates list: <strong>{emailSignups == null ? "not set up yet" : `${emailSignups.toLocaleString()} ${emailSignups === 1 ? "signup" : "signups"}`}</strong>
        <span className="muted"> (export with scripts/email-signups.mjs)</span>
      </p>

      <BetaSwitch initial={data.beta} />

      <h2>Problem reports</h2>
      {data.problemReports ? (data.problemReports.length ? (
        <Table
          head={["Sent", "Page", "Company", "Method", "Message"]}
          rows={data.problemReports.map((r) => [when(r.created_at), r.page, r.ticker || "—", r.method || "—", <span key="m" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.message}</span>])}
        />
      ) : <p className="muted">No reports yet.</p>) : <p className="muted">Not set up yet (apply migration 20261228000000_valuation_beta.sql).</p>}

      <h2>Narwhal API (public share prices)</h2>
      {(data.priceWarnings || []).map((w) => <p key={w} role="alert"><strong>Warning:</strong> {w}</p>)}
      {narwhal ? (
        <>
          <p>
            {narwhal.current.month}: <strong>{usd2(narwhal.current.usd)}</strong> of the {usd2(narwhal.capUsd)} limit ({pct(narwhal.share)}),
            {" "}{narwhal.current.prices.toLocaleString()} prices in {narwhal.current.requests.toLocaleString()} requests.
            {" "}Balance Narwhal last reported: {narwhal.current.balanceUsd == null ? "not yet" : usd2(narwhal.current.balanceUsd)}.
          </p>
          <p className="muted">
            {narwhal.stopped
              ? "The limit is reached: no prices are fetched until the free credit renews on the 1st (00:00 UTC). Pages show the last saved close with its date."
              : `Free credit: ${usd2(narwhal.freeUsd)} a month at ${usd2(narwhal.pricePerThousandUsd)} per 1,000 prices. Fetching stops at ${usd2(narwhal.capUsd)} or when the balance would fall below ${usd2(narwhal.floorUsd)}. No credit is ever bought.`}
          </p>
          {narwhal.history.length > 0 && (
            <Table head={["Month", "Used", "Prices", "Requests", "Stopped"]} rows={narwhal.history.map((h) => [h.month, usd2(h.usd), h.prices.toLocaleString(), h.requests.toLocaleString(), h.stoppedAt ? when(h.stoppedAt) : "—"])} />
          )}
        </>
      ) : <p className="muted">Not set up yet (apply migration 20261224000000_narwhal_prices.sql).</p>}

      <h2>Valuation red flags</h2>
      {data.valuationFlags ? (
        <>
          <p className="muted">
            {data.valuationFlags.open} open flags on {data.valuationFlags.companies} companies ({data.valuationFlags.hidden} hide a method).
            Raised when a company is opened; every method is run on its default assumptions.
            Second-source calls today: {data.secondSourceCallsToday ?? "—"} of 200 (financials.dev free plan: 250).
          </p>
          {data.valuationFlags.byCode.length > 0 && <Table head={["Flag", "Open"]} rows={data.valuationFlags.byCode.map((f) => [f.code, f.n])} />}
          {data.valuationFlags.rows.length ? (
            <Table
              head={["Company", "Method", "Flag", "Effect", "Message", "Last seen", "Cleared"]}
              rows={data.valuationFlags.rows.map((f) => [f.ticker, f.method || "data", f.code, f.severity === "hide" ? "hidden" : "note", f.message, when(f.last_seen), f.cleared_at ? when(f.cleared_at) : "—"])}
            />
          ) : <p className="muted">No flags yet.</p>}
        </>
      ) : <p className="muted">Not set up yet (apply migration 20261226000000_valuation_checks.sql).</p>}

      <h2>Recast figures (pipeline/recasts.json)</h2>
      {data.recasts?.length ? (
        <>
          <p className="muted">
            Hand-entered figures for companies after a spin-off. Remove an entry once the company files a 10-K after it: that 10-K restates the years on the new basis.
          </p>
          {data.recasts.some((r) => r.due) && (
            <p><strong>Remove from pipeline/recasts.json: {data.recasts.filter((r) => r.due).map((r) => r.ticker).join(", ")}</strong> (a newer 10-K has been filed).</p>
          )}
          <Table
            head={["Company", "Recast filing", "Latest 10-K", "Action"]}
            rows={data.recasts.map((r) => [r.ticker, `${r.recastFiled} (${r.accn})`, r.latest10k ?? "—", r.due ? "Remove the entry" : "Keep until the next 10-K"])}
          />
        </>
      ) : <p className="muted">No entries.</p>}

      <h2>Jobs</h2>
      <Table
        head={["Job", "Schedule", "Status", "Started", "Finished", "Companies updated", "Errors"]}
        rows={jobs.map((j) => [j.label, j.schedule ?? "—", <Pill key="s" status={j.run?.status} />, when(j.run?.started_at), when(j.run?.finished_at), j.run?.companies_updated ?? "—", j.run?.error_count ?? "—"])}
      />

      <h2>Health checks</h2>
      <p className="muted">Last run {when(health.runAt)}.</p>
      {health.checks.length ? (
        <Table head={["Check", "Status", "Result"]} rows={health.checks.map((c) => [c.id, <Pill key="s" status={c.status} />, c.summary])} />
      ) : <p className="muted">No health check has run yet.</p>}

      <h2>AI spend</h2>
      <MonthlyCap initial={data.aiMonth} />
      <p>
        Today: <strong>{usd(spend.budget.today)}</strong> of the {usd(spend.budget.usd)} daily budget ({pct(spend.budget.share)}).{" "}
        {spend.budget.paused ? "Non-essential features are paused until midnight UTC." : spend.budget.share >= spend.budget.alertAt ? "Over the alert level." : ""}
      </p>
      <p className="muted">
        Last {spend.byDay.length} days: {usd(spend.totalUsd)} over {spend.calls} calls, {spend.cached} answered from the cache, {spend.errors} errors.
        Escalation rate: {pct(spend.escalation.rate)} ({spend.escalation.escalated} of {spend.escalation.first} Haiku attempts retried on Sonnet).
      </p>

      <h3>By day</h3>
      <div role="table" aria-label="AI spend by day">
        {spend.byDay.map((d) => (
          <div role="row" key={d.day} title={`${d.day}: ${usd(d.usd)}, ${d.calls} calls`} style={{ display: "grid", gridTemplateColumns: "96px 1fr 90px", alignItems: "center", gap: 8, padding: "2px 0" }}>
            <span role="cell" className="muted">{d.day}</span>
            <span role="cell" style={{ height: 10, background: "#21262d", borderRadius: 4 }}>
              <span style={{ display: "block", height: 10, width: `${(d.usd / maxDay) * 100}%`, minWidth: d.usd ? 2 : 0, background: "#14b8a6", borderRadius: 4 }} />
            </span>
            <span role="cell" style={{ textAlign: "right" }}>{usd(d.usd)}</span>
          </div>
        ))}
      </div>

      <h3>By feature</h3>
      <Table head={["Feature", "Calls", "Spend"]} rows={spend.byFeature.map((f) => [f.feature, f.calls, usd(f.usd)])} />
      <h3>By model</h3>
      <Table head={["Model", "Calls", "Input tokens", "Cache reads", "Output tokens", "Spend"]} rows={spend.byModel.map((m) => [m.model === "cache" ? "Cache (no AI call)" : modelLabel(m.model), m.calls, m.input.toLocaleString(), m.cacheRead.toLocaleString(), m.output.toLocaleString(), usd(m.usd)])} />
      <h3>Escalation by task</h3>
      {spend.escalation.tasks.length ? (
        <Table head={["Task", "Haiku attempts", "Retried on Sonnet", "Rate"]} rows={spend.escalation.tasks.map((t) => [t.task, t.first, t.escalated, pct(t.rate)])} />
      ) : <p className="muted">No escalating calls yet.</p>}
    </div>
  );
}
