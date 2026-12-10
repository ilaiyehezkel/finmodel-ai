"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { CARD_METHODS, METHOD_BY_ID, FIT_NOTE } from "../../lib/valuation/content";
import FitBadge from "./components/FitBadge";
import { sortByFit } from "../../lib/valuation/fit";
import { TOOL_TAGLINE } from "../../lib/valuation/wording";
import { methodAvailability } from "../../lib/valuation/compute";
import CompanySearch from "./components/CompanySearch";
import Disclaimer from "./components/Disclaimer";
import SignInPrompt from "./components/SignInPrompt";
import useSignedIn from "./components/useSignedIn";
import useCompany from "./components/useCompany";

// Methods screen: one card per method, with Explanation and Use. When a
// company is chosen (?ticker=), it stays selected across methods.
export default function MethodsClient() {
  const router = useRouter();
  const ticker = useSearchParams().get("ticker") || "";
  const { ready, user } = useSignedIn();
  const { company } = useCompany(ticker, !!user);
  const q = ticker ? `?ticker=${encodeURIComponent(ticker)}` : "";
  const base = company?.is_financial ? [...CARD_METHODS, METHOD_BY_ID.pb] : CARD_METHODS;
  // Once a company is chosen: Best fit first, then caution, then doesn't fit.
  const methods = company?.fit ? sortByFit(base.map((m) => m.id), company.fit).map((id) => METHOD_BY_ID[id]) : base;

  return (
    <>
      <h1 className="account-title">Valuation</h1>
      <p className="val-lead">{TOOL_TAGLINE}</p>

      {ready && !user && <SignInPrompt />}
      {user && (
        <div className="val-card val-company-bar">
          {company ? (
            <>
              <div>
                <div className="val-muted">Company</div>
                <strong>{company.name} ({company.ticker})</strong>
                <div className="val-muted">{company.sector} · {company.industry}</div>
              </div>
              <div className="val-actions">
                <a className="panel-btn" href={`/valuation/summary${q}`}>Summary of methods run</a>
                <button className="panel-btn" onClick={() => router.push("/valuation")}>Change company</button>
              </div>
            </>
          ) : (
            <div className="val-grow">
              <div className="val-muted">Pick a company now, or choose a method first.</div>
              <CompanySearch autoFocus={false} onSelect={(r) => router.push(`/valuation?ticker=${encodeURIComponent(r.ticker)}`)} />
            </div>
          )}
        </div>
      )}

      {company?.fit && <p className="val-muted">{FIT_NOTE}</p>}
      <div className="val-grid">
        {methods.map((m) => {
          const avail = company ? methodAvailability(company, m.id) : { ok: true };
          const fit = company?.fit?.[m.id];
          const off = !avail.ok || fit?.label === "no";
          return (
            <section key={m.id} className={`val-card val-method ${off ? "val-method--off" : ""}`}>
              <h2 className="val-h3">{m.name}</h2>
              {fit && <FitBadge fit={fit} />}
              {fit && <p className="val-fit-reason">{fit.reason}</p>}
              <p>{m.summary}</p>
              <div className="val-badge">{m.usesAI ? "Uses 1 AI message (Claude proposes assumptions)" : "Free: no AI"}</div>
              {!avail.ok && <p className="val-muted">{avail.reason}</p>}
              <div className="val-actions">
                <a className="panel-btn" href={`/valuation/learn/${m.id}${q}`}>Explanation</a>
                <a className="panel-btn panel-btn--primary" href={`/valuation/use/${m.id}${q}`}>Use</a>
              </div>
            </section>
          );
        })}
      </div>
      <Disclaimer />
    </>
  );
}
