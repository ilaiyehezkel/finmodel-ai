// Guidance and news excerpts, and the citations on proposed assumptions.
import test from "node:test";
import assert from "node:assert/strict";
import {
  htmlToText, extractPassages, mdaSection, latestFilings, pickExhibit, pickHeadlines, secExcerpts, companyMentions,
  buildEvidence, citationsFor, GROUNDING_RULES, MAX_CHARS_PER_SOURCE,
} from "./guidance.js";
import { proposeFor, historyDefaults } from "./assumptions.js";
import { hasForbiddenWords } from "./wording.js";

const RELEASE = `<html><body>
<p>Acme Corp Reports Third Quarter Results</p>
<p>Revenue rose 12% to a record, and operating margin expanded 150 basis points.</p>
<p>For the full year 2027, Acme expects revenue growth of 11% to 13% and an operating margin of about 24%.</p>
<p>The company expects capital expenditures of roughly 6% of revenue next year.</p>
<p>The Board raised the quarterly dividend by 7% and authorized a new share repurchase program.</p>
<p>This press release contains forward-looking statements, and actual results may differ due to risks and uncertainties, including that growth may slow.</p>
<p>Investors should not place undue reliance on these forward-looking statements about revenue growth.</p>
<table><tr><td>Revenue</td><td>&#36;1,234</td></tr></table>
</body></html>`;

test("excerpts: outlook and guidance passages, without legal boilerplate, within budget", () => {
  const text = htmlToText(RELEASE);
  assert.ok(text.includes("$1,234"));
  const p = extractPassages(text);
  assert.ok(p.some((s) => s.includes("expects revenue growth of 11% to 13%")));
  assert.ok(p.some((s) => /capital expenditures/.test(s)));
  assert.ok(!p.some((s) => /forward-looking|undue reliance/.test(s)));
  assert.ok(p.join(" ").length <= MAX_CHARS_PER_SOURCE);
  // Document order is kept.
  assert.ok(p.findIndex((s) => /full year 2027/.test(s)) < p.findIndex((s) => /capital expenditures/.test(s)));
});

test("MD&A: the real section, not the table of contents", () => {
  const doc = "Table of contents\nItem 7. Management's Discussion and Analysis 34\nItem 7A. Quantitative and Qualitative Disclosures About Market Risk 50\n"
    + "Item 7. Management's Discussion and Analysis of Financial Condition\nWe expect revenue to grow in the mid-single digits in 2027 as demand improves across all segments.\n".repeat(3)
    + "Item 7A. Quantitative and Qualitative Disclosures About Market Risk\nWe expect interest rates to remain volatile, affecting our margins next year.";
  const mda = mdaSection(doc);
  assert.match(mda, /mid-single digits/);
  assert.doesNotMatch(mda, /interest rates to remain volatile/);
});

test("filings: latest 8-K with Item 2.02 (earnings), latest 10-K or 10-Q, and the press release exhibit", () => {
  const subs = { filings: { recent: {
    form: ["8-K", "10-Q", "8-K", "10-K", "8-K"],
    accessionNumber: ["a-5", "a-4", "a-3", "a-2", "a-1"],
    filingDate: ["2026-11-20", "2026-11-01", "2026-10-25", "2026-02-01", "2026-01-20"],
    reportDate: ["2026-11-19", "2026-09-30", "2026-10-25", "2025-12-31", "2026-01-20"],
    primaryDocument: ["x.htm", "q3.htm", "er.htm", "k.htm", "er0.htm"],
    items: ["5.02", "", "2.02,9.01", "", "2.02,9.01"],
  } } };
  const f = latestFilings(subs);
  assert.equal(f.earnings.accession, "a-3");
  assert.equal(f.periodic.accession, "a-4");
  const ex = pickExhibit({ directory: { item: [{ name: "er.htm" }, { name: "ex99-1.htm" }, { name: "ex99-2.htm" }, { name: "R1.htm" }] } });
  assert.equal(ex.name, "ex99-1.htm");
});

test("SEC excerpts: fetched through the injected client, one source per filing", async () => {
  const subs = { filings: { recent: {
    form: ["8-K", "10-Q"], accessionNumber: ["0000001-26-000010", "0000001-26-000009"], filingDate: ["2026-10-25", "2026-11-01"],
    reportDate: ["2026-10-25", "2026-09-30"], primaryDocument: ["er.htm", "q3.htm"], items: ["2.02,9.01", ""],
  } } };
  const urls = [];
  const get = async (url) => {
    urls.push(url);
    if (url.includes("submissions")) return subs;
    if (url.endsWith("index.json")) return { directory: { item: [{ name: "ex991.htm" }] } };
    if (url.endsWith("ex991.htm")) return RELEASE;
    if (url.endsWith("q3.htm")) return "Management's Discussion and Analysis\nWe anticipate full-year capital spending of about 6% of revenue as we expand capacity.";
    return null;
  };
  const out = await secExcerpts(1, { get });
  assert.deepEqual(out.map((s) => s.kind), ["earnings", "10-Q"]);
  assert.match(out[0].url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1\/000000126000010\/ex991\.htm$/);
  assert.ok(urls.every((u) => u.startsWith("https://")));
});

test("news: last 30 days of relevant headlines, newest first, no duplicates, capped", () => {
  const items = [
    { headline: "Acme raises full-year revenue outlook", url: "https://news.example/1", datetime: 1765000000, source: "Wire" },
    { headline: "Acme raises full-year revenue outlook", url: "https://news.example/2", datetime: 1764900000, source: "Other" },
    { headline: "Celebrity spotted at Acme store", url: "https://news.example/3", datetime: 1765100000, source: "Gossip" },
    { headline: "Acme to acquire Beta in $2 billion deal", url: "https://news.example/4", datetime: 1765050000, source: "Wire" },
    { headline: "No link", url: "", datetime: 1765060000 },
  ];
  const h = pickHeadlines(items, { dayKey: "2026-12-10" });
  assert.deepEqual(h.map((x) => x.url), ["https://news.example/4", "https://news.example/1"]);
  assert.equal(h[0].kind, "news");
  // Only headlines that name the company (ticker or first distinctive word).
  const m = companyMentions("JPM", "JPMORGAN CHASE & CO");
  assert.equal(m.word, "jpmorgan");
  const only = pickHeadlines([
    { headline: "JP Morgan raises 2027 outlook for loan growth", url: "https://n/1", datetime: 3 },
    { headline: "AXP turns dining into new growth drivers", url: "https://n/2", datetime: 2 },
    { headline: "Banks expect JPM to lead revenue growth", url: "https://n/3", datetime: 1 },
    { headline: "Chipotle stock soars as J.P. Morgan and Mizuho hike price targets", url: "https://n/4", datetime: 4 },
    { headline: "Morgan Stanley Raises Its JPMorgan Target to $373 on growth", url: "https://n/5", datetime: 5 },
  ], { dayKey: "d", mentions: m });
  assert.deepEqual(only.map((x) => x.url), ["https://n/1", "https://n/3"]);
  assert.equal(companyMentions("AAPL", "Apple Inc.").word, "apple");
});

const CO = { cik: 320193, ticker: "ACME", name: "Acme Corp", sector: "Industrials", industry: "Machinery", m: { revenue_ttm: 1e9, ebitda_ttm: 2e8 }, ttm: {}, fy: [], stats: [] };

test("citations: guidance is kept only when it's word for word in the cited excerpt", () => {
  const ev = buildEvidence(CO, [{ kind: "earnings", title: "Earnings release (Sep 2026)", url: "https://sec.example/er", passages: ["For the full year 2027, Acme expects revenue growth of 11% to 13%."] }]);
  const cites = citationsFor({
    sources: { revenueGrowth: "S1", wacc: "S9", ebitdaMargin: "H" },
    guidance: { revenueGrowth: "expects revenue growth of 11% to 13%", ebitdaMargin: "margin of 40%" },
  }, ["revenueGrowth", "wacc", "ebitdaMargin"], ev);
  assert.equal(cites.revenueGrowth.id, "S1");
  assert.equal(cites.revenueGrowth.url, "https://sec.example/er");
  assert.equal(cites.revenueGrowth.guidance, "expects revenue growth of 11% to 13%");
  assert.equal(cites.wacc.id, "H");                  // unknown source → SEC history
  assert.equal(cites.ebitdaMargin.guidance, undefined); // a quote that isn't in the excerpt is dropped
  assert.match(cites.ebitdaMargin.url, /sec\.gov\/cgi-bin\/browse-edgar.*CIK=320193/);
});

test("proposals: excerpts go to Claude as context; rates cite sources; SEC figures never change", async () => {
  const c = { ...CO, m: { ...CO.m, revenue_growth: 0.1 } };
  const sources = [{ kind: "earnings", title: "Earnings release (Sep 2026)", url: "https://sec.example/er", passages: ["For the full year 2027, Acme expects revenue growth of 11% to 13% on revenue of $9 billion."] }];
  let seen = null;
  const reply = JSON.stringify({
    revenueGrowth: [0.12, 0.1, 0.08, 0.06, 0.04], ebitdaMargin: 0.2, wacc: 0.09, terminalGrowth: 0.025,
    reasons: { revenueGrowth: "Management guided to 11 to 13% revenue growth in its Q3 earnings release.", ebitdaMargin: "Revenue will reach $9 billion.", wacc: "A typical rate.", terminalGrowth: "Long-run inflation." },
    sources: { revenueGrowth: "S1", ebitdaMargin: "H", wacc: "P", terminalGrowth: "H" },
    guidance: { revenueGrowth: "expects revenue growth of 11% to 13%" },
  });
  const out = await proposeFor("dcf", c, {
    consume: async () => ({ allowed: true, used: 1, limit: 20 }),
    ask: async (system, user) => { seen = { system, user }; return reply; },
    sources,
  });
  assert.ok(seen.system.endsWith(GROUNDING_RULES));
  assert.match(seen.user, /\[S1\] Earnings release/);
  assert.match(seen.user, /never take any financial figure/);
  assert.equal(out.source, "ai");
  assert.equal(out.citations.revenueGrowth.guidance, "expects revenue growth of 11% to 13%");
  assert.equal(out.citations.revenueGrowth.url, "https://sec.example/er");
  // A reason quoting a dollar figure is rejected (the rate stays, the reason is generic).
  assert.equal(out.reasons.ebitdaMargin, "AI-suggested.");
  // Only rates come back: every non-rate assumption is the SEC-history default.
  const d = historyDefaults(c);
  for (const k of ["taxRate", "daPct", "capexPct", "nwcPct"]) assert.equal(out.assumptions[k], d.assumptions[k], k);
  assert.deepEqual(Object.keys(out.assumptions).sort(), Object.keys(d.assumptions).sort());
  // Every assumption has a source with a link or a named default.
  // Rates only: capexFade is a switch, not an assumption with a source.
  for (const k of Object.keys(d.assumptions).filter((x) => typeof d.assumptions[x] !== "boolean")) assert.ok(out.citations[k]?.title, k);
  assert.deepEqual(out.sourcesUsed.map((s) => s.id), ["S1"]);
});

test("proposals: without excerpts, nothing extra is sent and history sources are cited", async () => {
  let user = null;
  const out = await proposeFor("ddm", { ...CO, traits: {} }, {
    consume: async () => ({ allowed: true }), ask: async (_s, u) => { user = u; return "{}"; }, sources: [],
  });
  assert.doesNotMatch(user, /Company guidance and news/);
  assert.equal(out.source, "history");
  assert.equal(out.citations.growth.id, "H");
  for (const r of Object.values(out.reasons)) assert.ok(!hasForbiddenWords(r));
});
