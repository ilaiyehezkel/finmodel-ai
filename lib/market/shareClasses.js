// Share counts for market cap, from a filing's cover page.
//
// The SEC's companyfacts API drops facts broken down by share class, so for
// companies with several classes (Alphabet, Meta, Berkshire, Visa,
// Mastercard...) it has no current share count at all. The filing's own XBRL
// instance has every class: dei:EntityCommonStockSharesOutstanding per
// class, and dei:TradingSymbol / dei:Security12bTitle for each listed one.
//
// Market cap = Σ over classes of shares × price, where
//   • a listed class uses its own price (GOOG and GOOGL, BRK-A and BRK-B);
//   • an unlisted class (Alphabet B, Meta B, Visa B and C, Mastercard B) is
//     valued at the primary listed class's price × its conversion ratio
//     (1:1 unless pipeline/share-adjustments.json says otherwise);
//   • when the listed security is an ADS ("each representing 13 ordinary
//     shares"), ordinary shares are divided by that ratio.

// The extracted XBRL instance EDGAR publishes next to an inline XBRL filing.
export function instanceUrl(cik, accession, primaryDocument) {
  const file = String(primaryDocument).replace(/\.html?$/i, "_htm.xml");
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/${file}`;
}

// The latest 10-K or 10-Q in submissions (newest first).
export function latestPeriodicFiling(sub) {
  const r = sub?.filings?.recent || {};
  const i = (r.form || []).findIndex((f) => /^10-[KQ](\/A)?$/.test(f) || f === "10-KT" || f === "10-QT");
  if (i < 0 || !r.primaryDocument?.[i]) return null;
  return { accession: r.accessionNumber[i], form: r.form[i], filed: r.filingDate[i], primaryDocument: r.primaryDocument[i] };
}

const WORD_NUMBERS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

const decode = (s) => String(s)
  .replace(/&#160;|&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;/g, "'")
  .replace(/\s+/g, " ").trim();

// "American Depositary Shares, each representing 13 Ordinary Shares" → 13.
// A fraction ("1/20th interest in a share") is a depositary share for a
// preferred stock, not an ADS of ordinary shares, and returns null.
export function adsRatioFromTitle(title) {
  const t = decode(title);
  if (!/American Depositary Shares?/i.test(t)) return null;
  const m = t.match(/each\s+(?:of\s+which\s+)?represent(?:s|ing)\s+([\d,]+|[a-z]+(?:[- ][a-z]+)?)\s*(?:\(\s*([\d,]+)\s*\)\s*)?(?:ordinary|common|class [a-z] ordinary)/i);
  if (!m) return null;
  const digits = (m[2] || m[1]).replace(/,/g, "");
  if (/^\d+$/.test(digits)) return Number(digits);
  const words = m[1].toLowerCase().split(/[- ]/);
  const n = words.reduce((t, w) => (w === "hundred" ? (t || 1) * 100 : t + (WORD_NUMBERS[w] ?? NaN)), 0);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const NOT_A_SHARE_CLASS = /FullyDiluted|Exchangeable|Units?Member$|Preferred|Warrant|Total|AllClasses/i;

// The same class reported twice (e.g. Paramount) counts once.
function dedupeByMember(list) {
  const seen = new Set();
  return list.filter((f) => {
    const key = f.ctx.member ?? "";
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Parses the cover page of an XBRL instance:
// { asOf, classes: [{ member, shares, symbol, title }], adsRatio }
export function parseCoverPage(xml) {
  const contexts = new Map();
  for (const m of String(xml).matchAll(/<(?:xbrli:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g)) {
    const member = m[2].match(/<xbrldi:explicitMember[^>]*dimension="us-gaap:StatementClassOfStockAxis"[^>]*>\s*([^<\s]+)\s*</);
    const otherDims = (m[2].match(/<xbrldi:explicitMember/g) || []).length - (member ? 1 : 0);
    const instant = m[2].match(/<(?:xbrli:)?instant>\s*([\d-]+)\s*</);
    contexts.set(m[1], { member: member ? member[1] : null, otherDims, instant: instant ? instant[1] : null });
  }
  const facts = (name) => [...String(xml).matchAll(new RegExp(`<dei:${name}\\b[^>]*contextRef="([^"]+)"[^>]*>([^<]*)<`, "g"))]
    .map((m) => ({ ctx: contexts.get(m[1]) || { member: null, otherDims: 0 }, value: decode(m[2]) }))
    .filter((f) => f.ctx.otherDims === 0);

  const symbols = new Map(facts("TradingSymbol").map((f) => [f.ctx.member, f.value.toUpperCase()]));
  const titles = new Map(facts("Security12bTitle").map((f) => [f.ctx.member, f.value]));
  const shareFacts = facts("EntityCommonStockSharesOutstanding");
  // Some cover pages add totals or non-class figures to the same axis
  // (BlackRock: "fully diluted shares", "exchangeable units"); counting them
  // would double-count. Preferred stock and warrants aren't common equity.
  const byClass = shareFacts.filter((f) => f.ctx.member && !NOT_A_SHARE_CLASS.test(f.ctx.member));
  const used = dedupeByMember(byClass.length ? byClass : shareFacts.filter((f) => !f.ctx.member));

  const classes = used.map((f) => ({
    member: f.ctx.member,
    shares: Number(f.value.replace(/,/g, "")),
    symbol: symbols.get(f.ctx.member) ?? (f.ctx.member ? null : symbols.get(null) ?? null),
    title: titles.get(f.ctx.member) ?? null,
  })).filter((c) => Number.isFinite(c.shares) && c.shares > 0);

  let adsRatio = null;
  for (const t of titles.values()) adsRatio ??= adsRatioFromTitle(t);
  const asOf = used.map((f) => f.ctx.instant).filter(Boolean).sort().pop() ?? null;
  return { asOf, classes, adsRatio };
}

// SEC tickers use "-" for classes (BRK-B); cover pages often use "." (BRK.B).
export const normalizeSymbol = (s) => String(s || "").toUpperCase().replace(/[.\/]/g, "-");

// Symbols to try for a share class, in order. Some cover pages write class
// tickers without a separator ("BFA" for Brown-Forman Class A, listed as
// BF.A); if the symbol as written isn't recognized, the separated form is
// tried next.
export function symbolCandidates(symbol) {
  const s = normalizeSymbol(symbol);
  const out = [s];
  if (/^[A-Z]{3,6}$/.test(s)) out.push(`${s.slice(0, -1)}-${s.slice(-1)}`);
  return out;
}

// classes: [{ member, shares, symbol }], quotes: Map(normalized symbol → price)
// → { marketCap, detail: [{ member, symbol, shares, price, priced: "own" | "primary" }] }
export function marketCapFromClasses({ classes, primaryTicker, quotes, conversions = {}, adsRatio = null }) {
  const primary = quotes.get(normalizeSymbol(primaryTicker));
  if (!(primary > 0) || !classes?.length) return { marketCap: null, detail: [] };
  const detail = classes.map((c) => {
    const own = c.symbol ? quotes.get(normalizeSymbol(c.symbol)) : undefined;
    const ratio = conversions[c.member] ?? 1;
    const shares = adsRatio ? c.shares / adsRatio : c.shares;
    return own > 0
      ? { member: c.member, symbol: normalizeSymbol(c.symbol), shares, price: own, priced: "own" }
      : { member: c.member, symbol: null, shares, price: primary * ratio, priced: ratio === 1 ? "primary" : `primary × ${ratio}` };
  });
  return { marketCap: detail.reduce((t, d) => t + d.shares * d.price, 0), detail };
}

// The computed market cap is far above the company's own public float (the
// value of shares held by non-affiliates, from its 10-K cover). Possible
// causes: ADSs whose ratio wasn't found, a reverse split after the latest
// filing — but also a float measured a year ago before the stock rose, a
// company mostly owned by insiders, or a misreported float. So this only
// triggers a cover-page check for an ADS ratio and a stored warning; it never
// blanks the market cap.
export const MAX_MARKET_CAP_TO_FLOAT = 20;

// EDGAR state-of-incorporation codes for places outside the US contain a
// digit ("E9" Cayman Islands, "L2" Ireland, "D0" Bermuda). These companies
// may list ADSs, so their cover page is always read.
export function incorporatedOutsideUS(stateOfIncorporation) {
  return /\d/.test(String(stateOfIncorporation || ""));
}

export function shareCountMismatch(marketCap, publicFloat) {
  return marketCap > 0 && publicFloat > 0 && marketCap > MAX_MARKET_CAP_TO_FLOAT * publicFloat;
}

// pipeline/share-adjustments.json → Map(cik → { adsRatio, conversions })
export function loadShareAdjustments(json) {
  const map = new Map();
  for (const a of json?.adjustments || []) {
    map.set(Number(a.cik), { adsRatio: a.ads_ratio ?? null, conversions: a.conversions || {}, ticker: a.ticker });
  }
  return map;
}
