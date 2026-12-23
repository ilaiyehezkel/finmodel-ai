// Stock splits and reverse splits that took effect after a company's latest
// 10-Q or 10-K. That filing's share count and per-share figures are from
// before the split while the closing price is from after it (Sandisk's
// 8-for-1 split of November 2026).
//
// Source: the company's own 8-K (and its press release or charter
// amendment), found with EDGAR full-text search and read here. The ratio and
// the date must both be stated. Nothing is taken from the price. When an 8-K
// says a split has taken effect but the ratio or date can't be read, or two
// filings disagree, results per share are hidden (checks.js).

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, "one hundred": 100, hundred: 100 };
const W = "(?:one hundred|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[- ](?:one|two|three|four|five|six|seven|eight|nine)|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|\\d+(?:\\.\\d+)?)";
const RATIO = new RegExp(`\\b(${W})(?: ?\\(\\d+(?:\\.\\d+)?\\))?\\s?(?:-|\\s)\\s?(?:new\\s)?for\\s?(?:-|\\s)\\s?(?:every\\s|each\\s)?(${W})\\b`, "gi");
const COLON = /\b(\d+)\s?:\s?(\d+)\b(?=[^.]{0,40}split)|(?<=split[^.]{0,60})\b(\d+)\s?:\s?(\d+)\b(?!\s?[ap]\.?m)/gi;
const MONTH = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const DATE = new RegExp(`${MONTH} \\d{1,2}, ?20\\d\\d`, "g");

export function wordNumber(s) {
  const x = String(s).toLowerCase().trim();
  if (/^\d/.test(x)) return Number(x);
  if (NUM[x]) return NUM[x];
  const [a, b] = x.split(/[- ]/);
  return NUM[a] && NUM[b] ? NUM[a] + NUM[b] : null;
}
const iso = (s) => { const d = new Date(`${s.replace(/,(\d)/, ", $1")} UTC`); return Number.isNaN(+d) ? null : d.toISOString().slice(0, 10); };

export function plainText(html) {
  return String(html || "").replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<ix:header[\s\S]*?<\/ix:header>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ").replace(/&#820[89];|&#821[01];|&#x201[0-4];|&[nm]dash;|[‐-—]/gi, "-").replace(/&amp;/g, "&").replace(/&#\d+;|&#x[\da-f]+;|&\w+;|\u00b6/gi, " ").replace(/\s+/g, " ").replace(/(\d) -for-/g, "$1-for-");
}

// The text around a position, cut at the sentence it sits in.
function sentenceAround(s, i, before, after) {
  const a = s.slice(Math.max(0, i - before), i), b = s.slice(i, i + after);
  const cut = Math.max(a.lastIndexOf(". "), a.lastIndexOf("; "));
  return a.slice(cut + 1) + b.split(/\. (?=[A-Z])/)[0];
}

// The splits one document states: [{ ratio, effective, quote }]. ratio: new
// shares for each old share (8 for an 8-for-1 split, 0.1 for 1-for-10).
// Ranges ("between 1-for-5 and 1-for-50") are proposals and don't count.
export function splitsInText(text) {
  const out = [];
  const s = plainText(text);
  const ratios = [];
  for (const m of s.matchAll(RATIO)) ratios.push({ i: m.index, a: wordNumber(m[1]), b: wordNumber(m[2]) });
  for (const m of s.matchAll(COLON)) ratios.push({ i: m.index, a: Number(m[1] ?? m[3]), b: Number(m[2] ?? m[4]) });
  for (const r of ratios) {
    if (!(r.a > 0) || !(r.b > 0) || r.a === r.b || Math.max(r.a, r.b) > 1000) continue;
    // "One-for-Six and One-Half (1-for-6.5)": the figure in brackets counts.
    if (/^\S+ and (one|a|three)[- ](half|quarter|third)/i.test(s.slice(r.i).replace(/^\S*for[- ]/i, ""))) continue;
    const around = s.slice(Math.max(0, r.i - 260), r.i + 320);
    if (!/split|consolidation/i.test(around)) continue;
    if (/\b(range|between|not less than|no less than|up to|at least|ratio to be|to be determined|in (?:the|its) discretion)\b/i.test(sentenceAround(s, r.i, 170, 120))) continue;
    const reverse = /reverse (stock |share )?split|share consolidation|reverse-split/i.test(around);
    let ratio = r.a / r.b;
    if (reverse && ratio > 1) ratio = 1 / ratio;
    if (!reverse && ratio < 1) { if (/forward/i.test(around)) ratio = 1 / ratio; else continue; }
    out.push({ ratio, i: r.i, reverse });
  }
  // The day it took effect, or the first day of split-adjusted trading.
  const dates = [];
  for (const m of s.matchAll(DATE)) {
    const before = s.slice(Math.max(0, m.index - 230), m.index);
    const sentence = before.slice(Math.max(before.lastIndexOf(". ") + 1, 0));
    const after = s.slice(m.index, m.index + 200).split(/\. (?=[A-Z])/)[0];
    const near = sentence + after;
    const day = iso(m[0]);
    if (!day || !/split|consolidation/i.test(near)) continue;
    if (/record date|holders? of record|at the close of business on(?! .*effective)|annual meeting|special meeting|approved/i.test(sentence.slice(-90)) && !/effective|adjusted/i.test(sentence.slice(-60))) continue;
    const trading = /split-?\s?adjusted|adjusted basis|(begin|commence|began|start|open)\w* (trading|for trading)|market open/i.test(near);
    const effective = /effective|effect|effectuat|effected|became/i.test(near);
    if (trading || effective) dates.push({ day, trading, i: m.index });
  }
  return { ratios: out, dates };
}

// Shares outstanding before the split, where a notice gives both counts
// ("from approximately 76.4 million to approximately 2.5 million") and they
// are the ratio apart. Used to check the count the split is applied to.
export function countsBefore(text, ratio) {
  const s = plainText(text), out = [];
  const n = (v, unit) => parseFloat(v.replace(/,/g, "")) * (/million/i.test(unit || "") ? 1e6 : /billion/i.test(unit || "") ? 1e9 : 1);
  for (const m of s.matchAll(/from (?:approximately |about )?([\d,.]*\d)( million| billion)?[^.]{0,140}? to (?:approximately |about )?([\d,.]*\d)( million| billion)?/gi)) {
    const a = n(m[1], m[2] ?? m[4]), b = n(m[3], m[4]);
    const near = s.slice(Math.max(0, m.index - 160), m.index + m[0].length + 60);
    if (a > 1e5 && b > 1e4 && Math.abs(b / a / ratio - 1) < 0.06 && /outstanding/i.test(near) && !/authorized/i.test(near)) out.push(Math.round(a));
  }
  return out;
}

// One split from the documents of one or more filings. docs: [{ filed, url,
// text }], newest first. Returns { ratio, effective, filed, url, confirmed }
// or null when nothing says a split took place after `after`.
export function readSplit(docs, { after, today }) {
  const found = [];
  let suspect = null;
  for (const d of docs) {
    const x = splitsInText(d.text);
    const s = plainText(d.text);
    const days = x.dates.filter((k) => k.day > after && Date.parse(k.day) - Date.parse(d.filed) < 60 * 86400000 && Date.parse(d.filed) - Date.parse(k.day) < 20 * 86400000);
    const ratios = [...new Map(x.ratios.map((r) => [r.ratio.toFixed(6), r.ratio])).values()];
    const trade = days.filter((k) => k.trading).map((k) => k.day).sort();
    const any = days.map((k) => k.day).sort();
    const effective = trade[0] ?? any.at(-1) ?? null;
    if (ratios.length === 1 && effective) found.push({ ratio: ratios[0], effective, filed: d.filed, url: d.url });
    else if (d.items?.some((i) => i === "5.03" || i === "3.03") && /(certificate|articles) of (amendment|change)/i.test(s) && /(effect|effected|implement|became effective)[^.]{0,120}(split|consolidation)|(split|consolidation)[^.]{0,120}(effective|effected)/i.test(s) && d.filed > after && any.length) suspect ??= { ratio: null, effective: any.at(-1), filed: d.filed, url: d.url, confirmed: false };
  }
  const past = found.filter((f) => f.effective <= today);
  if (past.length) {
    const ratio = new Set(past.map((f) => f.ratio));
    const x = past.sort((a, b) => (a.filed < b.filed ? 1 : -1))[0];
    // Two filings with different ratios may be two splits: not a guess.
    const before = ratio.size === 1 ? [...new Set(docs.flatMap((d) => countsBefore(d.text, x.ratio)))] : [];
    return ratio.size === 1 ? { ...x, confirmed: true, ...(before.length ? { before } : {}) } : { ...x, ratio: null, confirmed: false };
  }
  if (found.length) return null; // announced, not in effect yet
  return suspect && suspect.effective <= today ? suspect : null;
}

// ── Putting a split into the figures ─────────────────────────────

const later = (a, b) => (a && b ? (a > b ? a : b) : a || b || null);
export const lastFiled = (co) => later(co?.last_10k_filed, co?.last_10q_filed);

// The split that a company's stored figures don't include yet: in effect on
// or before `asOf` (the price date), after its latest 10-K or 10-Q and after
// the date of its share count. Once a filing from after the split arrives,
// its figures are already on the new basis and nothing is adjusted.
export function pendingSplit(co, list, { asOf }) {
  const x = (list || []).find((s) => Number(s.cik) === Number(co?.cik));
  if (!x || !(x.effective <= asOf)) return null;
  const filed = lastFiled(co);
  if (filed && filed >= x.effective) return null;
  if (co.shares_as_of && co.shares_as_of >= x.effective) return null;
  // The notice's own count before the split must be the one stored.
  const n = co.shares_outstanding;
  if (x.confirmed && x.before?.length && n > 0 && !x.before.some((b) => n / b > 0.6 && n / b < 1.67)) return { ...x, ratio: null, confirmed: false, why: "count" };
  return x;
}

const times = (o, keys, k) => {
  const out = { ...o };
  for (const key of keys) if (typeof out[key] === "number") out[key] *= k;
  return out;
};
export const splitCompany = (co, k) => ({
  ...times(co, ["shares_outstanding", "shares_10k"], k),
  share_classes: Array.isArray(co.share_classes) ? co.share_classes.map((c) => times(c, ["shares"], k)) : co.share_classes,
});
export const splitMetrics = (m, k) => {
  const out = times(times(m, ["shares_outstanding"], k), ["eps_ttm", "dividends_per_share_ttm"], 1 / k);
  if (Array.isArray(m.market_cap_detail)) out.market_cap_detail = m.market_cap_detail.map((d) => times(d, ["shares"], k));
  if (Array.isArray(m.dividend_history?.annual)) out.dividend_history = { ...m.dividend_history, annual: m.dividend_history.annual.map((d) => times(d, ["value"], 1 / k)) };
  return out;
};
export const splitPeriod = (r, k) => times(times(r, ["shares_diluted", "shares_basic", "shares_outstanding"], k), ["eps_diluted", "dividends_per_share"], 1 / k);

// SEC company facts with every figure filed before the split on the new
// basis (the pipeline, before anything is read from them). Figures of a
// predecessor (own cik) are left alone, as in splits.js.
export function factsAfterSplit(cf, { ratio, effective }) {
  const facts = {};
  for (const [ns, tags] of Object.entries(cf?.facts || {})) {
    facts[ns] = {};
    for (const [name, entry] of Object.entries(tags)) {
      const units = {};
      for (const [unit, list] of Object.entries(entry.units || {})) {
        const kind = unit === "shares" ? "count" : /^[A-Z]{3}\/shares$/.test(unit) ? "perShare" : null;
        units[unit] = !kind ? list : list.map((f) => (f.cik != null || f.filed >= effective || typeof f.val !== "number" ? f : { ...f, val: kind === "count" ? f.val * ratio : f.val / ratio }));
      }
      facts[ns][name] = { ...entry, units };
    }
  }
  return { ...cf, facts };
}

export function splitText(ratio) {
  const n = (v) => String(+v.toFixed(3));
  return ratio >= 1 ? `${n(ratio)}-for-1 split` : `1-for-${n(1 / ratio)} reverse split`;
}

// ── Finding them (pipeline) ──────────────────────────────────────

const QUERIES = ['"stock split"', '"reverse split"', '"forward split"', '"share consolidation"', '"split-adjusted"'];
export const SEARCH_DAYS = 200;

// EDGAR full-text search for 8-K documents that mention a split. fetchJson
// (url) → the search result. Returns Map cik → [{ id, filed, items }].
export async function splitDocuments(fetchJson, { today, days = SEARCH_DAYS }) {
  const out = new Map(), seen = new Set();
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const end = Date.parse(today);
  for (let to = end; to > end - days * 86400000; to -= 41 * 86400000) {
    const from = Math.max(to - 40 * 86400000, end - days * 86400000);
    for (const q of QUERIES) {
      for (let n = 0; n < 3000; n += 100) {
        const j = await fetchJson(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(q)}&forms=8-K&dateRange=custom&startdt=${day(from)}&enddt=${day(to)}&from=${n}`);
        const hits = j?.hits?.hits || [];
        for (const h of hits) {
          if (seen.has(h._id)) continue;
          seen.add(h._id);
          for (const k of (h._source.ciks || []).map(Number)) {
            if (!out.has(k)) out.set(k, []);
            out.get(k).push({ id: h._id, filed: h._source.file_date, items: h._source.items || [] });
          }
        }
        if (hits.length < 100) break;
      }
    }
  }
  return out;
}

export const documentUrl = (cik, id) => { const [accn, file] = String(id).split(":"); return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accn.replace(/-/g, "")}/${file}`; };

// The split since a company's latest filing, from its own documents, or null.
// readText(url) → the document. At most 12 documents, newest first.
export async function findSplit(readText, cik, docs, { after, today }) {
  const list = (docs || []).filter((d) => !after || d.filed >= new Date(Date.parse(after) - 60 * 86400000).toISOString().slice(0, 10)).sort((a, b) => (a.filed < b.filed ? 1 : -1)).slice(0, 12);
  if (!list.length || !after) return null;
  const read = [];
  for (const d of list) {
    const url = documentUrl(cik, d.id);
    const text = await readText(url);
    if (text) read.push({ filed: d.filed, items: d.items, url, text });
  }
  const s = readSplit(read, { after, today });
  return s ? { cik: Number(cik), ...s } : null;
}
