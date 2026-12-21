// The verified test set (goldenSet.json): every figure FinModel stores for
// the latest 10-K of 30 companies must be within 0.5% of the value read from
// that 10-K. Runs with every `npm test` when the database keys are in the
// environment (npm test loads .env.local when it exists); without them the
// database comparison is skipped and says so.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const SET = JSON.parse(readFileSync(new URL("./goldenSet.json", import.meta.url), "utf8"));
const FIELDS = ["revenue", "operating_income", "net_income", "operating_cash_flow", "capex", "cash", "short_term_investments", "total_debt", "dividends_paid", "dividends_per_share"];
const TOL = SET.tolerance;

// Within tolerance of the recorded value; "no dividend" may be 0 or missing.
export function matches(recorded, ours, field) {
  const none = (v) => v === null || v === undefined || (field.startsWith("dividends") && v === 0);
  if (none(recorded) || none(ours)) return none(recorded) && none(ours);
  if (recorded === 0) return Math.abs(ours) < 1;
  return Math.abs(ours - recorded) <= Math.abs(recorded) * TOL;
}

test("test set: 30 companies with every required kind, each tied to its 10-K", () => {
  const cs = SET.companies;
  assert.equal(cs.length, 30);
  assert.equal(new Set(cs.map((c) => c.ticker)).size, 30);
  const kinds = cs.map((c) => c.category.toLowerCase()).join(" | ");
  for (const k of ["retail", "technology", "bank", "insurer", "utility", "reit", "energy", "industrial", "healthcare", "money-losing", "negative equity", "recent ipo", "share classes", "special dividend"]) {
    assert.ok(kinds.includes(k), `covers ${k}`);
  }
  for (const t of ["GOOGL", "BRK-B", "COST"]) assert.ok(cs.some((c) => c.ticker === t), t);
  for (const c of cs) {
    assert.equal(c.form, "10-K", c.ticker);
    assert.match(c.accession, /^\d{10}-\d{2}-\d{6}$/, c.ticker);
    assert.match(c.url, new RegExp(`^https://www\\.sec\\.gov/Archives/edgar/data/${c.filerCik ?? c.cik}/${c.accession.replace(/-/g, "")}/`), c.ticker);
    for (const f of FIELDS) assert.ok(f in c.values, `${c.ticker} ${f}`);
    assert.ok(c.sharesCover.total > 0 && c.sharesCover.asOf, `${c.ticker} cover shares`);
    // A known gap or accepted restatement always says why.
    for (const g of Object.values(c.knownGaps || {})) assert.ok(g.why?.length > 20 && Number.isFinite(g.finmodel));
    // null: the figure is deliberately not shown (e.g. no recast figure
    // after a spin-off, lib/market/recasts.js).
    for (const a of Object.values(c.acceptedRestatements || {})) assert.ok(a.why?.length > 20 && (Number.isFinite(a.value) || a.value === null));
  }
});

test("matches: 0.5% tolerance, no-dividend equivalence", () => {
  assert.ok(matches(100, 100.4, "revenue"));
  assert.ok(!matches(100, 100.6, "revenue"));
  assert.ok(matches(-3646, -3650, "net_income"));
  assert.ok(!matches(-3646, 3646, "net_income"));
  assert.ok(matches(0, null, "dividends_per_share"));
  assert.ok(!matches(null, 5, "short_term_investments"));
});

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;

test("FinModel's stored 10-K figures match the verified test set within 0.5%", { skip: !(url && key) && "no database keys in the environment (.env.local)" }, async () => {
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const ciks = SET.companies.map((c) => c.cik);
  const [{ data: cos, error: e1 }, { data: rows, error: e2 }] = await Promise.all([
    db.from("companies").select("*").in("cik", ciks),
    db.from("financials").select(`cik, period_end, ${FIELDS.join(", ")}`).eq("period_type", "FY").in("cik", ciks),
  ]);
  assert.ifError(e1);
  assert.ifError(e2);
  const failures = [];
  const gaps = [];
  let sharesSkipped = 0;
  for (const c of SET.companies) {
    const co = cos.find((x) => x.cik === c.cik);
    const row = rows.find((r) => r.cik === c.cik && r.period_end === c.periodEnd);
    if (!co || !row) { failures.push(`${c.ticker}: no fiscal-year row for ${c.periodEnd}`); continue; }
    for (const f of FIELDS) {
      // Debt isn't used by any method for banks and insurers.
      if (f === "total_debt" && co.is_financial) continue;
      const ours = row[f];
      const gap = c.knownGaps?.[f];
      if (gap) {
        if (!matches(gap.finmodel, ours, f)) failures.push(`${c.ticker} ${f}: known gap changed (now ${ours}, documented ${gap.finmodel}); recheck against ${c.values[f]}`);
        else gaps.push(`${c.ticker} ${f}: ${ours} vs ${c.values[f]} in the 10-K (known gap)`);
        continue;
      }
      const restated = c.acceptedRestatements?.[f];
      const okRestated = restated && (restated.value === null ? ours == null : matches(restated.value, ours, f));
      if (okRestated || (restated?.value !== null && matches(c.values[f], ours, f))) continue;
      failures.push(`${c.ticker} ${f}: FinModel ${ours}, 10-K ${c.values[f]} (${c.url})`);
    }
    // Cover-page shares: the stored 10-K count, or the latest count when it
    // comes from the same cover page.
    const tenK = co.shares_10k ?? (co.shares_as_of === c.sharesCover.asOf ? co.shares_outstanding : null);
    if (tenK == null) sharesSkipped++;
    // After a stock split the stored count is on the new basis (splits.js).
    else if (!matches(c.acceptedRestatements?.shares_cover?.value ?? c.sharesCover.total, tenK, "shares")) failures.push(`${c.ticker} cover shares: FinModel ${tenK}, 10-K ${c.sharesCover.total}`);
  }
  if (gaps.length) console.log(`Known gaps (documented in goldenSet.json):\n  ${gaps.join("\n  ")}`);
  if (sharesSkipped) console.log(`Cover shares: ${sharesSkipped} companies not compared (the 10-K count is stored once migration 20261226000000 is applied and the companies are refreshed).`);
  assert.deepEqual(failures, []);
});
