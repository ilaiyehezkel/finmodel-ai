"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { agreement } from "../../../lib/valuation/compute";
import { price, signedPct } from "../../../lib/valuation/wording";
import { RUNS_KEY, saveSummary } from "../../../lib/valuation/saved";
import { getSupabaseBrowserClient } from "../../../lib/supabase/client";
import FootballField from "../components/FootballField";
import CompanySearch from "../components/CompanySearch";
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
  const { company } = useCompany(ticker, !!user);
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

  if (ready && !user) return <SignInPrompt what="see your valuation summary" />;
  if (!ticker) {
    return (
      <>
        <h1 className="account-title">Valuation summary</h1>
        <div className="val-card"><CompanySearch onSelect={(r) => router.push(`/valuation/summary?ticker=${encodeURIComponent(r.ticker)}`)} /></div>
      </>
    );
  }

  return (
    <>
      <a className="val-back" href={`/valuation${q}`}>← All methods</a>
      <h1 className="account-title">Summary: {name} ({ticker})</h1>
      {!runs.length ? (
        <div className="val-card">
          <p>You haven&apos;t run any methods on {name} in this browser yet.</p>
          <a className="panel-btn panel-btn--primary" href={`/valuation${q}`}>Choose a method</a>
        </div>
      ) : (
        <div className="val-card">
          <FootballField results={runs} currentPrice={current} />
          <p className="val-summary">{agree.text}</p>
          <table className="val-table">
            <thead><tr><th>Method</th><th>Low</th><th>Base</th><th>High</th><th>Change to low / high</th><th>Run</th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.method}>
                  <td><a className="val-link" href={`/valuation/use/${r.method}${q}`}>{r.methodName}</a></td>
                  {r.kind === "growth" ? (
                    <td colSpan={4}>{r.summary}</td>
                  ) : (
                    <>
                      <td>{price(r.low)}</td><td>{price(r.base)}</td><td>{price(r.high)}</td>
                      <td>{signedPct(r.low / current - 1)} / {signedPct(r.high / current - 1)}</td>
                    </>
                  )}
                  <td className="val-muted">{new Date(r.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="val-actions">
            <button className="panel-btn panel-btn--primary" onClick={onSave} disabled={saveState === "saving" || saveState === "saved"}>
              {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Save summary"}
            </button>
            <button className="panel-btn" onClick={() => downloadSummary({ ticker, companyName: name, price: current, results: runs })}>Excel</button>
            <a className="panel-btn" href={`/valuation${q}`}>Try another method</a>
            <button className="panel-btn" onClick={clear}>Clear these runs</button>
            {saveState === "saved" && <a className="val-link" href="/valuation/saved">See saved valuations</a>}
            {saveState?.startsWith("error:") && <span className="val-error">{saveState.slice(6)}</span>}
          </div>
          <Sources sources={runs[runs.length - 1]?.sources} />
        </div>
      )}
      <Disclaimer />
    </>
  );
}
