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

test("a result is public when the first filing reporting it was filed", () => {
  assert.deepEqual(resultPublic(P({ status: "kept", evidence: [ev("2022-04-28"), ev("2022-02-01")] })), { date: "2022-02-01", estimated: false }, "the first filing reporting it");
  assert.deepEqual(resultPublic(P({ status: "missed", actual: { value: 9e9, text: "$9.0 billion", source: "filing" }, evidence: [ev("2022-02-01", "Revenue guidance remains $10 billion."), ev("2022-04-28", "Revenue was $9.0 billion.")] })), { date: "2022-04-28", estimated: false }, "a figure: the filing whose quote holds it");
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

test("as-of: an overdue event is missed only when a filing public by then says it's late; silence is unconfirmed", async () => {
  const { graceEnd, OVERDUE_UNCONFIRMED } = await import("./dataset.js");
  assert.equal(graceEnd("2025-12-31"), "2026-03-31");
  assert.equal(graceEnd("2025-11-30"), "2026-02-28");
  const base = { metric: "launch", quote: "Preparation of Semi factory continues and is on track to begin production by end of 2025.", dateMade: "2024-07-23", filing: filing("2024-07-23"), deadline: { kind: "date", ends: "2025-12", date: "2025-12-31" } };
  const late = { ...base, id: "late", status: "missed", evidence: [ev("2026-10-21", "We began volume production of Tesla Semi.")], updates: [{ filed: "2026-01-28", kind: "now expected later", quote: "Semi and Cybercab, both slated for volume production in 2026." }] };
  const quiet = { ...base, id: "quiet", status: "partly", evidence: [ev("2026-07-22", "Semi production began in June 2026.")] };
  const never = { ...base, id: "never", status: "cant-verify", evidence: [], updates: [{ filed: "2026-01-28", kind: "delayed", quote: "Semi was delayed." }] };
  const r = { cik: 1, ticker: "T", version: 4, years: 5, promises: [late, quiet, never] };
  const at = (d) => Object.fromEntries(promisesAsOf(r, d).map((p) => [p.id, p.status]));
  assert.deepEqual(at("2025-12-31"), { late: "awaiting-result", quiet: "awaiting-result", never: "awaiting-result" }, "within the grace quarter");
  assert.deepEqual(at("2026-03-31"), { late: "missed", quiet: OVERDUE_UNCONFIRMED, never: OVERDUE_UNCONFIRMED }, "missed only with an update saying it's late; can't verify is never missed");
  assert.deepEqual(at("2026-09-30"), { late: "missed", quiet: "partly", never: OVERDUE_UNCONFIRMED }, "the reported result replaces it");
  const s = asOfScore(r, "2026-03-31");
  assert.equal(s.missed_overdue, 1);
  assert.equal(s.overdue_unconfirmed, 2);
  assert.equal(s.resolved, 1, "unconfirmed stays out of the score");
  // An update from after the date isn't known yet.
  assert.equal(at("2026-03-31").late, "missed");
  assert.equal(promisesAsOf({ ...r, promises: [{ ...late, updates: [{ ...late.updates[0], filed: "2026-04-20" }] }] }, "2026-03-31")[0].status, OVERDUE_UNCONFIRMED);
  const fig = P({ id: "fig", status: "kept", evidence: [ev("2022-06-01")] });
  assert.equal(promisesAsOf({ ...r, promises: [fig] }, "2022-03-31")[0].status, "awaiting-result", "figures wait for the filing reporting them");
});

test("event updates: a later filing naming the event and saying it's late", async () => {
  const { eventUpdates, eventNames, widenQuote } = await import("./promises.js");
  const p = { id: "s", metric: "launch", quote: "Preparation of Semi factory continues and is on track to begin production by end of 2025.", dateMade: "2024-07-23", deadline: { kind: "date", ends: "2025-12", date: "2025-12-31" } };
  assert.deepEqual(eventNames(p), ["semi"], "a capitalized first word isn't a name");
  const filings = {
    F1: { filed: "2025-10-22", url: "u1", form: "10-Q", forward: ["Additionally, we continued development of Semi and Cybercab, both slated for volume production in 2026."], results: [] },
    F2: { filed: "2025-04-22", url: "u2", form: "10-Q", forward: ["Preparation of the Semi factory continues and remains on track with builds scheduled to start by the end of 2025."], results: ["Cybercab production was delayed."] },
    F3: { filed: "2024-01-01", url: "u3", form: "10-K", forward: ["Semi was delayed to 2026."], results: [] },
  };
  const u = eventUpdates(p, filings);
  assert.deepEqual(u.map((x) => [x.filed, x.kind]), [["2025-10-22", "now expected later"]], "same-year restatement, other products and earlier filings don't count");
  assert.deepEqual(eventUpdates({ ...p, metric: "revenue" }, filings), [], "events only");
  assert.equal(eventUpdates(p, { X: { filed: "2026-01-28", forward: ["The Semi program was cancelled."], results: [] } })[0].kind, "cancelled");
  assert.equal(widenQuote("which we expect to begin launching later this year in parts of the U.S.", "This will unlock the Robotaxi business, which we expect to begin launching later this year in parts of the U.S."), "This will unlock the Robotaxi business, which we expect to begin launching later this year in parts of the U.S.");
});

test("page count: overdue promises the tracker couldn't verify, with and without a later update", async () => {
  const { overdueUnconfirmed } = await import("./dataset.js");
  const ev = (o) => ({ metric: "launch", quote: "We expect to launch X in 2025.", deadline: { kind: "year", ends: "2025-12", date: "2025-12-31" }, status: "cant-verify", ...o });
  const r = overdueUnconfirmed([ev({}), ev({ updates: [{ filed: "2026-01-01" }] }), ev({ status: "kept" }), ev({ deadline: { kind: "year", ends: "2026-12", date: "2026-12-31" } }), ev({ metric: "revenue" })], "2026-06-30");
  assert.deepEqual(r, { n: 3, withUpdate: 1 });
});
