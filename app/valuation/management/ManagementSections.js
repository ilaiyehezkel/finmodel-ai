"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { METRICS, STATUS, STATUS_ORDER, targetText, deadlineText, gapText, statusNote, formatValue, chainText, compactTarget, cantVerifyNote, originalJudgement,
  trackScore, headline, accuracyLine, revisionLine, mainLists, oneLiner, SCORE, GROUPS, promiseGroup, groupCounts, groupLine, dataReason, noScoreReason, statusCounts, NO_SCORE_TEXT, overCeiling, underPreviousCeo, metricLabel, unitNote } from "../../../lib/valuation/promises";
import { MAX_PROMISE_NOTE } from "../../../lib/valuation/managementViews";
import { overdueUnconfirmed } from "../../../lib/valuation/dataset";
import StatusBadge from "../components/StatusBadge";
import { SkeletonLines } from "../components/Skeleton";
import { SummaryCard, ProgressLine, GradeBadge, InfoTip } from "../components/report";
import { scoreGrade, RULES } from "../../../lib/valuation/grades";

// The parts of the Management page that only show data they're given: no
// requests and no sign-in, so the public demo (app/demo) shows the same
// thing. `mine` is the signed-in user's view and notes; without it, nothing
// about notes is shown.

const fmtDate = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—");
const PAGE = 40;

// True where no score is shown (the public demo): counts stand in its place,
// and nothing says how a promise weighs in it.
export const ScoreHidden = createContext(false);

// Every promise, with filters. The signed-in page shows it with ?all=1.
export function Timeline({ result, mine = null }) {
  const [status, setStatus] = useState("all");
  const [metric, setMetric] = useState("all");
  const [group, setGroup] = useState("all");
  const [shown, setShown] = useState(PAGE);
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

  return (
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
            {metricsPresent.map((m) => <option key={m} value={m}>{metricLabel(result.promises.find((p) => p.metric === m) || { metric: m })}</option>)}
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
  );
}

const noteProps = (mine, p) => (!mine ? { note: null } : {
  note: mine.state === "unavailable" ? null : mine.view.promiseNotes?.[p.id] || "",
  onNote: (text) => mine.save({ ...mine.view, promiseNotes: { ...mine.view.promiseNotes, [p.id]: text } }),
});

// The Score details tab: groups, overdue events, accuracy and revisions,
// and how the score is calculated.
export function Overview({ result, howTo = true }) {
  const hidden = useContext(ScoreHidden);
  const score = trackScore(result.promises, { asOf: result.asOf });
  const acc = accuracyLine(result.promises, result.record);
  const rev = revisionLine(result.record);
  const groups = groupCounts(result.promises);
  const reason = result.dataReason ?? dataReason(result.name, result.promises);
  const overdue = overdueUnconfirmed(result.promises, new Date().toISOString().slice(0, 10));
  return (
    <section className="mt-overview">
      <div className="mt-head">
        {!hidden && !score.enough && reason && <p className="mt-line mt-reason">{reason}</p>}
        {hidden && <p className="mt-line mt-reason">{NO_SCORE_TEXT}</p>}
        <dl className="mt-groups">
          {Object.entries(groups).map(([k, g]) => <div key={k}><dt>{g.label}</dt><dd>{groupLine(g)}</dd></div>)}
        </dl>
        {!hidden && <p className="muted mt-line">One score covers both groups.{score.counts.older ? ` There were too few recent promises, so promises from up to ten years ago are included at half weight.` : ""}</p>}
        {overdue.n > 0 && (
          <p className="mt-line muted">
            {overdue.n - overdue.withUpdate > 0 ? `${overdue.n - overdue.withUpdate} overdue with no update in the filings` : ""}
            {overdue.withUpdate > 0 ? `${overdue.n - overdue.withUpdate > 0 ? "; " : ""}${overdue.withUpdate} overdue where a later filing mentions a delay but not the result` : ""}
            {hidden ? ". These aren't counted as kept or missed: saying nothing is never counted as a miss." : ". These don't count in the score: saying nothing is never counted as a miss."}
          </p>
        )}
        {!hidden && acc && <p className="mt-line">{acc}</p>}
        {rev && <p className="mt-line">{rev}</p>}
        {!hidden && <details className="mt-breakdown">
          <summary className="text-btn">How the score is calculated</summary>
          <ul>{score.lines.map((l) => <li key={l}>{l}</li>)}</ul>
          <p className="muted">Each promise with a result counts 1 if kept, 0.5 if partly kept and 0 if missed. A miss the company explains with a one-time event counts 0.5. Bigger and more recent promises count more. When a forecast changed, the result is judged 70% against the last forecast and 30% against the first. How close results came to the forecasts, and any forecast cuts, move the score by up to {SCORE.adjustmentCap} points. Landing far above a forecast counts the same as far below. Raising a forecast adds nothing. {SCORE.bands[0].min} and above is a {SCORE.bands[0].label.toLowerCase()}, {SCORE.bands[1].min} to {SCORE.bands[0].min - 1} a {SCORE.bands[1].label.toLowerCase()}, below {SCORE.bands[1].min} a {SCORE.bands[2].label.toLowerCase()}. The score only describes what the leaders said and what happened.{howTo && <> <a className="text-link" href={`/valuation/management/how-it-works?ticker=${encodeURIComponent(result.ticker)}#score`}>More on the score</a></>}</p>
        </details>}
      </div>
    </section>
  );
}

// Top of the page: the score with its band (word, icon, colour), the
// headline and two plain lines. Technical detail is in the tabs.
export function ScoreCard({ result, loading = false, stale = false, running, progress, onRun, runError }) {
  const hidden = useContext(ScoreHidden);
  if (loading) return <SummaryCard eyebrow="Track record"><SkeletonLines lines={3} label="Loading the track record" /></SummaryCard>;
  if (!result) return null;
  const score = trackScore(result.promises, { asOf: result.asOf });
  const acc = accuracyLine(result.promises, result.record);
  const reason = result.dataReason ?? dataReason(result.name, result.promises);
  const facts = (hidden ? [NO_SCORE_TEXT, headline(result.promises), revisionLine(result.record)] : score.enough ? [headline(result.promises), acc, revisionLine(result.record)] : [noScoreReason(result.name || result.ticker, result.promises), reason, headline(result.promises)]).filter(Boolean).slice(0, 3);
  const scoreBlock = hidden ? (
    <>
      {statusCounts(result.promises).map((c) => <span key={c.status} className="muted"><span className="num">{c.n}</span> {c.label}</span>)}
    </>
  ) : score.enough ? (
    <>
      <span className="rpt-score-num">{score.score}</span>
      <span className="muted">out of 100</span>
      <span className="rpt-score-band"><GradeBadge grade={scoreGrade(score.band)} word={score.band} /><InfoTip text={RULES.scoreBands} label="How the score bands work" /></span>
    </>
  ) : (
    <>
      <span className="muted">No score</span>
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

export function TrackerSources({ result, ticker, howTo = true, note = null }) {
  return (
    <section>
      {note ? <p>{note}</p> : result ? <p>Read {result.filingsRead} reports filed with the SEC from {fmtDate(result.firstFiled)} to {fmtDate(result.lastFiled)}: yearly and quarterly reports (10-K and 10-Q), results announcements, letters to shareholders (proxy statements) and investor presentations. The latest results cover the period that ended {fmtDate(result.asOf)}.</p> : <p className="muted">The tracker hasn&apos;t run for this company yet.</p>}
      <p className="muted">{note ? "" : "Every promise links to the report it came from, in the Promises tab. "}How the company spent its cash comes from its financial statements. Trades by insiders (its leaders and board) come from Form 4, the report they must file when they trade the company&apos;s shares.</p>
      {howTo && <p><a className="text-link" href={`/valuation/management/how-it-works?ticker=${encodeURIComponent(ticker)}`}>How the tracker works</a></p>}
    </section>
  );
}

// "Biggest promises kept" and "Biggest promises missed": one line each,
// tap to expand the quote, guidance chain, evidence and sources.
export function KeyLists({ group, promises, mine = null }) {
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
          “{e.quote}”{unitNote(e.quote, p.target)}
          {e.kind === "company"
            ? <footer className="muted">{e.label}, {fmtDate(e.filed)} · <a className="text-link" href={e.url} target="_blank" rel="noopener noreferrer">Company presentation, not an SEC filing ↗</a></footer>
            : <footer className="muted">{e.label}, filed {fmtDate(e.filed)} · <a className="text-link" href={e.url} target="_blank" rel="noopener noreferrer">SEC filing ↗</a></footer>}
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
            “{p.rebased.quote}”{unitNote(p.rebased.quote, p.target)}
            <footer className="muted">{p.rebased.label}, filed {fmtDate(p.rebased.filed)} · <a className="text-link" href={p.rebased.url} target="_blank" rel="noopener noreferrer">SEC filing ↗</a></footer>
          </blockquote>
        </div>
      )}
      {p.oneTime && (
        <div className="mt-onetime">
          <p className="mt-onetime-label">{p.oneTime.source === "reconciliation" ? "One-time event, from the table where the company adjusts its official figures" : "One-time event, as the company explains it"}</p>
          <blockquote className="mt-ev mt-ev-quote">
            “{p.oneTime.quote}”{unitNote(p.oneTime.quote, p.target)}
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
  const hidden = useContext(ScoreHidden);
  return (
    <div className="mt-chain">
      <p className="mt-chain-line">{chainText(p)}</p>
      <ol className="mt-chain-steps">
        {p.chain.map((s, i) => (
          <li key={`${s.accession}-${i}`}>
            <span className="mt-chain-what">{i === 0 ? "Forecast " : !s.said ? `${s.change[0].toUpperCase()}${s.change.slice(1)} ` : /^\d/.test(s.said) ? "" : "Then "}<span className={s.said ? undefined : "num"}>{s.said || compactTarget(s.target)}</span></span>
            <span className="muted"> · {fmtDate(s.date)} · <a className="text-link" href={s.url} target="_blank" rel="noopener noreferrer">{s.label} ↗</a>{s.reaffirmed && !s.noRepeat ? ` · repeated ${s.reaffirmed === 1 ? "once" : `${s.reaffirmed} times`}` : ""}</span>
            {i < p.chain.length - 1 && <span className="mt-chain-quote">“{s.quote}”{unitNote(s.quote, s.target)}</span>}
          </li>
        ))}
      </ol>
      {(() => {
        const o = originalJudgement(p);
        return o ? (
          <p className="mt-chain-line muted">
            Against the first forecast ({p.chain[0].against || compactTarget(o.target)}, {fmtDate(o.date)}): {STATUS[o.status]}.{overCeiling(p, o.target) ? ` ${overCeiling(p, o.target)}` : ""}{hidden ? "" : " The score counts the last forecast 70% and the first 30%."}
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
        <span className="mt-metric">{metricLabel(p)}{p.about ? ` · ${p.about}` : ""}</span>
        <span className="muted">Said {fmtDate(p.dateMade)} in <a className="text-link" href={p.filing.url} target="_blank" rel="noopener noreferrer">{p.filing.label} ↗</a></span>
        <Flags p={p} />
      </div>
      <PromiseBody p={p} note={note} onNote={onNote} />
    </li>
  );
}

// Incentive pay goal, older than five years, made under the previous CEO.
function Flags({ p }) {
  const hidden = useContext(ScoreHidden);
  const f = [p.source === "proxy" ? "bonus goal" : null, p.older ? (hidden ? "over five years old" : "over five years old, counts half") : null, underPreviousCeo(p) ? "made under the previous CEO" : null].filter(Boolean);
  return f.length ? <span className="mt-item-flag"> · {f.join(" · ")}</span> : null;
}

// The quote, guidance chain, repeats, facts, evidence and the user's note.
function PromiseBody({ p, note, onNote }) {
  return (
    <div className="mt-body">
      <p className="muted mt-body-said">Said {fmtDate(p.dateMade)} in <a className="text-link" href={p.filing.url} target="_blank" rel="noopener noreferrer">{p.filing.label} ↗</a></p>
      <blockquote className="mt-quote">“{p.quote}”{unitNote(p.quote, p.target)}</blockquote>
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
