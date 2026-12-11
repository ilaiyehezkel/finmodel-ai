// Company guidance and news, used only to inform the rates Claude proposes.
//
// Sources, each cut down to a few short passages about outlook, guidance,
// growth, margins, capital spending, dividends, buybacks and major events:
//   • the latest earnings release (the exhibit to the latest 8-K with Item 2.02)
//   • the MD&A of the latest 10-K or 10-Q (outlook and guidance passages)
//   • company news headlines from the last 30 days (Finnhub)
//
// Nothing here ever becomes a financial figure: revenue, profit, cash, debt,
// shares and prices always come from SEC XBRL data. The excerpts are shown
// to Claude as context, and Claude must cite which one each rate rests on.
// Network access is injectable (`get`) so tests never touch the network.

export const MAX_PASSAGES_PER_SOURCE = 5;
export const MAX_CHARS_PER_SOURCE = 1200;
export const MAX_HEADLINES = 6;
export const NEWS_DAYS = 30;

// Topics worth passing on. Forward-looking words weigh double.
const FORWARD = /\b(outlook|guidance|guided|guides|expects?|expected|expecting|anticipates?|anticipated|forecasts?|projects?|projected|targets?|plans? to|intends? to|full[- ]year|next year|fiscal (?:year )?20\d\d|20\d\d (?:outlook|guidance))\b/i;
const TOPIC = /\b(revenue|sales|growth|grow|margin|margins|operating income|earnings per share|capital (?:expenditures?|spending)|capex|investment|dividends?|repurchases?|buybacks?|acquisitions?|acquire|merger|restructuring|layoffs?|spin-?off|divest\w*|net interest income|loan growth|deposits?|combined ratio|premiums?|cost savings|efficiency)\b/i;
// Legal boilerplate that matches the topic words but says nothing.
const BOILERPLATE = /(forward-looking statements?|safe harbor|price\s+targets|risks and uncertainties|undue reliance|Private Securities Litigation|non-GAAP financial measures? (?:is|are) (?:not|included)|reconciliation)/i;

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…", bull: "•" };

export function htmlToText(html) {
  return String(html || "")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<ix:header[\s\S]*?<\/ix:header>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|td)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export function sentences(text) {
  return String(text || "")
    .split(/\n+/)
    .flatMap((para) => para.split(/(?<=[.!?])\s+(?=[A-Z“"(])/))
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter((s) => s.length >= 40 && s.length <= 420);
}

export function scoreSentence(s) {
  if (BOILERPLATE.test(s)) return 0;
  const topic = TOPIC.test(s) ? 1 : 0;
  if (!topic) return 0;
  const forward = FORWARD.test(s) ? 2 : 0;
  const number = /\d+(\.\d+)?\s?%|\bpercent\b/i.test(s) ? 1 : 0;
  return topic + forward + number;
}

// The best few passages, kept in document order, within a character budget.
export function extractPassages(text, { max = MAX_PASSAGES_PER_SOURCE, maxChars = MAX_CHARS_PER_SOURCE, minScore = 3 } = {}) {
  const all = sentences(text).map((s, i) => ({ s, i, score: scoreSentence(s) })).filter((x) => x.score >= minScore);
  const seen = new Set();
  const picked = [];
  let chars = 0;
  for (const x of [...all].sort((a, b) => b.score - a.score || a.i - b.i)) {
    const key = x.s.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    if (picked.length >= max || chars + x.s.length > maxChars) continue;
    seen.add(key);
    picked.push(x);
    chars += x.s.length;
  }
  return picked.sort((a, b) => a.i - b.i).map((x) => x.s);
}

// The MD&A part of a 10-K or 10-Q: from the last "Management's Discussion
// and Analysis" heading that starts real text (the first is usually the
// table of contents) to the market risk section.
export function mdaSection(text) {
  const t = String(text || "");
  const re = /management[’']s discussion and analysis/gi;
  const starts = [];
  let m;
  while ((m = re.exec(t))) starts.push(m.index);
  if (!starts.length) return t.slice(0, 200000);
  let best = starts[0];
  let bestLen = -1;
  for (const st of starts) {
    const rest = t.slice(st + 40);
    const end = rest.search(/quantitative and qualitative disclosures? about market risk/i);
    const len = end === -1 ? rest.length : end;
    if (len > bestLen) { bestLen = len; best = st; }
  }
  return t.slice(best, best + 40 + Math.min(bestLen, 250000));
}

// ── SEC filings ─────────────────────────────────────────────────

const pad = (cik) => String(cik).padStart(10, "0");
const archive = (cik, accn) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accn.replace(/-/g, "")}`;

// The latest earnings release 8-K (Item 2.02) and the latest 10-K or 10-Q,
// from the company's submissions file.
export function latestFilings(submissions) {
  const r = submissions?.filings?.recent;
  if (!r?.form) return { earnings: null, periodic: null };
  const rows = r.form.map((form, i) => ({
    form, accession: r.accessionNumber[i], filed: r.filingDate[i], reportDate: r.reportDate?.[i] || null,
    primaryDocument: r.primaryDocument[i], items: String(r.items?.[i] || ""),
  }));
  const byDate = (a, b) => (a.filed < b.filed ? 1 : -1);
  const earnings = rows.filter((x) => x.form === "8-K" && /(^|,)\s*2\.02\b/.test(x.items)).sort(byDate)[0] || null;
  const periodic = rows.filter((x) => x.form === "10-K" || x.form === "10-Q").sort(byDate)[0] || null;
  return { earnings, periodic };
}

// The press release exhibit (EX-99.1, else the first EX-99) in a filing index.
export function pickExhibit(index) {
  const items = index?.directory?.item || [];
  const htm = items.filter((i) => /\.(htm|html|txt)$/i.test(i.name));
  return htm.find((i) => /ex-?99[-_.]?0?1\b|ex991|exhibit991|ex99-1/i.test(i.name))
    || htm.find((i) => /ex-?99/i.test(i.name))
    || null;
}

const quarterLabel = (f) => {
  if (!f.reportDate) return "";
  const d = new Date(`${f.reportDate}T00:00:00Z`);
  return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCFullYear()}`;
};

// Excerpts from one earnings-release 8-K (its press release exhibit).
export async function earningsExcerpt(cik, f, { get }) {
  const index = await get(`${archive(cik, f.accession)}/index.json`, "json");
  const ex = pickExhibit(index);
  if (!ex) return null;
  const url = `${archive(cik, f.accession)}/${ex.name}`;
  // Releases are short and mostly results, so results passages count too
  // (forward-looking ones still rank first).
  const passages = extractPassages(htmlToText(await get(url, "text")), { minScore: 2 });
  return passages.length ? {
    key: f.accession, kind: "earnings", url, filed: f.filed,
    title: `Earnings release${f.reportDate ? ` (${quarterLabel(f)})` : ""}, filed ${f.filed}`,
    passages,
  } : null;
}

// Outlook passages from the MD&A of one 10-K or 10-Q.
export async function periodicExcerpt(cik, f, { get }) {
  const url = `${archive(cik, f.accession)}/${f.primaryDocument}`;
  const passages = extractPassages(mdaSection(htmlToText(await get(url, "text"))));
  return passages.length ? {
    key: f.accession, kind: f.form, url, filed: f.filed,
    title: `${f.form} management discussion (outlook), filed ${f.filed}`,
    passages,
  } : null;
}

// Excerpts from the latest earnings release and 10-K/10-Q. `get(url, as)`
// fetches JSON or text with the SEC's required User-Agent. Each source is
//   { key, kind, title, url, filed, passages: [...] }
export async function secExcerpts(cik, { get }) {
  const subs = await get(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`, "json");
  const { earnings, periodic } = latestFilings(subs);
  const settled = await Promise.allSettled([
    earnings ? earningsExcerpt(cik, earnings, { get }) : null,
    periodic ? periodicExcerpt(cik, periodic, { get }) : null,
  ]);
  return settled.map((x) => (x.status === "fulfilled" ? x.value : null)).filter(Boolean);
}

export const submissionsUrl = (cik) => `https://data.sec.gov/submissions/CIK${pad(cik)}.json`;

// ── News headlines ──────────────────────────────────────────────

const iso = (d) => d.toISOString().slice(0, 10);

// Finnhub company news for the last 30 days, kept to headlines about the
// same topics. `get(url)` adds the API key header.
export async function newsExcerpts(ticker, { get, now = new Date(), name = "" }) {
  const from = new Date(now.getTime() - NEWS_DAYS * 86400000);
  const symbol = ticker.replace(/-/g, ".");
  const items = await get(`https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(symbol)}&from=${iso(from)}&to=${iso(now)}`, "json");
  return pickHeadlines(items, { dayKey: iso(now), mentions: companyMentions(ticker, name) });
}

const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const GENERIC = new Set(["the", "inc", "corp", "co", "company", "group", "holdings", "international", "american", "first", "united", "national", "bank", "of"]);

// Words a headline must contain to be about this company: the ticker, and
// the first distinctive word of its name ("JPMORGAN CHASE & CO" → "jpmorgan",
// matched with spaces removed, so "JP Morgan" counts).
export function companyMentions(ticker, name) {
  const first = String(name || "").split(/[^A-Za-z0-9]+/).find((w) => w.length >= 3 && !GENERIC.has(w.toLowerCase()));
  return { ticker: String(ticker || "").toUpperCase().replace(/-/g, "."), word: first ? squash(first) : null };
}

// About the company: its ticker anywhere, or its name within the first four
// words (so "TSMC … Apple supplier" or "Chipotle … as J.P. Morgan hikes" don't count).
function mentions(headline, m) {
  if (!m) return true;
  if (m.ticker && new RegExp(`\\b${m.ticker.replace(/\./g, "\\.")}\\b`).test(headline)) return true;
  return !!m.word && squash(headline.split(/\s+/).slice(0, 4).join(" ")).includes(m.word);
}

// Analyst calls (stock targets, upgrades and the like): opinions about the stock, not the business.
const ANALYST = /\b(price\s+targets?|targets? to \$|upgrades?|downgrades?|ratin[g]s?|overweight|underweight|outperform|underperform)\b|\b(raises|cuts|lifts|hikes|lowers)\b[^.]{0,30}\btarget\b/i;

export function pickHeadlines(items, { dayKey, max = MAX_HEADLINES, mentions: m = null } = {}) {
  const relevant = (Array.isArray(items) ? items : [])
    .filter((n) => n && typeof n.headline === "string" && /^https?:\/\//.test(n.url || ""))
    .filter((n) => mentions(n.headline, m) && !ANALYST.test(n.headline))
    .filter((n) => TOPIC.test(n.headline) || FORWARD.test(n.headline) || /\b(earnings|results|quarter|profit|forecast)\b/i.test(n.headline))
    .sort((a, b) => (b.datetime || 0) - (a.datetime || 0));
  const seen = new Set();
  const out = [];
  for (const n of relevant) {
    const k = n.headline.toLowerCase().slice(0, 60);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      key: `news:${dayKey}:${out.length + 1}`, kind: "news", url: n.url,
      filed: n.datetime ? iso(new Date(n.datetime * 1000)) : null,
      title: `${n.source || "News"}, ${n.datetime ? iso(new Date(n.datetime * 1000)) : "recent"}`,
      passages: [n.headline.trim().slice(0, 240)],
    });
    if (out.length >= max) break;
  }
  return out;
}

// ── Prompt section and citations ────────────────────────────────

// The company's own SEC financial data, cited when a rate rests on history.
export function secHistorySource(c) {
  return {
    id: "H", kind: "sec", title: "Company financial data from SEC filings (10-K and 10-Q)",
    url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${Number(c.cik)}&type=10-&dateb=&owner=include&count=40`,
  };
}
export const PEER_SOURCE = { id: "P", kind: "peers", title: "Peer group statistics from SEC filings", url: null };

// Numbers each excerpt source S1, S2, … and builds the text Claude sees.
export function buildEvidence(c, sources = []) {
  const list = sources.map((s, i) => ({ ...s, id: `S${i + 1}` }));
  const byId = Object.fromEntries([secHistorySource(c), PEER_SOURCE, ...list].map((s) => [s.id, s]));
  if (!list.length) return { text: "", byId, sources: list };
  const text = [
    "Company guidance and news (context for the rates only; never take any financial figure from here):",
    ...list.map((s) => `[${s.id}] ${s.title}\n${s.passages.map((p) => `- ${p}`).join("\n")}`),
  ].join("\n\n");
  return { text, byId, sources: list };
}

export const GROUNDING_RULES = `
Sources:
- Besides the SEC figures, you may receive excerpts labeled [S1], [S2]… from the latest earnings release, the latest 10-K or 10-Q management discussion, and recent news headlines.
- Use excerpts only to inform the rates. Never take any financial figure (revenue, profit, cash, debt, share count, price) from them.
- For each rate, name the source it rests on most in "sources": "H" for the company's SEC history, "P" for peer data, or an excerpt id such as "S2".
- When an excerpt states management guidance relevant to a rate, copy the exact words of that guidance (at most 200 characters, verbatim) into "guidance", and say so in the reason, for example: "Management guided to 11 to 13% revenue growth in its Q3 earnings release."
- Add to the JSON: "sources":{"<rate>":"H"|"P"|"S1"...},"guidance":{"<rate>":"exact words"} (guidance only where it exists).`;

const norm = (s) => String(s || "").toLowerCase().replace(/[“”"]/g, '"').replace(/[‘’']/g, "'").replace(/\s+/g, " ").trim();

// Citations for accepted rates: { key: { id, title, url, guidance?, guidanceSource? } }.
// A guidance quote is kept only if it appears word for word in the cited
// excerpt, so nothing Claude writes is shown as the company's words.
export function citationsFor(raw, keys, evidence, fallbackId = "H") {
  const out = {};
  for (const key of keys) {
    const id = typeof raw?.sources?.[key] === "string" ? raw.sources[key].trim().toUpperCase() : null;
    const src = (id && evidence.byId[id]) || evidence.byId[fallbackId];
    const cite = { id: src.id, title: src.title, url: src.url };
    const quote = typeof raw?.guidance?.[key] === "string" ? raw.guidance[key].trim().replace(/^["“]|["”]$/g, "") : "";
    if (quote && quote.length <= 240 && src.passages) {
      const hay = norm(src.passages.join(" "));
      if (norm(quote).length >= 12 && hay.includes(norm(quote))) cite.guidance = quote;
    }
    out[key] = cite;
  }
  return out;
}

export function historyCitations(c, keys) {
  const h = secHistorySource(c);
  return Object.fromEntries(keys.map((k) => [k, { id: h.id, title: h.title, url: h.url }]));
}
