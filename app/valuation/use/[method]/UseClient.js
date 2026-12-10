"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { METHOD_BY_ID } from "../../../../lib/valuation/content";
import {
  methodAvailability, unavailableResult, runComparison, runDcf, runReverseDcf, runForwardPe, runDdm, runCyclePe, COMPARISON,
} from "../../../../lib/valuation/compute";
import { historyDefaults, ddmDefaults } from "../../../../lib/valuation/assumptions";
import { saveResult, RUNS_KEY, addRun } from "../../../../lib/valuation/saved";
import { getSupabaseBrowserClient } from "../../../../lib/supabase/client";
import CompanySearch from "../../components/CompanySearch";
import ResultView from "../../components/ResultView";
import AssumptionEditor, { DdmEditor } from "../../components/AssumptionEditor";
import SignInPrompt from "../../components/SignInPrompt";
import Disclaimer from "../../components/Disclaimer";
import useSignedIn from "../../components/useSignedIn";
import useCompany from "../../components/useCompany";
import { downloadResult } from "../../components/download";

// Methods whose assumptions Claude can propose. DCF, reverse DCF and Model
// Forward P/E share one set; the DDM has its own.
const AI_METHODS = new Set(["dcf", "reverse-dcf", "forward-pe", "ddm"]);
const ASSUMPTIONS_KEY = (t, method) => `finmodel.valuation${method === "ddm" ? "Ddm" : "Assumptions"}.${t}`;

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

  const updatePlan = (next) => {
    setPlan(next);
    sessionStorage.setItem(ASSUMPTIONS_KEY(company.ticker, method), JSON.stringify(next));
  };

  const askClaude = async () => {
    setPlanBusy(true);
    setPlanError(null);
    try {
      const res = await fetch("/api/valuation/assumptions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticker: company.ticker, kind: method === "ddm" ? "ddm" : "dcf" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Couldn't prepare assumptions.");
      updatePlan({ assumptions: data.assumptions, reasons: data.reasons, source: data.source, notice: data.notice || null });
    } catch (err) {
      setPlanError(err.message);
    } finally {
      setPlanBusy(false);
    }
  };

  const result = useMemo(() => {
    if (!company) return null;
    const avail = methodAvailability(company, method);
    if (!avail.ok) return unavailableResult(company, method, avail.reason);
    if (COMPARISON[method]) {
      if (method === "pb" && !peers) return null;
      return runComparison(company, method, { peers });
    }
    if (method === "cycle-pe") return runCyclePe(company);
    if (!plan) return null;
    const run = { dcf: runDcf, "reverse-dcf": runReverseDcf, "forward-pe": runForwardPe, ddm: runDdm }[method];
    return run(company, plan);
  }, [company, method, peers, plan]);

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
  const actions = result && (
    <div className="val-actions">
      {!result.unavailable && (
        <button className="panel-btn panel-btn--primary" onClick={onSave} disabled={saveState === "saving" || saveState === "saved"}>
          {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Save"}
        </button>
      )}
      <a className="panel-btn" href={`/valuation${q}`}>Try another method</a>
      {!result.unavailable && <a className="panel-btn" href={`/valuation/summary${q}`}>Summary</a>}
      {!result.unavailable && <button className="panel-btn" onClick={() => downloadResult(result)}>Excel</button>}
      {saveState === "saved" && <a className="val-link" href="/valuation/saved">See saved valuations</a>}
      {saveState?.startsWith("error:") && <span className="val-error">{saveState.slice(6)}</span>}
    </div>
  );

  return (
    <>
      <a className="val-back" href={`/valuation${q}`}>← All methods</a>
      <h1 className="account-title">{meta.name}</h1>
      <p className="val-lead">{meta.summary} <a className="val-link" href={`/valuation/learn/${method}${q}`}>How it works</a></p>

      {ready && !user && <SignInPrompt />}
      {user && !ticker && (
        <div className="val-card">
          <h3 className="val-h3">Choose a company</h3>
          <CompanySearch onSelect={(r) => router.push(`/valuation/use/${method}?ticker=${encodeURIComponent(r.ticker)}`)} />
        </div>
      )}
      {loading && <p className="val-muted">Loading company data…</p>}
      {error && <div className="val-card val-error">{error}</div>}

      {company && (
        <div className="val-card val-company-bar">
          <div>
            <strong>{company.name} ({company.ticker})</strong>
            <div className="val-muted">Sector: {company.sector} · Industry: {company.industry}{company.is_financial ? " · Bank or insurer" : ""}</div>
            {company.priceStale && <div className="val-muted">The latest price is more than two trading days old.</div>}
          </div>
          <button className="panel-btn" onClick={() => router.push(`/valuation/use/${method}`)}>Change company</button>
        </div>
      )}

      {company && AI_METHODS.has(method) && methodAvailability(company, method).ok && !plan && (
        <div className="val-card">
          <h3 className="val-h3">Forward assumptions</h3>
          {method === "ddm" ? (
            <p>
              This method needs three assumptions: how fast the dividend grows for five years, how fast it grows after that, and the cost of equity (the yearly return shareholders expect).
              Claude can propose them from {company.name}&apos;s dividend history and payout ratio, with a reason for each. All financial figures come from SEC filings; Claude only suggests rates.
            </p>
          ) : (
            <p>
              This method needs assumptions about the next five years: revenue growth, profit margin, a discount rate (WACC) and long-term growth.
              Claude can propose them from {company.name}&apos;s own history and its sector, with a reason for each. All financial figures come from SEC filings; Claude only suggests rates.
            </p>
          )}
          <div className="val-actions">
            <button className="panel-btn panel-btn--primary" onClick={askClaude} disabled={planBusy}>
              {planBusy ? "Asking Claude…" : "Propose assumptions with Claude (uses 1 AI message)"}
            </button>
            <button className="panel-btn" onClick={() => updatePlan({ ...(method === "ddm" ? ddmDefaults(company) : historyDefaults(company)), notice: null })} disabled={planBusy}>
              Start from the company&apos;s history instead (free)
            </button>
          </div>
          {planError && <div className="val-error">{planError}</div>}
          <Disclaimer />
        </div>
      )}

      {company && plan && AI_METHODS.has(method) && methodAvailability(company, method).ok && (
        <>
          {plan.notice && <div className="val-warn"><p>{plan.notice}</p></div>}
          {method === "ddm" ? (
            <DdmEditor
              assumptions={plan.assumptions}
              reasons={plan.reasons}
              sourceText={plan.source === "ai" ? "Proposed by Claude from the company's dividend history." : "Based on the company's own dividend history (no AI)."}
              onChange={(a) => updatePlan({ ...plan, assumptions: a })}
            />
          ) : (
          <AssumptionEditor
            assumptions={plan.assumptions}
            reasons={plan.reasons}
            showGrowth={method !== "reverse-dcf"}
            sourceText={plan.source === "ai" ? "Proposed by Claude from the company's history and sector." : "Based on the company's own history (no AI)."}
            onChange={(a) => updatePlan({ ...plan, assumptions: a })}
          />
          )}
          {method === "reverse-dcf" && <p className="val-muted">Revenue growth isn&apos;t editable here: it&apos;s what this method solves for.</p>}
        </>
      )}

      {company && method === "pb" && !peers && company.is_financial && <p className="val-muted">Loading peers…</p>}

      <ResultView result={result} peers={method === "pb" && result?.benchmark ? peers?.[result.benchmark.level] : undefined} actions={actions} />
    </>
  );
}
