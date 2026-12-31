"use client";

import NotCovered from "../components/NotCovered";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { agreement } from "../../../lib/valuation/compute";
import { price, signedPct } from "../../../lib/valuation/wording";
import { RUNS_KEY, saveSummary } from "../../../lib/valuation/saved";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import FootballField from "../components/FootballField";
import CompanySearch, { CommandPalette } from "../components/CompanySearch";
import FitBadge from "../components/FitBadge";
import Disclaimer, { Sources } from "../components/Disclaimer";
import SignInPrompt from "../components/SignInPrompt";
import useSignedIn from "../components/useSignedIn";
import useCompany from "../components/useCompany";
import { downloadSummary } from "../components/download";

// Every method the user has run on one company (latest run of each), on a
// football field chart, with a note on how much they agree.
export default function SummaryClient() {
  const router = useRouter();
  const ticker = (useSearchParams().get("ticker") || "").toUpperCase();
  const { ready, user } = useSignedIn();
  const { company, notice } = useCompany(ticker, !!user);
  const [runs, setRuns] = useState([]);
  const [saveState, setSaveState] = useState(null);

  useEffect(() => {
    if (!ticker) return;
    try { setRuns(JSON.parse(localStorage.getItem(RUNS_KEY(ticker))) || []); } catch { setRuns([]); }
  }, [ticker]);

  const current = company?.price ?? runs[0]?.price ?? null;
  const name = company?.name ?? runs[0]?.companyName ?? ticker;
  const agree = agreement(runs, current);
  const q = `?ticker=${encodeURIComponent(ticker)}`;

  const onSave = async () => {
    setSaveState("saving");
    try {
      await saveSummary(getSupabaseBrowserClient(), { ticker, companyName: name, results: runs, price: current });
      setSaveState("saved");
    } catch (err) {
      setSaveState(`error:${err.message || "Couldn't save."}`);
    }
  };
  const clear = () => { localStorage.removeItem(RUNS_KEY(ticker)); setRuns([]); };

  const choose = (r) => router.push(`/valuation/summary?ticker=${encodeURIComponent(r.ticker)}`);
  if (ready && !user) return <SignInPrompt what="see your valuation summary" />;
  if (!ticker) {
    return (
      <>
        <CommandPalette onSelect={choose} />
        <section className="val-hero">
          <div className="hero">
            <h1 className="display display--md">Valuation summary</h1>
            <p className="lead">Every method you&apos;ve run on one company, side by side.</p>
          </div>
          <div style={{ marginTop: "clamp(32px, 5vw, 64px)" }}><CompanySearch size="hero" autoFocus onSelect={choose} /></div>
        </section>
      </>
    );
  }

  return (
    <>
      <CommandPalette onSelect={choose} />
      <header className="method-head">
        <a className="back-link" href={`/valuation${q}`}>← All methods</a>
        <div className="eyebrow">Summary of methods run</div>
        <h1 className="display display--md">{name} <span className="mono co-ticker">{ticker}</span></h1>
      </header>
      {notice && <NotCovered text={notice} />}
      {!runs.length ? (
        <section className="plan-card">
          <p>You haven&apos;t run any methods on {name} in this browser yet.</p>
          <div className="action-bar"><a className="btn btn--primary" href={`/valuation${q}`}>Choose a method</a></div>
        </section>
      ) : (
        <article className="result">
          <FootballField results={runs} currentPrice={current} />
          <p className="result-summary">{agree.text}</p>
          <div className="action-bar">
            <button className="btn btn--primary" onClick={onSave} disabled={saveState === "saving" || saveState === "saved"}>
              {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Save summary"}
            </button>
            <a className="btn" href={`/valuation${q}`}>Try another method</a>
            <button className="btn" onClick={() => downloadSummary({ ticker, companyName: name, price: current, results: runs })}>Excel</button>
            <button className="btn" onClick={clear}>Clear these runs</button>
            {saveState === "saved" && <a className="text-btn" href="/valuation/saved">See saved valuations</a>}
            {saveState?.startsWith("error:") && <span className="val-error">{saveState.slice(6)}</span>}
          </div>
          <section>
            <h3 className="section-label ledger-caption">The same numbers as a table</h3>
            <table className="ledger-table ledger-table--nums">
              <thead><tr><th>Method</th><th>Fit</th><th>Low</th><th>Base</th><th>High</th><th>Change to low / high</th><th>Run</th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.method}>
                    <td><a className="text-link" href={`/valuation/use/${r.method}${q}`}>{r.methodName}</a></td>
                    <td>{r.fit ? <FitBadge fit={r.fit} /> : "—"}</td>
                    {r.kind === "growth" ? (
                      <td colSpan={4} className="ledger-wrap">{r.summary}</td>
                    ) : (
                      <>
                        <td className="num">{price(r.low)}</td><td className="num">{price(r.base)}</td><td className="num">{price(r.high)}</td>
                        <td className="num">{signedPct(r.low / current - 1)} / {signedPct(r.high / current - 1)}</td>
                      </>
                    )}
                    <td className="muted">{new Date(r.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <Sources sources={runs[runs.length - 1]?.sources} />
        </article>
      )}
      <Disclaimer />
    </>
  );
}
