"use client";

import NotCovered from "../components/NotCovered";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { GROUPS } from "../../../lib/valuation/promises";
import { VIEW_LABELS, loadView, saveView, MAX_NOTES } from "../../../lib/valuation/managementViews";
import { managementTiles } from "../../../lib/valuation/managementTiles";
import { PROMISES_RECHECK, RECHECK_TEXT, shownResult, recheckTiles } from "../../../lib/valuation/promisesRecheck";
import { clearCache } from "../../../lib/clientCache";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import { useAgreement } from "../../components/Agreement";
import CompanySearch, { CommandPalette } from "../components/CompanySearch";
import CapitalSection from "./CapitalSection";
import SignInPrompt from "../components/SignInPrompt";
import Disclaimer from "../components/Disclaimer";
import useSignedIn from "../components/useSignedIn";
import useCompany from "../components/useCompany";
import useCachedJson from "../components/useCachedJson";
import { SkeletonLines } from "../components/Skeleton";
import { MetricStrip, Tabs, ProgressLine, SummaryCard } from "../components/report";
import { readProgress } from "../../../lib/progressStream";
import { ScoreCard, KeyLists, Overview, TrackerSources, Timeline, PromiseCard } from "./ManagementSections";

export { Overview, PromiseCard };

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
  const { company, notice } = useCompany(ticker, !!user);
  const { requireAgreement, markNeeded } = useAgreement();
  const mine = useManagementView(company?.cik, ticker);
  const q = `?ticker=${encodeURIComponent(ticker)}`;
  // The stored result shows at once (fresh=0 skips the SEC check); whether a
  // newer filing is out is checked afterwards, without holding the page.
  const { data, error: loadError, setData } = useCachedJson(ticker && user ? `/api/valuation/promises${q}&fresh=0` : null, { cacheKey: `${PROMISES_RECHECK ? "recheck" : "promises"}.${ticker}`, errorText: "Couldn't load the tracker." });
  const [stale, setStale] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [runError, setRunError] = useState(null);
  // Null while the results are being rechecked, whatever the browser saved.
  const result = shownResult(data);
  const hasResult = !!result;
  const recheck = <p className="muted">{RECHECK_TEXT}</p>;
  // Results this browser saved earlier are removed, not only left unshown.
  useEffect(() => {
    if (PROMISES_RECHECK) clearCache(window.localStorage, "promises.");
  }, []);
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

  if (notice) return <><CommandPalette onSelect={choose} /><NotCovered text={notice} /></>;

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
          {PROMISES_RECHECK
            ? <SummaryCard eyebrow="Track record" facts={[RECHECK_TEXT]} />
            : <ScoreCard result={result} loading={!data && !loadError} stale={stale} running={running} progress={progress} onRun={run} runError={runError} />}
          {company && <MetricStrip title="Management numbers" tiles={recheckTiles(managementTiles(company, result))} />}
          {!PROMISES_RECHECK && data && !result && (
            <section className="plan-card">
              <p>The tracker reads what {name}&apos;s leaders wrote over the last five years: yearly and quarterly reports, results announcements, letters to shareholders and investor presentations. It lists each thing they said they would do. Then it checks what happened, using the figures the company reported later.</p>
              <p className="muted">It looks back ten years when there are few recent promises. Running it uses 1 of your daily AI messages and takes a minute or two. The result is saved for everyone until the company files something new.</p>
              <button className="btn btn--primary" onClick={run} disabled={running}>{running ? "Reading…" : "Run the tracker"}</button>
              {running && <ProgressLine text={progress} />}
              {runError && <p className="val-error">{runError}</p>}
            </section>
          )}
          <Tabs label="Management details" tabs={[
            { id: "promises", label: "Promises", content: PROMISES_RECHECK ? recheck : result ? (
              <>
                {Object.keys(GROUPS).map((g) => <KeyLists key={g} group={g} promises={result.promises} mine={mine} />)}
                <p className="mt-see-all"><a className="text-link" href={`/valuation/management${q}&all=1`}>See all promises ({result.promises.length})</a></p>
              </>
            ) : data ? <p className="muted">No promises yet: the tracker hasn&apos;t run for this company.</p> : <SkeletonLines lines={4} label="Loading promises" /> },
            { id: "details", label: "Score details", content: PROMISES_RECHECK ? recheck : result ? <Overview result={result} /> : <p className="muted">The score shows up once the tracker has run.</p> },
            { id: "capital", label: "Cash and insiders", content: <CapitalSection ticker={ticker} /> },
            { id: "view", label: "Your view", content: (result || PROMISES_RECHECK) && company && mine.state !== "unavailable" ? <ViewPanel {...mine} promises={result?.promises || []} /> : <p className="muted">You can add your view and notes once the tracker has run.</p> },
            { id: "sources", label: "Sources", content: <TrackerSources result={result} ticker={ticker} note={PROMISES_RECHECK ? RECHECK_TEXT : null} /> },
          ]} />
        </>
      )}

      {PROMISES_RECHECK && showAll && (
        <>
          <p><a className="text-link" href={`/valuation/management${q}`}>← Back to the summary</a></p>
          {recheck}
        </>
      )}

      {result && showAll && (
        <>
          <p><a className="text-link" href={`/valuation/management${q}`}>← Back to the summary</a></p>
          <Timeline result={result} mine={mine} />
          {company && mine.state !== "unavailable" && <ViewPanel {...mine} promises={result.promises} />}
        </>
      )}
      <Disclaimer />
    </>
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
