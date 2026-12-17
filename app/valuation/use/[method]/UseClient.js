"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { METHOD_BY_ID } from "../../../../lib/valuation/content";
import {
  methodAvailability, unavailableResult, runComparison, runDcf, runReverseDcf, runForwardPe, runDdm, runCyclePe,
  runTotalPayout, runJustifiedPb, COMPARISON,
} from "../../../../lib/valuation/compute";
import { defaultsFor } from "../../../../lib/valuation/assumptions";
import { useAgreement } from "../../../components/Agreement";
import { saveResult, RUNS_KEY, addRun } from "../../../../lib/valuation/saved";
import { getSupabaseBrowserClient } from "../../../../lib/supabase/client";
import { CompanySkeleton, SkeletonLines } from "../../components/Skeleton";
import CompanySearch, { CommandPalette } from "../../components/CompanySearch";
import { price as fmtPrice } from "../../../../lib/valuation/wording";
import ResultView from "../../components/ResultView";
import AssumptionEditor, { DdmEditor, JpbEditor } from "../../components/AssumptionEditor";
import SignInPrompt from "../../components/SignInPrompt";
import useSignedIn from "../../components/useSignedIn";
import useCompany from "../../components/useCompany";
import { downloadResult } from "../../components/download";
import { ProgressLine } from "../../components/report";

// Methods whose assumptions the AI can suggest. DCF, reverse DCF and Model
// Forward P/E share one set; the payout and book-value methods have their own.
const AI_METHODS = new Set(["dcf", "reverse-dcf", "forward-pe", "ddm", "total-payout", "justified-pb"]);
const OWN_KIND = new Set(["ddm", "total-payout", "justified-pb"]);
const kindFor = (method) => (OWN_KIND.has(method) ? method : "dcf");
const STORE_NAME = { dcf: "Assumptions", ddm: "Ddm", "total-payout": "TotalPayout", "justified-pb": "JustifiedPb" };
const ASSUMPTIONS_KEY = (t, method) => `finmodel.valuation${STORE_NAME[kindFor(method)]}.${t}`;
const RUN = { dcf: runDcf, "reverse-dcf": runReverseDcf, "forward-pe": runForwardPe, ddm: runDdm, "total-payout": runTotalPayout, "justified-pb": runJustifiedPb };

// What each method asks the AI for, in plain words.
const PLAN_TEXT = {
  dcf: (n) => `This method needs assumptions about the next five years: revenue growth, profit margin, a discount rate (WACC) and long-term growth. FinModel can suggest them from ${n}'s own history, its sector, and its latest guidance and news, citing a source for each.`,
  ddm: (n) => `This method needs three assumptions: how fast the dividend grows for five years, how fast it grows after that, and the cost of equity (the yearly return shareholders expect). FinModel can suggest them from ${n}'s dividend history and latest guidance, citing a source for each.`,
  "total-payout": (n) => `This method needs three assumptions: how fast the cash returned to shareholders (dividends plus buybacks) grows for five years, how fast it grows after that, and the cost of equity. FinModel can suggest them from ${n}'s payout history and latest guidance, citing a source for each.`,
  "justified-pb": (n) => `This method needs two assumptions: the cost of equity (the yearly return shareholders expect) and how fast book value grows. ${n}'s return on equity comes from its filings and fades toward its industry's median over 10 years. FinModel can suggest the two rates, citing a source for each.`,
};
const SOURCE_TEXT = {
  dcf: ["AI-suggested assumptions, from the company's history, sector, guidance and news.", "Based on the company's own history (no AI)."],
  ddm: ["AI-suggested assumptions, from the company's dividend history and guidance.", "Based on the company's own dividend history (no AI)."],
  "total-payout": ["AI-suggested assumptions, from the company's payout history and guidance.", "Based on the company's own payout history (no AI)."],
  "justified-pb": ["AI-suggested assumptions, from the company's return on equity and guidance.", "Based on the company's own return on equity (no AI)."],
};

function readJSON(storage, key) {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
}

export default function UseClient({ method }) {
  const router = useRouter();
  const ticker = (useSearchParams().get("ticker") || "").toUpperCase();
  const meta = METHOD_BY_ID[method];
  const { ready, user } = useSignedIn();
  const { company, error, loading } = useCompany(ticker, !!user);
  const [peers, setPeers] = useState(null);       // price-to-book peer lists
  const [plan, setPlan] = useState(null);         // { assumptions, reasons, source, notice }
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState(null);
  const [saveState, setSaveState] = useState(null);
  const [track, setTrack] = useState({});        // guidance record from the promise tracker
  const { status: agreement, requireAgreement, markNeeded } = useAgreement();
  const kind = kindFor(method);

  // Using a method is the moment the Terms and Privacy agreement is asked
  // for (browsing doesn't need it). Results stay hidden until agreed.
  useEffect(() => {
    if (user && agreement === "needed") requireAgreement();
  }, [user, agreement, requireAgreement]);
  const blocked = !!user && agreement === "needed";

  // Assumptions chosen for this company earlier in the session (AI or
  // history), so DCF, reverse DCF and forward P/E share one AI call.
  useEffect(() => {
    setPlan(company ? readJSON(sessionStorage, ASSUMPTIONS_KEY(company.ticker, method)) : null);
    setSaveState(null);
  }, [company, method]);

  useEffect(() => {
    if (!company || method !== "pb" || !company.is_financial) return;
    Promise.all(["industry", "sector"].map((level) =>
      fetch(`/api/valuation/peers?ticker=${encodeURIComponent(company.ticker)}&method=pb&level=${level}`).then((r) => r.json())))
      .then(([ind, sec]) => setPeers({ industry: ind.peers || [], sector: sec.peers || [] }))
      .catch(() => setPeers({ industry: [], sector: [] }));
  }, [company, method]);

  // The management promise tracker's stored guidance record, shown next to
  // the DCF defaults it relates to. Stored result only: no AI, no message.
  useEffect(() => {
    setTrack({});
    if (!company || kind !== "dcf" || !AI_METHODS.has(method)) return;
    let cancelled = false;
    fetch(`/api/valuation/promises?ticker=${encodeURIComponent(company.ticker)}&fresh=0`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.result?.dcf) setTrack(d.result.dcf); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [company, kind, method]);

  const updatePlan = (next) => {
    setPlan(next);
    sessionStorage.setItem(ASSUMPTIONS_KEY(company.ticker, method), JSON.stringify(next));
  };

  const askAI = async () => {
    setPlanBusy(true);
    setPlanError(null);
    try {
      const res = await fetch("/api/valuation/assumptions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticker: company.ticker, kind }),
      });
      const data = await res.json();
      if (res.status === 403 && data.code === "agreement_required") { markNeeded(); requireAgreement(); throw new Error(data.error); }
      if (!res.ok) throw new Error(data.error || "Couldn't prepare assumptions.");
      updatePlan({ assumptions: data.assumptions, reasons: data.reasons, citations: data.citations || {}, sourcesUsed: data.sourcesUsed || [], source: data.source, notice: data.notice || null });
    } catch (err) {
      setPlanError(err.message);
    } finally {
      setPlanBusy(false);
    }
  };

  // Never wait on AI: until the user asks for AI suggestions (or edits),
  // the method runs on the company's own history, computed in the browser.
  const usable = !!company && AI_METHODS.has(method) && methodAvailability(company, method).ok;
  const activePlan = useMemo(() => plan || (usable ? { ...defaultsFor(kind, company), source: "history", notice: null } : null), [plan, usable, kind, company]);

  const result = useMemo(() => {
    if (!company || blocked) return null;
    const avail = methodAvailability(company, method);
    if (!avail.ok) return unavailableResult(company, method, avail.reason);
    if (COMPARISON[method]) {
      if (method === "pb" && !peers) return null;
      return runComparison(company, method, { peers });
    }
    if (method === "cycle-pe") return runCyclePe(company);
    if (!activePlan) return null;
    const r = RUN[method](company, activePlan);
    return activePlan.citations ? { ...r, extra: { ...r.extra, citations: activePlan.citations } } : r;
  }, [company, method, peers, activePlan, blocked]);

  // Keep the latest run per method for the summary view.
  useEffect(() => {
    if (!result || result.unavailable) return;
    const t = setTimeout(() => {
      const key = RUNS_KEY(result.ticker);
      localStorage.setItem(key, JSON.stringify(addRun(readJSON(localStorage, key) || [], result)));
    }, 300);
    return () => clearTimeout(t);
  }, [result]);

  const onSave = async () => {
    setSaveState("saving");
    try {
      await saveResult(getSupabaseBrowserClient(), result);
      setSaveState("saved");
    } catch (err) {
      setSaveState(`error:${err.message || "Couldn't save."}`);
    }
  };

  const q = ticker ? `?ticker=${encodeURIComponent(ticker)}` : "";
  const choose = (r) => router.push(`/valuation/use/${method}?ticker=${encodeURIComponent(r.ticker)}`);
  const actions = result && (
    <div className="action-bar">
      {!result.unavailable && (
        <button className="btn btn--primary" onClick={onSave} disabled={saveState === "saving" || saveState === "saved"}>
          {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Save"}
        </button>
      )}
      <a className="btn" href={`/valuation${q}`}>Try another method</a>
      {!result.unavailable && <a className="btn" href={`/valuation/summary${q}`}>Summary</a>}
      {!result.unavailable && <button className="btn" onClick={() => downloadResult(result)}>Excel</button>}
      {saveState === "saved" && <a className="text-btn" href="/valuation/saved">See saved valuations</a>}
      {saveState?.startsWith("error:") && <span className="val-error">{saveState.slice(6)}</span>}
    </div>
  );

  const editable = usable && !!activePlan;
  const plan_ = activePlan;
  const aiOffer = editable && plan_.source !== "ai" && (
    <section className="plan-card">
      <p>These assumptions start from {company.name}&apos;s own history (no AI). {PLAN_TEXT[kind](company.name)}</p>
      <div className="action-bar">
        <button className="btn btn--primary" onClick={askAI} disabled={planBusy}>
          {planBusy ? "Suggesting assumptions…" : "Suggest assumptions (uses AI, 1 message)"}
        </button>
      </div>
      {planBusy && <ProgressLine text="Reading the latest guidance and news, then suggesting rates" />}
      {planError && <div className="val-error">{planError}</div>}
    </section>
  );
  const editor = editable && (
    <>
      {aiOffer}
      {plan_.notice && <div className="note-block"><p>{plan_.notice}</p></div>}
      {kind === "ddm" || kind === "total-payout" ? (
        <DdmEditor
          payout={kind === "total-payout"}
          assumptions={plan_.assumptions}
          reasons={plan_.reasons}
          citations={plan_.citations}
          sourceText={SOURCE_TEXT[kind][plan_.source === "ai" ? 0 : 1]}
          onChange={(a) => updatePlan({ ...plan_, assumptions: a })}
        />
      ) : kind === "justified-pb" ? (
        <JpbEditor
          assumptions={plan_.assumptions}
          reasons={plan_.reasons}
          citations={plan_.citations}
          sourceText={SOURCE_TEXT[kind][plan_.source === "ai" ? 0 : 1]}
          onChange={(a) => updatePlan({ ...plan_, assumptions: a })}
        />
      ) : (
        <AssumptionEditor
          assumptions={plan_.assumptions}
          reasons={plan_.reasons}
          citations={plan_.citations}
          showGrowth={method !== "reverse-dcf"}
          track={track}
          trackHref={`/valuation/management?ticker=${encodeURIComponent(company.ticker)}`}
          sourceText={SOURCE_TEXT.dcf[plan_.source === "ai" ? 0 : 1]}
          onChange={(a) => updatePlan({ ...plan_, assumptions: a })}
        />
      )}
      {method === "reverse-dcf" && <p className="muted">Revenue growth isn&apos;t editable here: it&apos;s what this method solves for.</p>}
    </>
  );

  const sourcesUsed = editable && plan_.sourcesUsed?.length > 0 && (
        <div className="sources-used">
          <h3 className="eyebrow">Sources FinModel read</h3>
          <ul>{plan_.sourcesUsed.map((src) => <li key={src.id}><span className="mono">{src.id}</span> <a className="text-link" href={src.url} target="_blank" rel="noopener noreferrer">{src.title} ↗</a></li>)}</ul>
          <p className="muted">These only inform the rates. Every financial figure comes from SEC filings.</p>
        </div>
  );

  return (
    <>
      <CommandPalette onSelect={choose} />
      <header className="method-head">
        <a className="back-link" href={`/valuation${q}`}>← All methods</a>
        <div className="hero">
          <h1 className="display display--md">{meta.name}</h1>
          <div className="hero-side">
            <p className="lead">{meta.summary}</p>
            <a className="arrow-link" href={`/valuation/learn/${method}${q}`}>How it works →</a>
          </div>
        </div>
      </header>

      {ready && !user && <SignInPrompt />}
      {user && !ticker && (
        <section className="val-hero val-hero--compact">
          <h2 className="section-label">Choose a company</h2>
          <CompanySearch size="hero" autoFocus onSelect={choose} />
        </section>
      )}
      {loading && <CompanySkeleton />}
      {error && <p className="val-error">{error}</p>}

      {company && (
        <div className="co-line">
          <span className="co-line-name">{company.name}</span>
          <span className="mono co-line-ticker">{company.ticker}</span>
          <span className="co-line-meta">{company.sector} · {company.industry}{company.is_financial ? " · Bank or insurer" : ""}</span>
          <span className="co-line-price">Price <span className="num">{fmtPrice(company.price)}</span>{company.priceStale ? " · more than two trading days old" : ""}</span>
          <button className="text-btn" onClick={() => router.push(`/valuation/use/${method}`)}>Change company</button>
        </div>
      )}

      {blocked && company && (
        <section className="plan-card">
          <h2 className="section-title">Agree to the terms to run this method</h2>
          <p>Browsing is open to everyone; running a method needs a one-time agreement to the Terms of Service and Privacy Policy.</p>
          <div className="action-bar"><button className="btn btn--primary" onClick={() => requireAgreement()}>Review and agree</button></div>
        </section>
      )}

      {company && method === "pb" && !peers && company.is_financial && <SkeletonLines lines={3} label="Loading peers" />}

      <ResultView result={result} company={company} peers={method === "pb" && result?.benchmark ? peers?.[result.benchmark.level] : undefined} actions={actions} editor={editor} sourcesUsed={sourcesUsed} />
    </>
  );
}
