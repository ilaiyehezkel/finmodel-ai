"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { MOAT_TYPES, MOAT_NOTE, NO_EVIDENCE, FINANCIAL_NOTE, SECTIONS, moatType } from "../../../lib/valuation/moatContent";
import { headlineFacts, trendText, fmt, capPct, GOODWILL_EXPLAINED, NOT_MEANINGFUL, exMeaningless } from "../../../lib/valuation/moat";
import { pageSummary } from "../../../lib/valuation/moatSummary";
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
import { MetricStrip, Tabs, ProgressLine, Glossed } from "../components/report";
import { businessTiles, moatReturns } from "../../../lib/valuation/grades";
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

// Jump to a quote in the "All quotes" tab: open that tab, the kind it
// belongs to and its full list, then scroll to it.
const SHOW_QUOTE = "moat-show-quote";
function showQuote(e, id) {
  e.preventDefault();
  const tab = document.querySelector('[role="tab"][data-tab-id="evidence"]');
  if (tab && tab.getAttribute("aria-selected") !== "true") tab.click();
  setTimeout(() => {
    window.dispatchEvent(new CustomEvent(SHOW_QUOTE, { detail: id }));
    setTimeout(() => {
      const target = document.getElementById(`ev-${id}`);
      const d = target?.closest("details");
      if (d) d.open = true;
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      target?.classList.add("is-flash");
      setTimeout(() => target?.classList.remove("is-flash"), 1600);
    }, 60);
  }, 0);
}

// The parts of the business a sentence touches, with their share of revenue
// (from the 10-K's revenue breakdown).
function Parts({ parts }) {
  if (!parts?.length) return null;
  return <span className="moat-parts">{parts.length === 1 ? "Part of the business" : "Parts of the business"}: {parts.map((x) => `${x.name} (${Math.round(x.share * 100)}% of revenue)`).join(", ")}</span>;
}

function QuoteLinks({ ids, items }) {
  const byId = new Map(items.map((it) => [it.id, it]));
  return (
    <span className="moat-cite">
      {ids.filter((id) => byId.has(id)).map((id, i) => (
        <a key={id} className="text-link" href={`#ev-${id}`} onClick={(e) => showQuote(e, id)} title={`“${byId.get(id).quote}”`}>
          {i === 0 ? "See the quote" : "another quote"}
        </a>
      )).reduce((acc, el, i) => (i ? [...acc, ", ", el] : [el]), [])}
    </span>
  );
}

// The top of the page: where an advantage could come from, what could
// weaken it. Written from the quotes; each sentence links to them.
export function Advantages({ evidence, loaded, reading, progress, readError, read, name }) {
  const ranked = useMemo(() => byType(evidence?.items), [evidence]);
  if (!loaded) return <section className="moat-top"><SkeletonLines lines={4} label="Loading" /></section>;
  if (!evidence) {
    return (
      <section className="moat-top plan-card">
        <h2 className="section-label">Where an advantage could come from</h2>
        <p>FinModel reads {name}&apos;s latest three annual reports (10-K) and picks out the sentences that show where a lasting advantage could come from, and what could weaken it. Every quote is checked word for word against the report.</p>
        <p className="muted">Reading uses 1 of your daily AI messages and takes a minute or two. The result is saved for everyone and updated when a new annual report comes out.</p>
        <button className="btn btn--primary" onClick={read} disabled={reading}>{reading ? "Reading…" : "Read the annual reports"}</button>
        {reading && <ProgressLine text={progress} />}
        {readError && <p className="val-error">{readError}</p>}
      </section>
    );
  }
  const p = pageSummary(evidence.summary, evidence.items, ranked);
  return (
    <section className="moat-top" aria-label="Where an advantage could come from">
      <div className="moat-top-col">
        <h2 className="section-label">Where an advantage could come from</h2>
        {p.advantages.length ? (
          <ul className="moat-src-list">
            {p.advantages.map((a) => (
              <li key={a.type}>
                <strong>{moatType(a.type).name}</strong>
                <ul className="moat-src-sub">
                  {a.sentences.map((x, i) => <li key={i}>{x.text} <QuoteLinks ids={x.quotes} items={evidence.items} /><Parts parts={x.parts} /></li>)}
                </ul>
              </li>
            ))}
          </ul>
        ) : <p className="muted">The annual reports don&apos;t point clearly to any of the five kinds of advantage.</p>}
      </div>
      <div className="moat-top-col">
        <h2 className="section-label">What could weaken it</h2>
        {p.threats.length ? (
          <ul className="moat-src-list">
            {p.threats.map((x, i) => <li key={i}>{x.text} <QuoteLinks ids={x.quotes} items={evidence.items} /><Parts parts={x.parts} /></li>)}
          </ul>
        ) : <p className="muted">The annual reports don&apos;t name a specific threat.</p>}
      </div>
      {!p.written && <p className="muted moat-top-note">These lines are the short notes kept with each quote. A plain summary is written the next time the reports are read.</p>}
      {reading && <ProgressLine text={progress} />}
    </section>
  );
}

export function NoSign({ evidence }) {
  const ranked = useMemo(() => byType(evidence?.items), [evidence]);
  const p = pageSummary(evidence.summary, evidence.items, ranked);
  if (!p.noSign.length) return null;
  return <p className="muted moat-nosign">No clear sign of: {p.noSign.map((id) => moatType(id).name).join(", ")}.</p>;
}

// ── Every quote, by kind of advantage ───────────────────────────

function TypeDetails({ evidence, mine, tenKFiled }) {
  const grouped = useMemo(() => byType(evidence?.items), [evidence]);
  const generic = new Set(evidence?.summary?.generic || []);
  const hiddenGeneric = (id) => grouped[id].against.some((it) => generic.has(it.id));
  return (
    <section className="moat-types" aria-label="Quotes by kind of advantage">
      <h2 className="section-label">Quotes by kind of advantage</h2>
      <p className="muted">The strongest quotes come first. Open a kind to read them.</p>
      {MOAT_TYPES.map((t) => (
        <details key={t.id} id={`moat-${t.id}`} className="moat-type">
          <summary>
            <span className="moat-type-name">{t.name}</span>
            {mine.view.types?.[t.id] && <span className="moat-type-mine"> · Your view: {TYPE_CHOICES[mine.view.types[t.id]]}</span>}
          </summary>
          <div className="moat-type-body">
            <p>{t.plain}</p>
            <p className="muted"><strong>Example:</strong> {t.example}</p>
            <p className="muted"><strong>In the numbers:</strong> {t.numbers}</p>
            <div className="moat-sides">
              <EvidenceList title="Points toward it" items={grouped[t.id].for} />
              <EvidenceList title="Points against it" items={grouped[t.id].against.filter((it) => !generic.has(it.id))} note={hiddenGeneric(t.id) ? "General statements that only list competitors are left out here, because almost every company writes them." : null} />
            </div>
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

function EvidenceList({ title, items, note = null }) {
  const [all, setAll] = useState(false);
  // Opened from a link at the top of the page: show every quote.
  useEffect(() => {
    const on = (e) => { if (items.some((it) => it.id === e.detail)) setAll(true); };
    window.addEventListener(SHOW_QUOTE, on);
    return () => window.removeEventListener(SHOW_QUOTE, on);
  }, [items]);
  const shown = all ? items : items.slice(0, SHOWN_PER_SIDE);
  return (
    <div className="moat-side">
      <h3 className="section-label">{title}</h3>
      {!items.length && <p className="muted">{NO_EVIDENCE}</p>}
      <ul className="moat-ev-list">
        {shown.map((it) => (
          <li key={it.id} id={`ev-${it.id}`} className="moat-ev">
            {it.point && <p className="moat-ev-point">{it.point}</p>}
            <blockquote className="moat-ev-quote">“{it.quote}”</blockquote>
            <p className="muted moat-ev-src">
              {SECTIONS[it.section] || "Annual report"}, annual report for {it.fiscalYear}, filed {fmtDate(it.filed)} · <a className="text-link" href={it.url} target="_blank" rel="noopener noreferrer">Open the report ↗</a>
              {changeText(it) ? ` · ${changeText(it)}` : ""}
            </p>
          </li>
        ))}
      </ul>
      {note && <p className="muted">{note}</p>}
      {items.length > SHOWN_PER_SIDE && <button className="text-btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : "Show all quotes"}</button>}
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

export function Numbers({ n }) {
  const s = n.returns.summary;
  const sx = n.returns.summaryExGoodwill;
  const fin = n.isFinancial;
  const key = fin ? "roe" : "roic";
  const exKey = `${key}ExGoodwill`;
  const hasEx = n.returns.years.some((y) => ok(y[exKey]) || y.exUnreliable);
  const group = n.peers?.group;
  const groupName = group ? (group.level === "group" ? `the ${group.name} group` : `its ${group.level} (${group.name})`) : null;
  const margin = (label, st, peer) => st && (
    <li>
      <strong>{label}:</strong> {fmt.pct1(st.mean)} on average over {st.n} years. Lowest {fmt.pct1(st.min)}, highest {fmt.pct1(st.max)}. It was {trendText(st.slope)}. Latest: {fmt.pct1(st.latest)}.
      {peer ? <> Similar companies ({groupName}): <span className="num">{fmt.pct1(peer.median)}</span>, the middle value of {peer.n} {peer.n === 1 ? "company" : "companies"} with over $1B of yearly sales. <details className="moat-peers"><summary className="text-btn">See the companies</summary>{peer.peers.map((p) => `${p.ticker} ${fmt.pct1(p.value)}`).join(" · ")}</details></> : " No comparison with similar companies yet."}
    </li>
  );
  const r = n.reinvestment;
  return (
    <section className="moat-numbers">
      <h2 className="section-label">The numbers behind the facts</h2>
      {fin && <p className="note-block">{FINANCIAL_NOTE}</p>}
      {n.notes.map((x) => <p key={x.id} className="note-block">{x.text}</p>)}
      {n.clearing && <p className="note-block">Like other exchanges, {n.ticker} holds cash that belongs to its trading members ({fmt.money(n.clearing.held)} at the end of {n.clearing.fiscalYear}): margin deposits and guaranty funds that members post as safety money. It owes the same amount back to them. That money isn&apos;t the company&apos;s own, so it is left out of its cash ({fmt.money(n.clearing.own)}) and out of the money invested in the business.</p>}

      <h3 className="section-label">{fin ? "Return on equity" : "Return on capital"}</h3>
      <p className="muted">{fin ? "Return on equity is the profit a bank makes on its shareholders' money." : "Return on capital is the profit a company makes on all the money put into it, by shareholders and lenders."}</p>
      {n.hurdle ? <p className="muted">It is compared with what that money costs: {fmt.pct1(n.hurdle.value)} a year{/^[\d.]+%, /.test(n.hurdle.reason || "") ? `, ${n.hurdle.reason.replace(/^[\d.]+%, /, "")}` : `. ${n.hurdle.reason || ""}`} Today&apos;s estimate is used for every year.</p> : <p className="muted">There&apos;s no estimate of what the money costs for this company.</p>}
      {s && s.usable > 0 && <p>With goodwill, it earned more than its money costs in {s.beat} of {s.usable} years{s.skipped.length ? ` (${s.skipped.length} year${s.skipped.length === 1 ? "" : "s"} left out, see below)` : ""}.{sx && sx.usable > 0 ? ` Without goodwill: ${sx.beat} of ${sx.usable} years.` : ""}</p>}
      {hasEx && <p className="muted">{GOODWILL_EXPLAINED.with} {GOODWILL_EXPLAINED.without}</p>}
      <div className="table-scroll">
        <table className="moat-table">
          <thead>
            <tr>{fin
              ? <><th>Year</th><th>Profit</th><th>Shareholders&apos; money (avg.)</th><th>Return on equity</th>{hasEx && <th>Without goodwill</th>}</>
              : <><th>Year</th><th>Profit after tax (NOPAT)</th><th>Money invested (avg.)</th><th>With goodwill</th>{hasEx && <th>Without goodwill</th>}<th>Tax rate used</th></>}</tr>
          </thead>
          <tbody>
            {n.returns.years.map((y) => (
              <tr key={y.end}>
                <td>{y.fiscalYear}</td>
                {fin ? <><td className="num">{fmt.money(y.netIncome)}</td><td className="num">{fmt.money(y.avgEquity)}</td></> : <><td className="num">{fmt.money(y.nopat)}</td><td className="num">{fmt.money(y.investedCapital)}</td></>}
                <td className="num">{ok(y[key]) ? <>{fmt.pct1(y[key])}{y.note ? "†" : ""}</> : <span className="muted" title={y.unreliable}>not shown</span>}</td>
                {hasEx && <td className="num">{exMeaningless(y, exKey) ? <span className="muted" title={NOT_MEANINGFUL}>not meaningful</span> : ok(y[exKey]) ? capPct(y[exKey]) : <span className="muted">not shown</span>}</td>}
                {!fin && <td className="num">{fmt.pct0(y.taxRate)}{y.taxSource === "fallback" ? "*" : ""}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s?.skipped.length > 0 && <ul className="muted">{s.skipped.map((x) => <li key={x.year}>{x.year} not shown: {x.why}.</li>)}</ul>}
      {hasEx && n.returns.years.some((y) => ok(y[key]) && exMeaningless(y, exKey)) && <p className="muted">Without goodwill, &quot;not meaningful&quot;: {NOT_MEANINGFUL} Either the return is over 100%, or goodwill and other bought intangibles are larger than all the money invested.</p>}
      {n.returns.years.some((y) => y.note) && <ul className="muted">{n.returns.years.filter((y) => y.note).map((y) => <li key={y.end}>† {y.fiscalYear} {y.note}.</li>)}</ul>}
      {!fin && n.returns.years.some((y) => y.taxSource === "fallback") && <p className="muted">* The tax rate that year was missing or looked wrong, so 21% is used.</p>}
      {!fin && <p className="muted">NOPAT is operating profit after tax. The tax rate is what the company actually paid, kept between 0% and 35%. Money invested (invested capital) is shareholders&apos; money plus debt plus long-term rent owed on leases, minus the company&apos;s own cash and short-term investments. It is the average of the start and end of each year.{n.returns.years.some((y) => y.leaseInterest > 0) ? ` Because leases count as money invested, the interest part of rent (lease amounts at the start of the year × ${fmt.pct1(n.leaseDebtCost)}, the company's borrowing rate before tax) is added back to operating profit.` : ""}{hasEx ? " Without goodwill, goodwill and other bought intangibles (such as customer lists and brands that came with a purchase) are taken out of money invested, and the yearly write-down of those intangibles (amortization) is added back to profit." : ""}</p>}

      <h3 className="section-label">Margins</h3>
      <p className="muted">A margin is the share of each dollar of sales left over. Gross margin: after the direct cost of making the product. Operating margin: after the costs of running the whole business.</p>
      <ul className="moat-lines">
        {margin("Gross margin", n.margins.gross, n.peers?.gross)}
        {margin("Operating margin", n.margins.operating, n.peers?.operating)}
        {!n.margins.gross && <li className="muted">Gross profit isn&apos;t reported, which is common for service companies and banks.</li>}
        {!n.margins.operating && n.margins.net && margin("Net margin", n.margins.net, null)}
      </ul>
      <div className="table-scroll">
        <table className="moat-table">
          <thead><tr><th>Year</th><th>Gross margin</th><th>Operating margin</th><th>Spending on equipment ÷ sales</th><th>Research ÷ sales</th></tr></thead>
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

      {n.margins.grossFixes?.length > 0 && <p className="muted">Gross margin is worked out the same way every year: sales minus cost of sales ({n.margins.grossTag}). {n.margins.grossFixes.map((f) => `In ${f.fiscalYear} the filing reported a different gross profit (${fmt.pct1(f.stored)}). Worked out the same way, it's ${fmt.pct1(f.used)}.`).join(" ")}</p>}

      <h3 className="section-label">Can it raise prices?</h3>
      <p>{n.pricing.available ? n.pricing.text : `Can't be checked: ${n.pricing.why}.`}</p>
      <p className="muted">Costs rose fast from 2021 to 2023. A company that can raise prices without losing customers keeps its gross margin steady through a time like that.</p>

      <h3 className="section-label">Spending to grow</h3>
      <p>
        Spending on equipment and buildings (capex) was {ok(r.capexAvg5) ? fmt.pct1(r.capexAvg5) : "—"} of sales on average over the last five years.
        {r.rndReported ? ` Research and development was ${ok(r.rndAvg5) ? fmt.pct1(r.rndAvg5) : "—"}.` : " Research and development isn't reported on its own."}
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
