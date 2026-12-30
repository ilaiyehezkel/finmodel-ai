"use client";

import { useEffect, useMemo, useState } from "react";
import { MOAT_TYPES, NO_EVIDENCE, FINANCIAL_NOTE, SECTIONS, moatType } from "../../../lib/valuation/moatContent";
import { trendText, fmt, capPct, GOODWILL_EXPLAINED, notMeaningful, exMeaningless, exMeaninglessMostYears } from "../../../lib/valuation/moat";
import { littleNote, pageSummary } from "../../../lib/valuation/moatSummary";
import { byType, changeText, SHOWN_PER_SIDE } from "../../../lib/valuation/moatEvidence";
import { TYPE_CHOICES } from "../../../lib/valuation/moatViews";
import { SkeletonLines } from "../components/Skeleton";
import { ProgressLine } from "../components/report";

// The parts of the Moat page that only show data they're given: no requests
// and no sign-in, so the public demo (app/demo) shows the same thing.

export const fmtDate = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—");
const ok = (v) => typeof v === "number" && Number.isFinite(v);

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
export function Advantages({ evidence, loaded, reading, progress, readError, read, name, pendingNote = true }) {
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
        ) : <p className="muted">{p.left ? "The latest annual report doesn't point clearly to any of the five kinds of advantage." : "The annual reports don't point clearly to any of the five kinds of advantage."}</p>}
      </div>
      <div className="moat-top-col">
        <h2 className="section-label">What could weaken it</h2>
        {p.threats.length ? (
          <ul className="moat-src-list">
            {p.threats.map((x, i) => <li key={i}>{x.text} <QuoteLinks ids={x.quotes} items={evidence.items} /><Parts parts={x.parts} /></li>)}
          </ul>
        ) : <p className="muted">{p.left ? "The latest annual report doesn't name a specific threat." : "The annual reports don't name a specific threat."}</p>}
      </div>
      {p.little && <p className="muted moat-top-note">{littleNote(p.latestYear)}</p>}
      {!p.written && pendingNote && <p className="muted moat-top-note">These lines are the short notes kept with each quote. A plain summary is written the next time the reports are read.</p>}
      {reading && <ProgressLine text={progress} />}
    </section>
  );
}

export function NoSign({ evidence }) {
  const ranked = useMemo(() => byType(evidence?.items), [evidence]);
  const p = pageSummary(evidence.summary, evidence.items, ranked);
  // Some names hold commas themselves ("Intangible assets: brands, patents, licenses").
  const names = (ids) => ids.map((id) => moatType(id).name).join("; ");
  return (
    <>
      {p.olderOnly.length > 0 && <p className="muted moat-nosign">Specific lines only in older annual reports: {names(p.olderOnly)}. They are under &quot;All quotes&quot;, with their dates.</p>}
      {p.quotedOnly?.length > 0 && <p className="muted moat-nosign">Some quotes point toward these, but none made the summary: {names(p.quotedOnly)}. They are under &quot;All quotes&quot;.</p>}
      {p.noSign.length > 0 && <p className="muted moat-nosign">No clear sign of: {names(p.noSign)}.</p>}
    </>
  );
}

// ── Every quote, by kind of advantage ───────────────────────────

export function TypeDetails({ evidence, mine = null, tenKFiled = null }) {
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
            {mine?.view.types?.[t.id] && <span className="moat-type-mine"> · Your view: {TYPE_CHOICES[mine.view.types[t.id]]}</span>}
          </summary>
          <div className="moat-type-body">
            <p>{t.plain}</p>
            <p className="muted"><strong>Example:</strong> {t.example}</p>
            <p className="muted"><strong>In the numbers:</strong> {t.numbers}</p>
            <div className="moat-sides">
              <EvidenceList title="Points toward it" items={grouped[t.id].for} />
              <EvidenceList title="Points against it" items={grouped[t.id].against.filter((it) => !generic.has(it.id))} note={hiddenGeneric(t.id) ? "General statements that only list competitors are left out here, because almost every company writes them." : null} />
            </div>
            {mine && mine.state !== "unavailable" && (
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

export function EvidenceMeta({ evidence }) {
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
      {peer ? <> Similar companies ({groupName}): <span className="num">{fmt.pct1(peer.median)}</span>, the middle value of {peer.n} {peer.n === 1 ? "company" : "companies"}{peer.allSizes ? "" : " with over $1B of yearly sales"}. <details className="moat-peers"><summary className="text-btn">See the companies</summary>{peer.peers.map((p) => `${p.ticker} ${fmt.pct1(p.value)}`).join(" · ")}</details></> : " No comparison with similar companies yet."}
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
      {s && s.usable > 0 && <p>With goodwill, it earned more than its money costs in {s.beat} of {s.usable} years{s.skipped.length ? ` (${s.skipped.length} year${s.skipped.length === 1 ? "" : "s"} left out, see below)` : ""}.{sx && sx.usable > 0 && !exMeaninglessMostYears(n) ? ` Without goodwill: ${sx.beat} of ${sx.usable} years.` : ""}</p>}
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
                {hasEx && <td className="num">{exMeaningless(y, exKey) ? <span className="muted" title={exMeaninglessMostYears(n) ? notMeaningful(n.returns.years, exKey) : undefined}>not meaningful</span> : ok(y[exKey]) ? capPct(y[exKey]) : <span className="muted">not shown</span>}</td>}
                {!fin && <td className="num">{fmt.pct0(y.taxRate)}{y.taxSource === "fallback" ? "*" : ""}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s?.skipped.length > 0 && <ul className="muted">{s.skipped.map((x) => <li key={x.year}>{x.year} not shown: {x.why}.</li>)}</ul>}
      {hasEx && n.returns.years.some((y) => ok(y[key]) && exMeaningless(y, exKey)) && <p className="muted">Without goodwill, &quot;not meaningful&quot;: {exMeaninglessMostYears(n) ? `${notMeaningful(n.returns.years, exKey)} In a year shown that way, either` : "either"} the return is over 100%, or goodwill and other bought intangibles are larger than all the money invested.</p>}
      {n.returns.years.some((y) => y.note) && <ul className="muted">{n.returns.years.filter((y) => y.note).map((y) => <li key={y.end}>† {y.fiscalYear} {y.note}.</li>)}</ul>}
      {!fin && n.returns.years.some((y) => y.taxSource === "fallback") && <p className="muted">* The tax rate that year was missing or looked wrong, so 21% is used.</p>}
      {!fin && <p className="muted">NOPAT is operating profit after tax. The tax rate is the tax expense in the company's accounts, kept between 0% and 35%. Money invested (invested capital) is shareholders&apos; money plus debt plus long-term rent owed on leases, minus the company&apos;s own cash and short-term investments. It is the average of the start and end of each year.{n.returns.years.some((y) => y.leaseInterest > 0) ? ` Because leases count as money invested, the interest part of rent (lease amounts at the start of the year × ${fmt.pct1(n.leaseDebtCost)}, the company's borrowing rate before tax) is added back to operating profit.` : ""}{hasEx ? " Without goodwill, goodwill and other bought intangibles (such as customer lists and brands that came with a purchase) are taken out of money invested, and the yearly write-down of those intangibles (amortization) is added back to profit." : ""}</p>}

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
