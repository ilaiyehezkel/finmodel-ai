"use client";

import NotCovered from "../components/NotCovered";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { MOAT_NOTE } from "../../../lib/valuation/moatContent";
import { headlineFacts, GOODWILL_EXPLAINED } from "../../../lib/valuation/moat";
import { OVERALL_CHOICES, MAX_NOTE, loadMoatView, saveMoatView, viewOutdated, hasView } from "../../../lib/valuation/moatViews";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import { useAgreement } from "../../components/Agreement";
import CompanySearch, { CommandPalette } from "../components/CompanySearch";
import SignInPrompt from "../components/SignInPrompt";
import Disclaimer from "../components/Disclaimer";
import useSignedIn from "../components/useSignedIn";
import useCompany from "../components/useCompany";
import useCachedJson from "../components/useCachedJson";
import { SkeletonLines } from "../components/Skeleton";
import { MetricStrip, Tabs, Glossed } from "../components/report";
import { businessTiles, moatReturns } from "../../../lib/valuation/grades";
import { readProgress } from "../../../lib/progressStream";
import { Advantages, NoSign, Numbers, TypeDetails, EvidenceMeta, fmtDate } from "./MoatSections";

export { Advantages, NoSign, Numbers };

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

// Evidence for and against a lasting competitive advantage. Top: where an
// advantage could come from and what could weaken it (written from the
// quotes, each linked to them), then whether the numbers back it up, then
// the kinds with no clear sign. No counts of quotes for and against: risk
// sections always make "against" look longer. The user records their own
// view; FinModel doesn't give one.
export default function MoatClient() {
  const router = useRouter();
  const ticker = (useSearchParams().get("ticker") || "").toUpperCase();
  const { ready, user } = useSignedIn();
  const { company, notice } = useCompany(ticker, !!user);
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
      if (!good) throw new Error(body.error || "Couldn't read the reports.");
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
            <p className="lead">A moat is a lasting advantage that keeps rivals from taking a company&apos;s customers, like a moat around a castle. See where one could come from, using the company&apos;s own numbers and yearly reports. You decide what to make of it.</p>
          </div>
          <div style={{ marginTop: "clamp(32px, 5vw, 64px)" }}><CompanySearch size="hero" autoFocus onSelect={choose} /></div>
        </section>
      </>
    );
  }

  if (notice) return <><CommandPalette onSelect={choose} /><NotCovered text={notice} /></>;

  const name = company?.name || ticker;
  const n = data?.numbers;
  const ev = data?.evidence;
  const used = new Set(); // each finance term gets its tooltip once per page
  return (
    <>
      <CommandPalette onSelect={choose} />
      <header className="method-head">
        <a className="back-link" href={`/valuation${q}`}>← All methods</a>
        <div className="eyebrow">Moat</div>
        <h1 className="display display--md">{name} <span className="mono co-ticker">{ticker}</span></h1>
        <p className="lead"><Glossed text={MOAT_NOTE} used={used} /></p>
      </header>

      {loadError && <p className="val-error">{loadError}</p>}

      <Advantages evidence={ev} loaded={!!data} reading={reading} progress={progress} readError={readError} read={read} name={name} />

      <section className="moat-backup" aria-labelledby="moat-numbers-title">
        <h2 id="moat-numbers-title" className="section-label">Do the numbers back it up?</h2>
        <p className="muted">A lasting advantage usually shows up in the numbers: profits well above what the money costs, and margins that hold steady for years.</p>
        {n ? <ul className="rpt-facts">{headlineFacts(n).map((f) => <li key={f}><Glossed text={`${f}.`} used={used} /></li>)}</ul> : !loadError && <SkeletonLines lines={3} label="Loading the numbers" />}
        {n && !n.isFinancial && <p className="muted moat-gw-explain"><Glossed text={`${GOODWILL_EXPLAINED.with} ${GOODWILL_EXPLAINED.without}`} used={used} /></p>}
        {company && <MetricStrip title="Business numbers" tiles={businessTiles(company, n ? moatReturns(n) : {})} />}
      </section>

      {ev && <NoSign evidence={ev} />}

      <Tabs label="Moat details" tabs={[
        { id: "evidence", label: "All quotes", content: (
          <>
            {ev && reading && <p className="note-block">Updating the quotes from the latest annual report. What you see is from the last read.</p>}
            {ev && readError && <p className="val-error">{readError}</p>}
            {ev ? <TypeDetails evidence={ev} mine={mine} tenKFiled={data.latestTenK?.filed} /> : <p className="muted">The annual reports haven&apos;t been read yet. Use the button at the top of the page.</p>}
          </>
        ) },
        { id: "details", label: "Details", content: n ? <Numbers n={n} /> : <SkeletonLines lines={4} label="Loading the numbers" /> },
        { id: "view", label: "Your view", content: data && company && mine.state !== "unavailable" ? <ViewPanel {...mine} tenKFiled={data.latestTenK?.filed} /> : <p className="muted">Your view can&apos;t be loaded right now.</p> },
        { id: "sources", label: "Sources", content: (
          <>
            {ev ? <EvidenceMeta evidence={ev} /> : <p className="muted">The annual reports haven&apos;t been read for this company yet.</p>}
            {ev?.filings?.length > 0 && (
              <ul className="moat-lines">{ev.filings.map((f) => <li key={f.accession}><a className="text-link" href={f.url} target="_blank" rel="noopener noreferrer">Annual report (10-K) for {f.fiscalYear}, filed {fmtDate(f.filed)} ↗</a></li>)}</ul>
            )}
            <p className="muted">The numbers come from the financial statements the company files with the SEC (the US market regulator). What the money costs is an industry estimate by Aswath Damodaran, a finance professor at NYU (January 2026).</p>
            <p className="muted moat-note">{MOAT_NOTE}</p>
          </>
        ) },
      ]} />
      <Disclaimer />
    </>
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
