"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { METRICS, STATUS, STATUS_ORDER, targetText, deadlineText, gapText, statusNote, formatValue, chainText, compactTarget, cantVerifyNote, originalJudgement,
  trackScore, headline, accuracyLine, revisionLine, mainLists, oneLiner, SCORE, GROUPS, promiseGroup, groupCounts, groupLine, dataReason } from "../../../lib/valuation/promises";
import { VIEW_LABELS, loadView, saveView, MAX_NOTES, MAX_PROMISE_NOTE } from "../../../lib/valuation/managementViews";
import { overdueUnconfirmed } from "../../../lib/valuation/dataset";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import { useAgreement } from "../../components/Agreement";
import CompanySearch, { CommandPalette } from "../components/CompanySearch";
import StatusBadge from "../components/StatusBadge";
import CapitalSection from "./CapitalSection";
import SignInPrompt from "../components/SignInPrompt";
import Disclaimer from "../components/Disclaimer";
import useSignedIn from "../components/useSignedIn";
import useCompany from "../components/useCompany";
import useCachedJson from "../components/useCachedJson";
import { SkeletonLines } from "../components/Skeleton";
import { MetricStrip, Tabs, SummaryCard, ProgressLine, GradeBadge, InfoTip } from "../components/report";
import { returnTile, leverageTile, shareChange5y, scoreGrade, gradePercentile, RULES } from "../../../lib/valuation/grades";
import { resolveBenchmark } from "../../../lib/market/sectors";
import { readProgress } from "../../../lib/progressStream";

// The user's own view and notes for one company, loaded from and saved to
// their account.
function useManagementView(cik, ticker) {
  const [view, setView] = useState({ view: null, notes: "", promiseNotes: {} });
  const [state, setState] = useState("loading");
  useEffect(() => {
    if (!cik) return;
    loadView(getSupabaseBrowserClient(), cik).then((v) => { setView(v); setState("ready"); }).catch(() => setState("unavailable"));
  }, [cik]);
  const save = useCallback(async (next) => {
    setView(next);
    setState("saving");
    try {
      await saveView(getSupabaseBrowserClient(), { cik, ticker, ...next });
      setState("saved");
    } catch {
      setState("error");
    }
  }, [cik, ticker]);
  return { view, setView, save, state };
}

const fmtDate = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—");
const PAGE = 40;

// The management promise tracker for one company. The main view shows
// results: the track record score and headline, then the most important
// promises kept and missed, then the user's own view and notes. "See all
// promises" opens the full timeline with filters (?all=1).
export default function ManagementClient() {
  const router = useRouter();
  const params = useSearchParams();
  const ticker = (params.get("ticker") || "").toUpperCase();
  const showAll = params.get("all") === "1";
  const { ready, user } = useSignedIn();
  const { company } = useCompany(ticker, !!user);
  const { requireAgreement, markNeeded } = useAgreement();
  const mine = useManagementView(company?.cik, ticker);
  const q = `?ticker=${encodeURIComponent(ticker)}`;
  // The stored result shows at once (fresh=0 skips the SEC check); whether a
  // newer filing is out is checked afterwards, without holding the page.
  const { data, error: loadError, setData } = useCachedJson(ticker && user ? `/api/valuation/promises${q}&fresh=0` : null, { cacheKey: `promises.${ticker}`, errorText: "Couldn't load the tracker." });
  const [stale, setStale] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [runError, setRunError] = useState(null);
  const [status, setStatus] = useState("all");
  const [metric, setMetric] = useState("all");
  const [group, setGroup] = useState("all");
  const [shown, setShown] = useState(PAGE);
  const hasResult = !!data?.result;
  useEffect(() => {
    setStale(false);
    if (!ticker || !user || !hasResult) return;
    let cancelled = false;
    fetch(`/api/valuation/promises${q}`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setStale(!!d.stale); }).catch(() => {});
    return () => { cancelled = true; };
  }, [ticker, user, q, hasResult]);

  const run = async () => {
    setRunning(true);
    setRunError(null);
    setProgress("Starting");
    try {
      const res = await fetch("/api/valuation/promises", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticker, stream: true }) });
      const { status: code, ok: good, body } = await readProgress(res, setProgress);
      if (code === 403 && body.code === "agreement_required") { markNeeded(); requireAgreement(); throw new Error(body.error); }
      if (!good) throw new Error(body.error || "Couldn't run the tracker.");
      if (body.result) { setData(body); setStale(!!body.stale); }
      // The saved result, with a note that a fresh run is paused for now.
      if (body.aiUnavailable && body.error) setRunError(body.error);
    } catch (err) {
      setRunError(err.message);
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const result = data?.result || null;
  const metricsPresent = useMemo(() => {
    const set = new Set((result?.promises || []).map((p) => p.metric));
    return Object.keys(METRICS).filter((k) => set.has(k));
  }, [result]);
  const matching = useMemo(() => (result?.promises || [])
    .filter((p) => (status === "all" || p.status === status) && (metric === "all" || p.metric === metric) && (group === "all" || promiseGroup(p) === group)), [result, status, metric, group]);
  // The timeline leads with promises that have a result; Can't verify ones
  // are collapsed into one group at the bottom (unless that's the filter).
  const collapse = status === "all";
  const list = useMemo(() => (collapse ? matching.filter((p) => p.status !== "cant-verify") : matching), [matching, collapse]);
  const unverified = useMemo(() => (collapse ? matching.filter((p) => p.status === "cant-verify") : []), [matching, collapse]);
  useEffect(() => { setShown(PAGE); }, [status, metric, group]);

  const choose = (r) => router.push(`/valuation/management?ticker=${encodeURIComponent(r.ticker)}`);
  if (ready && !user) return <SignInPrompt what="see the management promise tracker" />;
  if (!ticker) {
    return (
      <>
        <CommandPalette onSelect={choose} />
        <section className="val-hero">
          <div className="hero">
            <h1 className="display display--md">Management promise tracker</h1>
            <p className="lead">What a company&apos;s leaders said they would do, and whether they did it. Taken from the reports the company files with the SEC, the US market regulator.</p>
          </div>
          <div style={{ marginTop: "clamp(32px, 5vw, 64px)" }}><CompanySearch size="hero" autoFocus onSelect={choose} /></div>
        </section>
      </>
    );
  }

  const name = company?.name || result?.name || ticker;
  return (
    <>
      <CommandPalette onSelect={choose} />
      <header className="method-head">
        <a className="back-link" href={`/valuation${q}`}>← All methods</a>
        <div className="eyebrow">Management</div>
        <h1 className="display display--md">{name} <span className="mono co-ticker">{ticker}</span></h1>
        <p className="lead">What {name}&apos;s leaders said they would do over the last {result?.years === 10 ? "ten" : "five"} years, and whether they did it. Taken from the reports the company files with the SEC, the US market regulator. You decide what to make of it. <a className="text-link" href={`/valuation/management/how-it-works${q}`}>How the tracker works</a></p>
      </header>

      {loadError && <p className="val-error">{loadError}</p>}

      {!showAll && (
        <>
          <ScoreCard result={result} loading={!data && !loadError} stale={stale} running={running} progress={progress} onRun={run} runError={runError} />
          {company && <MetricStrip title="Management numbers" tiles={managementTiles(company, result)} />}
          {data && !result && (
            <section className="plan-card">
              <p>The tracker reads what {name}&apos;s leaders wrote over the last five years: yearly and quarterly reports, results announcements, letters to shareholders and investor presentations. It lists each thing they said they would do. Then it checks what happened, using the figures the company reported later.</p>
              <p className="muted">It looks back ten years when there are few recent promises. Running it uses 1 of your daily AI messages and takes a minute or two. The result is saved for everyone until the company files something new.</p>
              <button className="btn btn--primary" onClick={run} disabled={running}>{running ? "Reading…" : "Run the tracker"}</button>
              {running && <ProgressLine text={progress} />}
              {runError && <p className="val-error">{runError}</p>}
            </section>
          )}
          <Tabs label="Management details" tabs={[
            { id: "promises", label: "Promises", content: result ? (
              <>
                {Object.keys(GROUPS).map((g) => <KeyLists key={g} group={g} promises={result.promises} mine={mine} />)}
                <p className="mt-see-all"><a className="text-link" href={`/valuation/management${q}&all=1`}>See all promises ({result.promises.length})</a></p>
              </>
            ) : data ? <p className="muted">No promises yet: the tracker hasn&apos;t run for this company.</p> : <SkeletonLines lines={4} label="Loading promises" /> },
            { id: "details", label: "Score details", content: result ? <Overview result={result} /> : <p className="muted">The score shows up once the tracker has run.</p> },
            { id: "capital", label: "Cash and insiders", content: <CapitalSection ticker={ticker} /> },
            { id: "view", label: "Your view", content: result && company && mine.state !== "unavailable" ? <ViewPanel {...mine} promises={result.promises} /> : <p className="muted">You can add your view and notes once the tracker has run.</p> },
            { id: "sources", label: "Sources", content: <TrackerSources result={result} ticker={ticker} /> },
          ]} />
        </>
      )}

      {result && showAll && (
        <>
          <p><a className="text-link" href={`/valuation/management${q}`}>← Back to the summary</a></p>
          <section className="mt-timeline" aria-label="All promises">
            <h2 className="section-label">All promises</h2>
            <div className="mt-filters">
              <div className="mt-chips" role="group" aria-label="Filter by status">
                {["all", ...STATUS_ORDER].map((st) => (
                  <button key={st} className={`mt-chip ${status === st ? "is-on" : ""}`} aria-pressed={status === st} onClick={() => setStatus(st)}>
                    {st === "all" ? "All" : STATUS[st]} <span className="mt-chip-n">{st === "all" ? result.promises.length : result.record.counts[st] || 0}</span>
                  </button>
                ))}
              </div>
              <label className="mt-select">
                <span className="sr-only">Filter by group</span>
                <select value={group} onChange={(e) => setGroup(e.target.value)}>
                  <option value="all">Both groups</option>
                  {Object.entries(GROUPS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </label>
              <label className="mt-select">
                <span className="sr-only">Filter by metric</span>
                <select value={metric} onChange={(e) => setMetric(e.target.value)}>
                  <option value="all">All metrics</option>
                  {metricsPresent.map((m) => <option key={m} value={m}>{METRICS[m].label}</option>)}
                </select>
              </label>
            </div>
            {!matching.length && <p className="muted">{result.promises.length ? "No promises match these filters." : "No specific promises were found."}</p>}
            <ol className="mt-list">
              {list.slice(0, shown).map((p) => <PromiseCard key={p.id} p={p} {...noteProps(mine, p)} />)}
            </ol>
            {list.length > shown && <button className="btn" onClick={() => setShown(shown + PAGE)}>Show more ({list.length - shown} left)</button>}
            {unverified.length > 0 && (
              <details className="mt-unverified">
                <summary>
                  <span className="mt-unverified-title">Can&apos;t verify ({unverified.length})</span>
                  <span className="muted">{cantVerifyNote(unverified)}</span>
                </summary>
                <ol className="mt-list">
                  {unverified.map((p) => <PromiseCard key={p.id} p={p} {...noteProps(mine, p)} />)}
                </ol>
              </details>
            )}
          </section>
          {company && mine.state !== "unavailable" && <ViewPanel {...mine} promises={result.promises} />}
        </>
      )}
      <Disclaimer />
    </>
  );
}

const noteProps = (mine, p) => ({
  note: mine.state === "unavailable" ? null : mine.view.promiseNotes?.[p.id] || "",
  onNote: (text) => mine.save({ ...mine.view, promiseNotes: { ...mine.view.promiseNotes, [p.id]: text } }),
});

// The Score details tab: groups, overdue events, accuracy and revisions,
// and how the score is calculated.
export function Overview({ result }) {
  const score = trackScore(result.promises, { asOf: result.asOf });
  const acc = accuracyLine(result.promises, result.record);
  const rev = revisionLine(result.record);
  const groups = groupCounts(result.promises);
  const reason = result.dataReason ?? dataReason(result.name, result.promises);
  const overdue = overdueUnconfirmed(result.promises, new Date().toISOString().slice(0, 10));
  return (
    <section className="mt-overview">
      <div className="mt-head">
        {!score.enough && reason && <p className="mt-line mt-reason">{reason}</p>}
        <dl className="mt-groups">
          {Object.entries(groups).map(([k, g]) => <div key={k}><dt>{g.label}</dt><dd>{groupLine(g)}</dd></div>)}
        </dl>
        <p className="muted mt-line">One score covers both groups.{score.counts.older ? ` There were too few recent promises, so promises from up to ten years ago are included at half weight.` : ""}</p>
        {overdue.n > 0 && (
          <p className="mt-line muted">
            {overdue.n - overdue.withUpdate > 0 ? `${overdue.n - overdue.withUpdate} overdue with no update in the filings` : ""}
            {overdue.withUpdate > 0 ? `${overdue.n - overdue.withUpdate > 0 ? "; " : ""}${overdue.withUpdate} overdue where a later filing mentions a delay but not the result` : ""}
            . These don&apos;t count in the score: saying nothing is never counted as a miss.
          </p>
        )}
        {acc && <p className="mt-line">{acc}</p>}
        {rev && <p className="mt-line">{rev}</p>}
        <details className="mt-breakdown">
          <summary className="text-btn">How the score is calculated</summary>
          <ul>{score.lines.map((l) => <li key={l}>{l}</li>)}</ul>
          <p className="muted">Each promise with a result counts 1 if kept, 0.5 if partly kept and 0 if missed. A miss the company explains with a one-time event counts 0.5. Bigger and more recent promises count more. When a forecast changed, the result is judged 70% against the last forecast and 30% against the first. How close results came to the forecasts, and any forecast cuts, move the score by up to {SCORE.adjustmentCap} points. Landing far above a forecast counts the same as far below. Raising a forecast adds nothing. {SCORE.bands[0].min} and above is a {SCORE.bands[0].label.toLowerCase()}, {SCORE.bands[1].min} to {SCORE.bands[0].min - 1} a {SCORE.bands[1].label.toLowerCase()}, below {SCORE.bands[1].min} a {SCORE.bands[2].label.toLowerCase()}. The score only describes what the leaders said and what happened. <a className="text-link" href={`/valuation/management/how-it-works?ticker=${encodeURIComponent(result.ticker)}#score`}>More on the score</a></p>
        </details>
      </div>
    </section>
  );
}

// Top of the page: the score with its band (word, icon, colour), the
// headline and two plain lines. Technical detail is in the tabs.
function ScoreCard({ result, loading, stale, running, progress, onRun, runError }) {
  if (loading) return <SummaryCard eyebrow="Track record"><SkeletonLines lines={3} label="Loading the track record" /></SummaryCard>;
  if (!result) return null;
  const score = trackScore(result.promises, { asOf: result.asOf });
  const acc = accuracyLine(result.promises, result.record);
  const reason = result.dataReason ?? dataReason(result.name, result.promises);
  const facts = [headline(result.promises), acc, !score.enough ? reason : revisionLine(result.record)].filter(Boolean).slice(0, 3);
  const scoreBlock = score.enough ? (
    <>
      <span className="rpt-score-num">{score.score}</span>
      <span className="muted">out of 100</span>
      <span className="rpt-score-band"><GradeBadge grade={scoreGrade(score.band)} word={score.band} /><InfoTip text={RULES.scoreBands} label="How the score bands work" /></span>
    </>
  ) : (
    <>
      <span className="rpt-score-num">—</span>
      <span className="muted">Not enough promises with a result yet</span>
    </>
  );
  return (
    <SummaryCard eyebrow="Track record" score={scoreBlock} facts={facts}>
      <p className="muted rpt-meta">Read {result.filingsRead} filings from {fmtDate(result.firstFiled)} to {fmtDate(result.lastFiled)}. Updated {fmtDate(result.ranAt)}.</p>
      {stale && !running && (
        <p className="rpt-meta">The company has filed a new report since this was made. <button className="text-btn" onClick={onRun}>Update (uses 1 AI message)</button></p>
      )}
      {running && <ProgressLine text={progress} />}
      {runError && <p className="val-error">{runError}</p>}
    </SummaryCard>
  );
}

// The colored strip: the score in its own bands, then business numbers.
function managementTiles(c, result) {
  const score = result ? trackScore(result.promises, { asOf: result.asOf }) : null;
  const fcf = c.m && Number.isFinite(c.m.fcf_ttm) && c.m.revenue_ttm > 0 ? c.m.fcf_ttm / c.m.revenue_ttm : null;
  const fcfBench = resolveBenchmark(c.stats || [], c, "fcf_margin");
  const sc = shareChange5y(c);
  return [
    { id: "score", label: "Track record score", value: score?.enough ? `${score.score} / 100` : "—", grade: score?.enough ? scoreGrade(score.band) : null, word: score?.enough ? score.band : undefined, detail: score?.enough ? "How many promises they kept. Big and recent ones count more." : result ? "Not enough promises with a result yet." : "The tracker hasn't run yet.", rule: RULES.scoreBands },
    returnTile({ ret: c.m?.roic, hurdle: c.is_financial ? c.discount?.costOfEquity : c.discount?.wacc, isFinancial: !!c.is_financial, period: "last 12 months" }),
    { id: "fcf", label: "Free cash flow margin", value: fcf === null ? "—" : `${(fcf * 100).toFixed(1)}%`, grade: gradePercentile(fcf, fcfBench), detail: fcfBench ? `Similar companies: ${(fcfBench.median * 100).toFixed(1)}%.` : "No comparison yet.", rule: `Free cash flow is the cash left after paying for running and investing in the business. This is that cash as a share of sales. ${RULES.peerPercentile(fcfBench ? `similar companies (${fcfBench.group_name}, ${fcfBench.n} companies)` : "similar companies")}` },
    leverageTile(c),
    { id: "shares", label: "Number of shares, 5 years", value: sc ? `${sc.value >= 0 ? "+" : "−"}${Math.abs(sc.value * 100).toFixed(1)}%` : "—", grade: null, detail: sc ? (sc.value < -0.005 ? `Fewer shares than in ${sc.from}, so each share owns a bigger slice.` : sc.value > 0.005 ? `More shares than in ${sc.from}, so each share owns a smaller slice.` : `About the same number of shares as in ${sc.from}.`) : "Not enough history.", rule: "Shown for context, not graded. Buying back shares and issuing new ones are covered in Cash and insiders." },
  ].filter((t) => !(c.is_financial && t.id === "fcf"));
}

function TrackerSources({ result, ticker }) {
  return (
    <section>
      {result ? <p>Read {result.filingsRead} reports filed with the SEC from {fmtDate(result.firstFiled)} to {fmtDate(result.lastFiled)}: yearly and quarterly reports (10-K and 10-Q), results announcements, letters to shareholders (proxy statements) and investor presentations. The latest results cover the period that ended {fmtDate(result.asOf)}.</p> : <p className="muted">The tracker hasn&apos;t run for this company yet.</p>}
      <p className="muted">Every promise links to the report it came from, in the Promises tab. How the company spent its cash comes from its financial statements. Trades by insiders (its leaders and board) come from Form 4, the report they must file when they trade the company&apos;s shares.</p>
      <p><a className="text-link" href={`/valuation/management/how-it-works?ticker=${encodeURIComponent(ticker)}`}>How the tracker works</a></p>
    </section>
  );
}

// "Biggest promises kept" and "Biggest promises missed": one line each,
// tap to expand the quote, guidance chain, evidence and sources.
function KeyLists({ group, promises, mine }) {
  const mine_ = promises.filter((p) => promiseGroup(p) === group);
  const { kept, missed } = mainLists(mine_);
  const block = (title, items, empty) => (
    <section className="mt-key" aria-label={title}>
      <h2 className="section-label">{title}</h2>
      {items.length ? (
        <ul className="mt-key-list">
          {items.map((p) => <KeyItem key={p.id} p={p} mine={mine} />)}
        </ul>
      ) : <p className="muted">{empty}</p>}
    </section>
  );
  return (
    <section className="mt-group" aria-label={GROUPS[group]}>
      <h2 className="mt-group-title">{GROUPS[group]}</h2>
      {mine_.length ? (
        <div className="mt-keys">
          {block("Kept", kept, "None yet.")}
          {block("Missed or partly kept", missed, "None missed so far.")}
        </div>
      ) : <p className="muted">None found in the filings read.</p>}
    </section>
  );
}

function KeyItem({ p, mine }) {
  const { promised, happened } = oneLiner(p);
  return (
    <li>
      <details className="mt-item">
        <summary>
          <StatusBadge status={p.status} />
          <span className="mt-item-text"><span className="mt-item-promised">{promised}</span> <span className="mt-item-arrow" aria-hidden="true">→</span> <span className="mt-item-happened">{happened}</span>{p.oneTime || p.rebased ? <span className="mt-item-flag"> · one-time event</span> : null}<Flags p={p} /></span>
        </summary>
        <PromiseBody p={p} {...noteProps(mine, p)} />
      </details>
    </li>
  );
}

// The user's own view of management and notes, saved to their account.
export function ViewPanel({ view, setView, save, state, promises }) {
  const noted = Object.keys(view.promiseNotes || {}).filter((id) => promises.some((p) => p.id === id)).length;
  return (
    <section className="mt-view plan-card">
      <h2 className="section-label">Your view of the leaders</h2>
      <div className="mt-seg" role="radiogroup" aria-label="Your view of management">
        {Object.entries(VIEW_LABELS).map(([k, label]) => (
          <button key={k} role="radio" aria-checked={view.view === k} className={`mt-seg-btn ${view.view === k ? "is-on" : ""}`} onClick={() => save({ ...view, view: view.view === k ? null : k })}>{label}</button>
        ))}
      </div>
      <label className="mt-notes">
        <span className="muted">Your notes (only you can see these)</span>
        <textarea rows={4} maxLength={MAX_NOTES} value={view.notes} onChange={(e) => setView({ ...view, notes: e.target.value })} onBlur={() => save(view)} placeholder="What stands out to you about whether the leaders do what they say?" />
      </label>
      <p className="muted" aria-live="polite">
        {state === "saving" ? "Saving…" : state === "saved" ? "Saved to your account." : state === "error" ? "Couldn't save. Please try again." : ""}
        {noted ? ` ${noted} promise note${noted === 1 ? "" : "s"}.` : ""}
      </p>
    </section>
  );
}

function Evidence({ p }) {
  const items = p.evidence || [];
  return (
    <div className="mt-evidence">
      <h3 className="section-label">What happened</h3>
      {items.map((e, i) => (e.kind === "sec-data" ? (
        <p key={i} className="mt-ev">
          <span className="mt-ev-figure">{e.label}: <span className="num">{formatValue(e.value, e.unit)}</span></span>
          <span className="muted"> From the figures the company reported to the SEC{e.url ? <>, <a className="text-link" href={e.url} target="_blank" rel="noopener noreferrer">open the report ↗</a></> : ""}.</span>
        </p>
      ) : (
        <blockquote key={i} className="mt-ev mt-ev-quote">
          “{e.quote}”
          <footer className="muted">{e.label}, filed {fmtDate(e.filed)} · <a className="text-link" href={e.url} target="_blank" rel="noopener noreferrer">SEC filing ↗</a></footer>
        </blockquote>
      )))}
      {p.actual && p.actual.source === "filing" && <p className="muted">Reported figure: <span className="num">{formatValue(p.actual.value, p.actual.unit)}</span>, as quoted above.</p>}
      {gapText(p) && <p className="mt-gap">{gapText(p)}.</p>}
      {statusNote(p) && <p className="muted">{statusNote(p)}</p>}
      {p.rebased && (
        <div className="mt-onetime">
          <p className="mt-onetime-label">Forecast changed to leave out a one-time event</p>
          <p className="muted">Before the period ended, the company changed this forecast to leave out the {p.rebased.item}. The result above leaves it out too. The figure that includes it is in the same report.</p>
          <blockquote className="mt-ev mt-ev-quote">
            “{p.rebased.quote}”
            <footer className="muted">{p.rebased.label}, filed {fmtDate(p.rebased.filed)} · <a className="text-link" href={p.rebased.url} target="_blank" rel="noopener noreferrer">SEC filing ↗</a></footer>
          </blockquote>
        </div>
      )}
      {p.oneTime && (
        <div className="mt-onetime">
          <p className="mt-onetime-label">{p.oneTime.source === "reconciliation" ? "One-time event, from the table where the company adjusts its official figures" : "One-time event, as the company explains it"}</p>
          <blockquote className="mt-ev mt-ev-quote">
            “{p.oneTime.quote}”
            <footer className="muted">{p.oneTime.label}, filed {fmtDate(p.oneTime.filed)} · <a className="text-link" href={p.oneTime.url} target="_blank" rel="noopener noreferrer">SEC filing ↗</a></footer>
          </blockquote>
          {p.oneTime.note && <p className="muted">{p.oneTime.note}</p>}
        </div>
      )}
    </div>
  );
}

function PromiseNote({ saved, onSave }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return (
      <div className="mt-pnote">
        {saved && <p className="mt-pnote-text">Your note: {saved}</p>}
        <button className="text-btn" onClick={() => { setText(saved); setOpen(true); }}>{saved ? "Edit note" : "Add a note"}</button>
      </div>
    );
  }
  return (
    <div className="mt-pnote">
      <textarea rows={2} maxLength={MAX_PROMISE_NOTE} value={text} onChange={(e) => setText(e.target.value)} aria-label="Your note on this promise" autoFocus />
      <div className="mt-pnote-actions">
        <button className="btn btn--primary" onClick={() => { onSave(text.trim()); setOpen(false); }}>Save note</button>
        <button className="text-btn" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

// Every guidance step for this figure, oldest first, each linked to its filing.
function GuidanceChain({ p }) {
  return (
    <div className="mt-chain">
      <p className="mt-chain-line">{chainText(p)}</p>
      <ol className="mt-chain-steps">
        {p.chain.map((s, i) => (
          <li key={`${s.accession}-${i}`}>
            <span className="mt-chain-what">{i === 0 ? "Forecast" : s.change[0].toUpperCase() + s.change.slice(1)} <span className="num">{compactTarget(s.target)}</span></span>
            <span className="muted"> · {fmtDate(s.date)} · <a className="text-link" href={s.url} target="_blank" rel="noopener noreferrer">{s.label} ↗</a>{s.reaffirmed ? ` · repeated ${s.reaffirmed === 1 ? "once" : `${s.reaffirmed} times`}` : ""}</span>
            {i < p.chain.length - 1 && <span className="mt-chain-quote">“{s.quote}”</span>}
          </li>
        ))}
      </ol>
      {(() => {
        const o = originalJudgement(p);
        return o ? (
          <p className="mt-chain-line muted">
            Against the first forecast ({compactTarget(o.target)}, {fmtDate(o.date)}): {STATUS[o.status]}. The score counts the last forecast 70% and the first 30%.
          </p>
        ) : null;
      })()}
    </div>
  );
}

export function PromiseCard({ p, note, onNote }) {
  return (
    <li className="mt-card">
      <div className="mt-card-head">
        <StatusBadge status={p.status} />
        <span className="mt-metric">{METRICS[p.metric]?.label || "Other"}</span>
        <span className="muted">Said {fmtDate(p.dateMade)} in <a className="text-link" href={p.filing.url} target="_blank" rel="noopener noreferrer">{p.filing.label} ↗</a></span>
        <Flags p={p} />
      </div>
      <PromiseBody p={p} note={note} onNote={onNote} />
    </li>
  );
}

// Incentive pay goal, older than five years, made under the previous CEO.
function Flags({ p }) {
  const f = [p.source === "proxy" ? "bonus goal" : null, p.older ? "over five years old, counts half" : null, p.previousCeo ? "made under the previous CEO" : null].filter(Boolean);
  return f.length ? <span className="mt-item-flag"> · {f.join(" · ")}</span> : null;
}

// The quote, guidance chain, repeats, facts, evidence and the user's note.
function PromiseBody({ p, note, onNote }) {
  return (
    <div className="mt-body">
      <p className="muted mt-body-said">Said {fmtDate(p.dateMade)} in <a className="text-link" href={p.filing.url} target="_blank" rel="noopener noreferrer">{p.filing.label} ↗</a></p>
      <blockquote className="mt-quote">“{p.quote}”</blockquote>
      {p.chain?.length > 1 && <GuidanceChain p={p} />}
      {p.repeats?.length > 0 && (
        <p className="muted mt-repeats">
          Repeated in {p.repeats.map((r, i) => (
            <span key={`${r.accession}-${i}`}>{i ? ", " : ""}<a className="text-link" href={r.url} target="_blank" rel="noopener noreferrer">{r.label} ({fmtDate(r.date)})</a></span>
          ))}.
        </p>
      )}
      <dl className="mt-facts">
        {targetText(p) && <div><dt>Target</dt><dd className="num">{targetText(p)}</dd></div>}
        <div><dt>Deadline</dt><dd>{deadlineText(p)}</dd></div>
        <div><dt>Report number</dt><dd className="mono mt-accn">{p.filing.accession}</dd></div>
      </dl>
      {p.status !== "too-early" || p.evidence?.length ? <Evidence p={p} /> : <p className="muted">{statusNote(p)}</p>}
      {note !== null && <PromiseNote saved={note} onSave={onNote} />}
    </div>
  );
}
