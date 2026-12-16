// Runs the management promise tracker for some companies and prints each
// one's summary, example promises with status and evidence, and the cost.
//
//   node --env-file=.env.local scripts/run-promise-tracker.mjs INTC TSLA META
//     --examples=3          examples per company (one per status where possible)
//     --compare             also check results against the old MD&A-only
//                           evidence and print how much "can't verify" drops
//     --chain=capex:2025-12 print the guidance chain for a metric and period
//     --json=dir            write each result as JSON
//
// Needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, SEC_USER_AGENT and
// ANTHROPIC_API_KEY in the environment. Never prints any of them.

import { adminClient, runTracker, estimateTracker } from "../lib/valuation/promiseStore.js";
import { setRunCap } from "../lib/ai/runCap.js";
import { STATUS, METRICS, chainText, compactTarget, trackScore, headline, accuracyLine, revisionLine, mainLists, oneLiner, groupCounts, groupLine, promiseGroup, isEventPromise, EXTENDED_YEARS, MIN_MEASURABLE } from "../lib/valuation/promises.js";

const tickers = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const jsonDir = (process.argv.find((a) => a.startsWith("--json=")) || "").split("=")[1] || null;
const examples = Number((process.argv.find((a) => a.startsWith("--examples=")) || "--examples=3").split("=")[1]);
const compare = process.argv.includes("--compare");
// --years=5: read five years only (no ten-year extension).
const maxYears = Number((process.argv.find((a) => a.startsWith("--years=")) || "").split("=")[1]) || undefined;
const chainArg = (process.argv.find((a) => a.startsWith("--chain=")) || "").split("=")[1] || null;
const db = adminClient();
if (!db) throw new Error("Supabase service access is not configured.");

const fmt = (v, unit) => {
  if (typeof v !== "number") return "—";
  if (unit === "percent") return `${(v * 100).toFixed(1)}%`;
  if (unit === "usd_per_share") return `$${v.toFixed(2)}`;
  if (unit === "count") return v.toLocaleString("en-US");
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a.toFixed(0);
  return `${v < 0 ? "-" : ""}$${s}`;
};

// A spread of examples: one per status where possible, numeric ones first.
function pickExamples(promises, n) {
  const out = [];
  for (const s of ["kept", "missed", "partly", "cant-verify", "too-early"]) {
    const p = promises.find((x) => x.status === s && x.chain?.length > 1 && x.evidence?.length && !out.includes(x))
      || promises.find((x) => x.status === s && x.evidence?.length && !out.includes(x)) || promises.find((x) => x.status === s && !out.includes(x));
    if (p) out.push(p);
    if (out.length >= n) break;
  }
  for (const p of promises) if (out.length < n && !out.includes(p)) out.push(p);
  return out.slice(0, n);
}

// Estimate first; stop when over $1 unless --yes. Ten years are counted for
// companies whose saved result had fewer measurable promises than needed.
const LIMIT = 1;
{
  let total = 0;
  const parts = [];
  for (const t of tickers) {
    const { data: co } = await db.from("companies").select("cik, ticker, name, fiscal_year_end").eq("ticker", t.toUpperCase()).maybeSingle();
    if (!co) continue;
    const { data: saved } = await db.from("management_promises").select("result").eq("cik", co.cik).maybeSingle();
    const few = maxYears !== 5 && (!saved?.result?.promises || saved.result.promises.filter((p) => p.target || (isEventPromise(p) && p.deadline)).length < MIN_MEASURABLE);
    const e = await estimateTracker(co, { db, years: few ? EXTENDED_YEARS : undefined });
    total += e.usd;
    parts.push(`${co.ticker} $${e.usd.toFixed(2)} (${e.toRead} of ${e.filings} filings to read${few ? ", ten years" : ""}, ${e.proxies} proxy statements, ${e.investor} other 8-Ks to screen)`);
  }
  console.log(`Estimated AI cost: $${total.toFixed(2)} — ${parts.join("; ")}`);
  if (total > LIMIT && !process.argv.includes("--yes")) { console.log(`Over $${LIMIT}: stopping. Rerun with --yes to go ahead.`); process.exit(0); }
  const cap = setRunCap(total);
  console.log(`Hard stop for this run: $${cap.toFixed(2)} of AI spend (--max-spend=N to change).`);
}

let grand = 0;
for (const t of tickers) {
  const { data: co } = await db.from("companies").select("cik, ticker, name, fiscal_year_end").eq("ticker", t.toUpperCase()).maybeSingle();
  if (!co) { console.log(`\n${t}: not found`); continue; }
  console.log(`\n════ ${co.ticker} · ${co.name} ════`);
  // The score saved in the database before this run overwrites it.
  const { data: saved } = await db.from("management_promises").select("result, updated_at").eq("cik", co.cik).maybeSingle();
  const prev = saved?.result?.promises ? trackScore(saved.result.promises, { asOf: saved.result.asOf }) : null;
  const prevText = prev ? `previous saved score ${prev.enough ? prev.score : "not enough data"} (saved ${saved.updated_at.slice(0, 16).replace("T", " ")} UTC, tracker version ${saved.result.version ?? "?"})` : "no previous saved score";
  let r;
  let before = null;
  try {
    if (compare) {
      before = await runTracker(co, { maxYears, db, legacyEvidence: true, log: (m) => console.log(`  · (old evidence) ${m}`) });
    }
    r = await runTracker(co, { maxYears, db, log: (m) => console.log(`  · ${m}`) });
  } catch (err) {
    console.log(`  ✗ ${err.message}\n`);
    process.exitCode = 1;
    if (err.code === "ai_run_cap") break;
    continue;
  }
  if (jsonDir) (await import("node:fs")).writeFileSync(`${jsonDir}/${co.ticker}.json`, JSON.stringify(r, null, 1));
  const sc = trackScore(r.promises, { asOf: r.asOf });
  console.log(`\n  Track record score: ${sc.enough ? `${sc.score} (${sc.band})` : "Not enough data"}; ${prevText}`);
  console.log(`  ${headline(r.promises)}`);
  for (const l of [accuracyLine(r.promises, r.record), revisionLine(r.record)].filter(Boolean)) console.log(`  ${l}`);
  console.log("  Breakdown:");
  for (const l of sc.lines) console.log(`    · ${l}`);
  const groups = groupCounts(r.promises);
  console.log(`  Read ${r.years} years (${r.filingsRead} filings). CEO changes: ${(r.ceoChanges || []).map((c) => `took over ${c.effective} (announced ${c.filed})`).join(", ") || "none found"}.`);
  for (const g of Object.values(groups)) console.log(`  ${g.label}: ${groupLine(g)} (${g.total} in all, ${g["cant-verify"]} can't verify)`);
  if (r.dataReason) console.log(`  Not enough data: ${r.dataReason}`);
  const lists = mainLists(r.promises);
  for (const [title, items] of [["Biggest promises kept", lists.kept], ["Biggest promises missed", lists.missed]]) {
    console.log(`  ${title}:`);
    for (const p of items) { const o = oneLiner(p); console.log(`    [${STATUS[p.status]}] ${o.promised} → ${o.happened}${p.oneTime ? ` · one-time item: "${p.oneTime.quote}"` : ""}`); }
    if (!items.length) console.log("    (none)");
  }
  console.log(`\n  ${r.summary}`);
  console.log(`  Filings ${r.firstFiled} to ${r.lastFiled}; latest period reported ${r.asOf}.`);
  for (const g of r.record.gaps) console.log(`  • ${g.text}`);
  if (r.record.revisions) console.log(`  • ${r.record.revisions.text}`);
  if (before) {
    const cv = (x) => x.record.counts["cant-verify"] || 0;
    const checkable = (x) => x.promises.filter((p) => p.status !== "too-early").length;
    const drop = cv(before) - cv(r);
    console.log(`  Can't verify: ${cv(before)} of ${checkable(before)} checkable promises with the old evidence, ${cv(r)} of ${checkable(r)} now (${drop >= 0 ? "down" : "up"} ${Math.abs(drop)}${cv(before) ? `, ${Math.round((Math.abs(drop) / cv(before)) * 100)}%` : ""}).`);
  }
  const printChain = (p) => {
    console.log(`    ${chainText(p) || `Guided ${compactTarget(p.target)} (single figure, not revised).`}`);
    for (const s of p.chain || []) console.log(`      ${s.change.padEnd(10)} ${compactTarget(s.target).padEnd(16)} ${s.date}  "${s.quote}"  ${s.url}`);
  };
  if (chainArg) {
    const [m, ends] = chainArg.split(":");
    for (const p of r.promises.filter((x) => x.metric === m && x.deadline?.ends === ends && x.chain)) {
      console.log(`\n  Chain ${METRICS[m]?.label} for the period ending ${ends}: [${STATUS[p.status]}]${p.target.approx ? " (approximately: 5%/10% band)" : ""}${p.adjusted ? " (adjusted measure)" : ""}`);
      printChain(p);
      for (const e of p.evidence || []) console.log(`      evidence: ${e.kind === "sec-data" ? `${e.label}: ${fmt(e.value, e.unit)}` : `"${e.quote}" (${e.label}, filed ${e.filed})`} ${e.url || ""}`);
    }
  }
  console.log("\n  Examples:");
  for (const p of pickExamples(r.promises, examples)) {
    console.log(`\n  [${STATUS[p.status]}] ${METRICS[p.metric]?.label} · made ${p.dateMade} in ${p.filing.label} (${p.filing.accession})${p.deadline ? ` · deadline ${p.deadline.date}` : " · no deadline"}`);
    console.log(`    Quote: "${p.quote}"`);
    console.log(`    Source: ${p.filing.url}`);
    if (p.chain?.length > 1) { console.log("    Guidance chain:"); printChain(p); }
    if (p.basisUsed) console.log(`    Buybacks compared on a ${p.basisUsed} basis${p.basisUsed === "net" ? " (repurchases minus stock issued to employees)" : " (gross repurchases)"}`);
    if (p.target) console.log(`    Target: ${p.target.kind} ${fmt(p.target.lo, p.target.unit)}${p.target.hi !== p.target.lo ? ` to ${fmt(p.target.hi, p.target.unit)}` : ""}${p.adjusted ? " (adjusted measure)" : ""}`);
    if (p.actual) console.log(`    Actual: ${fmt(p.actual.value, p.actual.unit)} (${p.actual.source === "sec-data" ? "SEC financial data" : "quoted from a later filing"})${typeof p.gap === "number" ? `, gap ${p.target.unit === "percent" ? `${(p.gap * 100).toFixed(1)} pts` : p.target.unit === "usd_per_share" ? `$${p.gap.toFixed(2)}` : `${(p.gap * 100).toFixed(1)}%`}` : ""}`);
    for (const e of p.evidence || []) {
      if (e.kind === "sec-data") console.log(`    Evidence: ${e.label}: ${fmt(e.value, e.unit)} ${e.url || ""}`);
      else console.log(`    Evidence (${e.label}, filed ${e.filed}): "${e.quote}" ${e.url}`);
    }
    if (p.note) console.log(`    Note: ${p.note}`);
  }
  if (before) console.log(`\n  Cost of the old-evidence comparison run: $${before.cost.usd.toFixed(4)} (not part of a normal run)`);
  console.log(`\n  Cost: $${r.cost.usd.toFixed(4)} in ${r.seconds}s`);
  for (const s of r.cost.steps) console.log(`    ${s.step.padEnd(8)} ${s.model.padEnd(18)} ${String(s.calls).padStart(3)} calls  ${String(s.input).padStart(7)} in  ${String(s.output).padStart(6)} out  $${s.usd.toFixed(4)}`);
  grand += r.cost.usd;
}
if (tickers.length > 1) console.log(`\nTotal cost: $${grand.toFixed(4)}`);
