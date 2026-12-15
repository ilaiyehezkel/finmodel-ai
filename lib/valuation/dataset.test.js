import test from "node:test";
import assert from "node:assert/strict";
import { confidenceOf, CONFIDENCE, resultPublic, accessionFromUrl, promisesAsOf, asOfScore, quarterEnds, judgmentRows, chainRows, asOfRows, runRow, chainId } from "./dataset.js";
import { trackScore } from "./promises.js";

const filing = (filed, form = "10-Q") => ({ accession: `0000000000-${filed.slice(2, 4)}-000001`, form, label: form, filed, url: "u" });
const ev = (filed, quote = "Revenue was $10.2 billion.") => ({ kind: "filing", quote, filed, url: "u", accession: "x", label: "10-Q" });
const P = (o) => ({ id: o.id || "a:1", metric: "revenue", quote: "We expect revenue of about $10 billion.", dateMade: "2021-02-01", filing: filing("2021-02-01"), deadline: { kind: "year", ends: "2021-12", date: "2021-12-31" }, target: { lo: 1e10, hi: 1e10, unit: "usd", kind: "point", text: "about $10 billion" }, ...o });

test("confidence: numbers checked in code vs AI judged", () => {
  assert.equal(confidenceOf(P({ status: "kept", actual: { value: 1.02e10, source: "sec-data" }, evidence: [{ kind: "sec-data" }] })).confidence, CONFIDENCE.code);
  assert.deepEqual(confidenceOf(P({ status: "kept", adjusted: true, actual: { value: 1.02e10, source: "filing", text: "$10.2 billion" }, evidence: [ev("2022-02-01")] })), { confidence: CONFIDENCE.code, basis: "number-in-exact-quote" });
  assert.deepEqual(confidenceOf({ metric: "launch", status: "kept", evidence: [ev("2018-02-01")] }), { confidence: CONFIDENCE.ai, basis: "ai-read-later-filings" });
  assert.equal(confidenceOf({ metric: "launch", status: "missed", silent: { through: "2020-01-01" } }).basis, "rule-never-mentioned-again");
  assert.equal(confidenceOf({ metric: "launch", status: "too-early" }).confidence, CONFIDENCE.code);
});

test("a result is public when the latest filing it rests on was filed", () => {
  assert.deepEqual(resultPublic(P({ status: "kept", evidence: [ev("2022-02-01"), ev("2022-04-28")] })), { date: "2022-04-28", estimated: false });
  assert.equal(resultPublic(P({ status: "cant-verify", evidence: [ev("2022-02-01")] })), null);
  assert.equal(accessionFromUrl("https://www.sec.gov/Archives/edgar/data/21344/000162828026010047/"), "0001628280-26-010047");
  const sec = P({ status: "kept", evidence: [{ kind: "sec-data", url: "https://www.sec.gov/Archives/edgar/data/21344/000162828026010047/" }] });
  assert.deepEqual(resultPublic(sec, { filedOf: (a) => (a === "0001628280-26-010047" ? "2026-02-20" : null) }), { date: "2026-02-20", estimated: false });
  assert.deepEqual(resultPublic(sec), { date: "2022-03-31", estimated: true }, "unknown filing date: deadline + 90 days, flagged");
});

test("as-of: nothing from after the date is used", () => {
  const result = { cik: 1, ticker: "X", version: 4, years: 5, firstFiled: "2020-01-01", promises: [
    P({ id: "a", status: "kept", evidence: [ev("2022-02-01")] }),
    P({ id: "b", status: "missed", dateMade: "2022-03-01", deadline: { kind: "year", ends: "2022-12", date: "2022-12-31" }, evidence: [ev("2023-02-01")] }),
    P({ id: "c", status: "kept", dateMade: "2023-05-01", deadline: { kind: "year", ends: "2023-12", date: "2023-12-31" }, evidence: [ev("2024-02-01")] }),
  ] };
  const at = (d) => Object.fromEntries(promisesAsOf(result, d).map((p) => [p.id, p.status]));
  assert.deepEqual(at("2021-06-30"), { a: "too-early" });
  assert.deepEqual(at("2021-12-31"), { a: "awaiting-result" }, "deadline passed, result not filed yet");
  assert.deepEqual(at("2022-03-31"), { a: "kept", b: "too-early" });
  assert.deepEqual(at("2023-03-31"), { a: "kept", b: "missed" });
  assert.deepEqual(at("2024-03-31"), { a: "kept", b: "missed", c: "kept" });
  const s = asOfScore(result, "2023-03-31");
  assert.equal(s.resolved, 2);
  assert.equal(s.promises_known, 2);
});

test("as-of: guidance given later isn't known; five years is measured from the date", () => {
  const p = P({ id: "g", status: "kept", evidence: [ev("2022-02-01")], chain: [{ date: "2021-02-01", target: { lo: 1e10, hi: 1e10, unit: "usd" }, change: "original" }, { date: "2021-07-30", target: { lo: 1.1e10, hi: 1.1e10, unit: "usd" }, change: "raised" }] });
  const r = { cik: 1, ticker: "X", version: 4, years: 10, promises: [p, P({ id: "old", dateMade: "2015-02-01", status: "kept", evidence: [ev("2016-02-01")] })] };
  assert.equal(promisesAsOf(r, "2021-06-30").find((x) => x.id === "g").chain.length, 1);
  assert.equal(promisesAsOf(r, "2021-06-30").find((x) => x.id === "old").older, true);
  assert.equal(promisesAsOf(r, "2019-06-30").find((x) => x.id === "old").older, undefined);
  assert.equal(promisesAsOf({ ...r, years: 5 }, "2021-06-30").some((x) => x.id === "old"), false, "a five-year run looks back five years");
});

test("as-of on the run's own date matches the live score", () => {
  const result = { cik: 1, ticker: "X", version: 4, years: 5, asOf: "2024-06-30", promises: [
    P({ id: "a", status: "kept", evidence: [ev("2022-02-01")] }),
    P({ id: "b", status: "missed", evidence: [ev("2022-02-01")], metric: "eps", dateMade: "2021-03-01" }),
    P({ id: "c", status: "partly", evidence: [ev("2023-02-01")], dateMade: "2022-03-01", deadline: { kind: "year", ends: "2022-12", date: "2022-12-31" } }),
    P({ id: "d", status: "kept", evidence: [ev("2023-02-01")], dateMade: "2022-03-02", metric: "capex", deadline: { kind: "year", ends: "2022-12", date: "2022-12-31" } }),
  ] };
  assert.equal(asOfScore(result, "2024-06-30").score, trackScore(result.promises, { asOf: "2024-06-30" }).score);
});

test("rows carry stable ids, version, computed time and confidence", () => {
  const result = { cik: 21344, ticker: "KO", version: 4, years: 5, firstFiled: "2021-06-01", asOf: "2022-06-30", promises: [P({ id: "acc:abc", status: "kept", evidence: [ev("2022-02-01")], chain: [{ date: "2021-02-01", target: { lo: 1e10, hi: 1e10, unit: "usd", text: "$10 billion" }, change: "original", accession: "acc" }] })] };
  const run = { id: 7, computedAt: "2022-07-01T00:00:00Z" };
  const [j] = judgmentRows(result, run);
  assert.equal(j.promise_id, "acc:abc");
  assert.equal(j.chain_id, chainId(21344, result.promises[0]));
  assert.equal(j.tracker_version, 4);
  assert.equal(j.computed_at, run.computedAt);
  assert.equal(j.confidence, CONFIDENCE.ai);
  assert.equal(j.result_public_date, "2022-02-01");
  assert.equal(chainRows(result, run).length, 1);
  assert.deepEqual(asOfRows(result, run).map((r) => r.as_of), ["2021-06-30", "2021-09-30", "2021-12-31", "2022-03-31", "2022-06-30"]);
  assert.equal(runRow(result, run).promises, 1);
  assert.deepEqual(quarterEnds("2022-01-01", "2022-07-01"), ["2022-03-31", "2022-06-30"]);
});

test("dataset migration: server-only tables, history append-only", async () => {
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync(new URL("../../supabase/migrations/20261218000000_promise_dataset.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /create policy/i, "no policies: only the service role can reach them");
  assert.doesNotMatch(sql, /grant [^;]* to (?:anon|authenticated)/i);
  assert.doesNotMatch(sql, /@/, "no emails in the migration");
  assert.match(sql, /array\['tracker_runs', 'tracker_judgments', 'tracker_chain_steps', 'tracker_asof_scores'\]/);
  assert.match(sql, /revoke all on public\.%I from public, anon, authenticated, service_role/);
  assert.match(sql, /grant select, insert on public\.%I to service_role/);
  assert.doesNotMatch(sql, /grant [^;]*(?:update|delete)[^;]*tracker_/i, "history is never updated or deleted");
  for (const t of ["accuracy_samples", "accuracy_reviews"]) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
    assert.match(sql, new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
  }
  assert.doesNotMatch(sql, /grant [^;]*delete[^;]*accuracy_/i);
});
