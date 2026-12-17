"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { MOAT_TYPES, MOAT_NOTE, NO_EVIDENCE, FINANCIAL_NOTE, SECTIONS } from "../../../lib/valuation/moatContent";
import { headlineFacts, trendText, fmt } from "../../../lib/valuation/moat";
import { byType, changeText, SHOWN_PER_SIDE } from "../../../lib/valuation/moatEvidence";
import { TYPE_CHOICES, OVERALL_CHOICES, MAX_NOTE, loadMoatView, saveMoatView, viewOutdated, hasView } from "../../../lib/valuation/moatViews";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import { useAgreement } from "../../components/Agreement";
import CompanySearch, { CommandPalette } from "../components/CompanySearch";
import SignInPrompt from "../components/SignInPrompt";
import Disclaimer from "../components/Disclaimer";
import useSignedIn from "../components/useSignedIn";
import useCompany from "../components/useCompany";
import useCachedJson from "../components/useCachedJson";
import { SkeletonLines } from "../components/Skeleton";
import { MetricStrip, Tabs, SummaryCard, ProgressLine } from "../components/report";
import { businessTiles, moatReturn } from "../../../lib/valuation/grades";
import { readProgress } from "../../../lib/progressStream";

const fmtDate = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—");
const ok = (v) => typeof v === "number" && Number.isFinite(v);

// The user's own view, loaded from and saved to their account.
function useMoatView(cik, ticker) {
  const [view, setView] = useState({ types: {}, overall: null, note: "", tenKFiled: null, updatedAt: null });
  const [state, setState] = useState("loading");
  useEffect(() => {
    if (!cik) return;
    loadMoatView(getSupabaseBrowserClient(), cik).then((v) => { setView(v); setState("ready"); }).catch(() => setState("unavailable"));
  }, [cik]);
  const save = useCallback(async (next, tenKFiled) => {
    setView(next);
    setState("saving");
    try {
      const saved = await saveMoatView(getSupabaseBrowserClient(), { cik, ticker, ...next, tenKFiled });
      setView((v) => ({ ...v, tenKFiled: saved.tenKFiled, updatedAt: saved.updatedAt }));
      setState("saved");
    } catch {
      setState("error");
    }
  }, [cik, ticker]);
  return { view, setView, save, state };
}

// Evidence for and against a durable competitive advantage. Top: three
// headline facts, then the five moat type cards with evidence counts, then
// details that expand. The user records their own view; FinModel doesn't.
export default function MoatClient() {
  const router = useRouter();
  const ticker = (useSearchParams().get("ticker") || "").toUpperCase();
  const { ready, user } = useSignedIn();
  const { company } = useCompany(ticker, !!user);
  const { requireAgreement, markNeeded } = useAgreement();
  const mine = useMoatView(company?.cik, ticker);
  const q = `?ticker=${encodeURIComponent(ticker)}`;
  // Stored evidence and code-only numbers: a saved copy shows at once, the
  // fresh one replaces it. Reading filings (AI) never blocks the page.
  const { data, error: loadError, setData } = useCachedJson(ticker && user ? `/api/valuation/moat${q}` : null, { cacheKey: `moat.${ticker}`, errorText: "Couldn't load the moat page." });
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [readError, setReadError] = useState(null);
  const autoRefreshed = useRef(false);
  useEffect(() => { autoRefreshed.current = false; }, [ticker]);
  const read = useCallback(async () => {
    setReading(true);
    setReadError(null);
    setProgress("Starting");
    try {
      const res = await fetch("/api/valuation/moat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticker, stream: true }) });
      const { status, ok: good, body } = await readProgress(res, setProgress);
      if (status === 403 && body.code === "agreement_required") { markNeeded(); requireAgreement(); throw new Error(body.error); }
      if (!good) throw new Error(body.error || "Couldn't read the filings.");
      setData((d) => ({ ...d, evidence: body.evidence ?? d?.evidence, stale: !!body.stale }));
      if (body.aiUnavailable && body.error) setReadError(body.error);
    } catch (err) {
      setReadError(err.message);
    } finally {
      setReading(false);
      setProgress(null);
    }
  }, [ticker, markNeeded, requireAgreement, setData]);

  // A newer 10-K since the evidence was read: refresh it now (no AI message used).
  useEffect(() => {
    if (data?.evidence && data.stale && !autoRefreshed.current) { autoRefreshed.current = true; read(); }
  }, [data, read]);

  const choose = (r) => router.push(`/valuation/moat?ticker=${encodeURIComponent(r.ticker)}`);
  if (ready && !user) return <SignInPrompt what="see the moat page" />;
  if (!ticker) {
    return (
      <>
        <CommandPalette onSelect={choose} />
        <section className="val-hero">
          <div className="hero">
            <h1 className="display display--md">Moat</h1>
            <p className="lead">Evidence for and against a durable competitive advantage, from a company&apos;s figures and annual reports. You make the call.</p>
          </div>
          <div style={{ marginTop: "clamp(32px, 5vw, 64px)" }}><CompanySearch size="hero" autoFocus onSelect={choose} /></div>
        </section>
      </>
    );
  }

  const name = company?.name || ticker;
  const n = data?.numbers;
  return (
    <>
      <CommandPalette onSelect={choose} />
      <header className="method-head">
        <a className="back-link" href={`/valuation${q}`}>← All methods</a>
        <div className="eyebrow">Moat</div>
        <h1 className="display display--md">{name} <span className="mono co-ticker">{ticker}</span></h1>
        <p className="lead">{MOAT_NOTE}</p>
      </header>

      {loadError && <p className="val-error">{loadError}</p>}

      <SummaryCard eyebrow="Moat at a glance">
        {n ? <ul className="rpt-facts">{headlineFacts(n).map((f) => <li key={f}>{f}.</li>)}</ul> : !loadError && <SkeletonLines lines={3} label="Loading the headline facts" />}
        {data && <EvidenceLine evidence={data.evidence} reading={reading} />}
        {reading && <ProgressLine text={progress} />}
      </SummaryCard>

      {company && <MetricStrip title="Business numbers" tiles={businessTiles(company, { returns: n ? moatReturn(n) : null })} />}

      <Tabs label="Moat details" tabs={[
        { id: "evidence", label: "Evidence", content: (
          <>
            <TypeCards evidence={data?.evidence} />
            {data && !data.evidence && (
              <section className="plan-card">
                <p>FinModel reads the Business, Risk Factors and MD&amp;A sections of {name}&apos;s latest 10-K, plus what changed from the two before it, and collects quotes that point for or against each kind of advantage. Every quote is checked word for word against the filing.</p>
                <p className="muted">Reading uses 1 of your daily AI messages and can take a minute or two. The result is saved for everyone and refreshed when a new 10-K comes out.</p>
                <button className="btn btn--primary" onClick={read} disabled={reading}>{reading ? "Reading…" : "Read the filings"}</button>
                {readError && <p className="val-error">{readError}</p>}
              </section>
            )}
            {data?.evidence && (reading || readError) && (
              <div className="note-block">
                {reading && <p>A newer 10-K is out. Reading it now; the evidence below is from the previous one.</p>}
                {readError && <p className="val-error">{readError}</p>}
              </div>
            )}
            {data && <TypeDetails evidence={data.evidence} mine={mine} tenKFiled={data.latestTenK?.filed} />}
          </>
        ) },
        { id: "details", label: "Details", content: n ? <Numbers n={n} /> : <SkeletonLines lines={4} label="Loading the numbers" /> },
        { id: "view", label: "Your view", content: data && company && mine.state !== "unavailable" ? <ViewPanel {...mine} tenKFiled={data.latestTenK?.filed} /> : <p className="muted">Your view can&apos;t be loaded right now.</p> },
        { id: "sources", label: "Sources", content: (
          <>
            {data?.evidence ? <EvidenceMeta evidence={data.evidence} /> : <p className="muted">The filings haven&apos;t been read for this company yet.</p>}
            {data?.evidence?.filings?.length > 0 && (
              <ul className="moat-lines">{data.evidence.filings.map((f) => <li key={f.accession}><a className="text-link" href={f.url} target="_blank" rel="noopener noreferrer">10-K for fiscal {f.fiscalYear}, filed {fmtDate(f.filed)} ↗</a></li>)}</ul>
            )}
            <p className="muted">The numbers come from the company&apos;s XBRL financial statements filed with the SEC. The cost of capital is Aswath Damodaran&apos;s industry estimate (January 2026).</p>
            <p className="muted moat-note">{MOAT_NOTE}</p>
          </>
        ) },
      ]} />
      <Disclaimer />
    </>
  );
}

function EvidenceLine({ evidence, reading }) {
  if (!evidence) return <p className="muted">{reading ? "Reading the annual reports now." : "The annual reports haven't been read yet: see the Evidence tab."}</p>;
  const g = Object.values(byType(evidence.items));
  const forN = g.reduce((t, x) => t + x.for.length, 0);
  const againstN = g.reduce((t, x) => t + x.against.length, 0);
  return <p className="muted">From the annual reports: {forN} quote{forN === 1 ? "" : "s"} pointing to a lasting advantage and {againstN} pointing against one, across five kinds of advantage.</p>;
}

// ── Moat type cards ─────────────────────────────────────────────

function TypeCards({ evidence }) {
  const grouped = useMemo(() => byType(evidence?.items), [evidence]);
  return (
    <section className="moat-cards" aria-label="The five kinds of advantage">
      {MOAT_TYPES.map((t) => {
        const g = grouped[t.id];
        return (
          <a key={t.id} className="moat-card" href={`#moat-${t.id}`}>
            <span className="moat-card-name">{t.name}</span>
            <span className="moat-card-counts">
              {evidence ? <><span className="num">{g.for.length}</span> for · <span className="num">{g.against.length}</span> against</> : <span className="muted">Filings not read yet</span>}
            </span>
          </a>
        );
      })}
    </section>
  );
}

function TypeDetails({ evidence, mine, tenKFiled }) {
  const grouped = useMemo(() => byType(evidence?.items), [evidence]);
  return (
    <section className="moat-types" aria-label="Evidence by kind of advantage">
      <h2 className="section-label">Evidence by kind of advantage</h2>
      {MOAT_TYPES.map((t) => (
        <details key={t.id} id={`moat-${t.id}`} className="moat-type">
          <summary>
            <span className="moat-type-name">{t.name}</span>
            {evidence && <span className="muted"> {grouped[t.id].for.length} for · {grouped[t.id].against.length} against</span>}
            {mine.view.types?.[t.id] && <span className="moat-type-mine"> · Your view: {TYPE_CHOICES[mine.view.types[t.id]]}</span>}
          </summary>
          <div className="moat-type-body">
            <p>{t.plain}</p>
            <p className="muted"><strong>Example:</strong> {t.example}</p>
            <p className="muted"><strong>In the numbers:</strong> {t.numbers}</p>
            {evidence && (
              <div className="moat-sides">
                <EvidenceList title="Evidence for" items={grouped[t.id].for} />
                <EvidenceList title="Evidence against" items={grouped[t.id].against} />
              </div>
            )}
            {mine.state !== "unavailable" && (
              <div className="moat-choice">
              <span className="muted">Your view:</span>
              <div className="mt-seg" role="radiogroup" aria-label={`Your view: ${t.name}`}>
                {Object.entries(TYPE_CHOICES).map(([k, label]) => {
                  const on = mine.view.types?.[t.id] === k;
                  return (
                    <button key={k} role="radio" aria-checked={on} className={`mt-seg-btn ${on ? "is-on" : ""}`}
                      onClick={() => { const types = { ...mine.view.types }; if (on) delete types[t.id]; else types[t.id] = k; mine.save({ ...mine.view, types }, tenKFiled); }}>{label}</button>
                  );
                })}
              </div>
              </div>
            )}
          </div>
        </details>
      ))}
    </section>
  );
}

function EvidenceList({ title, items }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, SHOWN_PER_SIDE);
  return (
    <div className="moat-side">
      <h3 className="section-label">{title}</h3>
      {!items.length && <p className="muted">{NO_EVIDENCE}</p>}
      <ul className="moat-ev-list">
        {shown.map((it) => (
          <li key={it.id} className="moat-ev">
            {it.point && <p className="moat-ev-point">{it.point}</p>}
            <blockquote className="moat-ev-quote">“{it.quote}”</blockquote>
            <p className="muted moat-ev-src">
              {SECTIONS[it.section] || "10-K"}, 10-K for fiscal {it.fiscalYear}, filed {fmtDate(it.filed)} · <a className="text-link" href={it.url} target="_blank" rel="noopener noreferrer">filing ↗</a>
              {changeText(it) ? ` · ${changeText(it)}` : ""}
            </p>
          </li>
        ))}
      </ul>
      {items.length > SHOWN_PER_SIDE && <button className="text-btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show more (${items.length - SHOWN_PER_SIDE})`}</button>}
    </div>
  );
}

function EvidenceMeta({ evidence }) {
  if (!evidence.filings?.length) return <p className="muted">No 10-K filings were found for this company.</p>;
  return (
    <p className="muted moat-meta">
      Read {evidence.filings.map((f) => `the fiscal ${f.fiscalYear} 10-K (filed ${fmtDate(f.filed)})`).join(", ")}. Older 10-Ks contribute only what the latest one no longer says. Updated {fmtDate(evidence.ranAt)}.
    </p>
  );
}

// ── The numbers ─────────────────────────────────────────────────

function Numbers({ n }) {
  const s = n.returns.summary;
  const fin = n.isFinancial;
  const key = fin ? "roe" : "roic";
  const group = n.peers?.group;
  const groupName = group ? (group.level === "group" ? `the ${group.name} group` : `its ${group.level} (${group.name})`) : null;
  const margin = (label, st, peer) => st && (
    <li>
      <strong>{label}:</strong> averaged {fmt.pct1(st.mean)} over {st.n} years (from {fmt.pct1(st.min)} to {fmt.pct1(st.max)}, typical swing {fmt.pct1(st.sd)}), {trendText(st.slope)}; latest {fmt.pct1(st.latest)}.
      {peer ? <> Median for {groupName}: <span className="num">{fmt.pct1(peer.median)}</span> across {peer.n} {peer.n === 1 ? "company" : "companies"} with over $1B of revenue (latest twelve months). <details className="moat-peers"><summary className="text-btn">Peers counted</summary>{peer.peers.map((p) => `${p.ticker} ${fmt.pct1(p.value)}`).join(" · ")}</details></> : " No peer median available."}
    </li>
  );
  const r = n.reinvestment;
  return (
    <section className="moat-numbers">
      <h2 className="section-label">The numbers behind the headline facts</h2>
      {fin && <p className="note-block">{FINANCIAL_NOTE}</p>}
      {n.notes.map((x) => <p key={x.id} className="note-block">{x.text}</p>)}

      <h3 className="section-label">{fin ? "Return on equity" : "Return on invested capital"}</h3>
      {n.hurdle ? <p className="muted">Compared with a {n.hurdle.label} of {fmt.pct1(n.hurdle.value)}: {n.hurdle.reason} Today&apos;s estimate is used for every year.</p> : <p className="muted">No {fin ? "cost of equity" : "cost of capital"} is available for this company.</p>}
      {s && s.usable > 0 && <p>{s.measure} beat the {s.hurdleLabel} in {s.beat} of {s.usable} years, by {fmt.pct1(s.avgSpread)} a year on average{s.skipped.length ? ` (${s.skipped.length} year${s.skipped.length === 1 ? "" : "s"} left out, below)` : ""}.</p>}
      <div className="table-scroll">
        <table className="moat-table">
          <thead>
            <tr>{fin ? <><th>Fiscal year</th><th>Net income</th><th>Average equity</th><th>Return on equity</th></> : <><th>Fiscal year</th><th>NOPAT</th><th>Invested capital (avg.)</th><th>ROIC</th><th>Tax rate used</th></>}</tr>
          </thead>
          <tbody>
            {n.returns.years.map((y) => (
              <tr key={y.end}>
                <td>{y.fiscalYear}</td>
                {fin ? <><td className="num">{fmt.money(y.netIncome)}</td><td className="num">{fmt.money(y.avgEquity)}</td></> : <><td className="num">{fmt.money(y.nopat)}</td><td className="num">{fmt.money(y.investedCapital)}</td></>}
                <td className="num">{ok(y[key]) ? <>{fmt.pct1(y[key])}{y.note ? "†" : ""}</> : <span className="muted" title={y.unreliable}>not shown</span>}</td>
                {!fin && <td className="num">{fmt.pct0(y.taxRate)}{y.taxSource === "fallback" ? "*" : ""}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s?.skipped.length > 0 && <ul className="muted">{s.skipped.map((x) => <li key={x.year}>Fiscal {x.year} not shown: {x.why}.</li>)}</ul>}
      {n.returns.years.some((y) => y.note) && <ul className="muted">{n.returns.years.filter((y) => y.note).map((y) => <li key={y.end}>† Fiscal {y.fiscalYear} {y.note}.</li>)}</ul>}
      {!fin && n.returns.years.some((y) => y.taxSource === "fallback") && <p className="muted">* The effective tax rate was missing or distorted that year, so 21% is used.</p>}
      {!fin && <p className="muted">NOPAT is operating income after tax (effective rate, kept between 0% and 35%). Invested capital is equity plus debt plus operating lease liabilities, minus cash and short-term investments, averaged over the start and end of the year.{n.returns.years.some((y) => y.leaseInterest > 0) ? ` Because leases count as capital, the interest part of lease cost (start-of-year lease liabilities × a ${fmt.pct1(n.leaseDebtCost)} pre-tax cost of debt) is added back to operating income.` : ""}</p>}

      <h3 className="section-label">Margins</h3>
      <ul className="moat-lines">
        {margin("Gross margin", n.margins.gross, n.peers?.gross)}
        {margin("Operating margin", n.margins.operating, n.peers?.operating)}
        {!n.margins.gross && <li className="muted">Gross profit isn&apos;t reported, which is common for service companies and banks.</li>}
        {!n.margins.operating && n.margins.net && margin("Net margin", n.margins.net, null)}
      </ul>
      <div className="table-scroll">
        <table className="moat-table">
          <thead><tr><th>Fiscal year</th><th>Gross margin</th><th>Operating margin</th><th>Capex ÷ revenue</th><th>R&amp;D ÷ revenue</th></tr></thead>
          <tbody>
            {n.margins.years.map((m, i) => (
              <tr key={m.end}>
                <td>{m.fiscalYear}</td>
                <td className="num">{ok(m.gross) ? fmt.pct1(m.gross) : "—"}</td>
                <td className="num">{ok(m.operating) ? fmt.pct1(m.operating) : "—"}</td>
                <td className="num">{ok(m.capex) ? fmt.pct1(m.capex) : "—"}</td>
                <td className="num">{ok(r.years[i]?.rnd) ? fmt.pct1(r.years[i].rnd) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {n.margins.grossFixes?.length > 0 && <p className="muted">Gross margin is revenue minus cost of sales ({n.margins.grossTag}) every year. {n.margins.grossFixes.map((f) => `Fiscal ${f.fiscalYear}'s filing tagged a different gross profit figure (${fmt.pct1(f.stored)}); on the same definition it's ${fmt.pct1(f.used)}.`).join(" ")}</p>}

      <h3 className="section-label">Pricing power</h3>
      <p>{n.pricing.available ? n.pricing.text : `Can't be checked: ${n.pricing.why}.`}</p>
      <p className="muted">Costs rose fast from 2021 to 2023. A company that can raise prices without losing customers keeps its gross margin steady through a period like that.</p>

      <h3 className="section-label">Reinvestment</h3>
      <p>
        Capital spending averaged {ok(r.capexAvg5) ? fmt.pct1(r.capexAvg5) : "—"} of revenue over the last five years
        {r.rndReported ? `; research and development ${ok(r.rndAvg5) ? fmt.pct1(r.rndAvg5) : "—"}` : "; research and development isn't reported separately"}.
      </p>
    </section>
  );
}

// ── The user's own view ─────────────────────────────────────────

function ViewPanel({ view, setView, save, state, tenKFiled }) {
  const outdated = viewOutdated(view, tenKFiled);
  return (
    <section className="mt-view plan-card">
      <h2 className="section-label">Your view</h2>
      <p className="muted">Only you can see this. Pick a view for each kind of advantage above, and an overall one here.</p>
      <div className="mt-seg" role="radiogroup" aria-label="Your overall view">
        {Object.entries(OVERALL_CHOICES).map(([k, label]) => (
          <button key={k} role="radio" aria-checked={view.overall === k} className={`mt-seg-btn ${view.overall === k ? "is-on" : ""}`} onClick={() => save({ ...view, overall: view.overall === k ? null : k }, tenKFiled)}>{label}</button>
        ))}
      </div>
      <label className="mt-notes">
        <span className="muted">Your note (optional)</span>
        <textarea rows={4} maxLength={MAX_NOTE} value={view.note} onChange={(e) => setView({ ...view, note: e.target.value })} onBlur={() => save(view, tenKFiled)} placeholder="What convinces you, and what would change your mind?" />
      </label>
      {hasView(view) && view.updatedAt && <p className="muted">Your view was saved {fmtDate(view.updatedAt)}.</p>}
      {outdated && <p className="note-block">A newer 10-K (filed {fmtDate(tenKFiled)}) has come out since you saved your view. You may want to look again.</p>}
      <p className="muted" aria-live="polite">{state === "saving" ? "Saving…" : state === "saved" ? "Saved to your account." : state === "error" ? "Couldn't save. Please try again." : ""}</p>
    </section>
  );
}
