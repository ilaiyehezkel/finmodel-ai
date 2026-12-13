// Capital allocation and insider trades, from SEC data only (pure functions;
// fetching and caching live in ./capitalStore.js).
//
//   Share count  diluted shares over five fiscal years, buybacks (dollars
//                and shares) and stock-based compensation, from the XBRL
//                company facts in each 10-K. Share counts are put on today's
//                basis when a stock split happened in between.
//   Buyback prices  dollars spent ÷ shares repurchased, per fiscal year, next
//                to a FinModel estimate saved during that year, when there is one.
//   Insiders     Form 4 filings from the last 12 months: open-market purchases
//                (code P), sales (S) and shares withheld for taxes (F) by
//                officers and directors, marked when made under a pre-planned
//                Rule 10b5-1 trading plan or to cover taxes.
//
// Text here states facts and why they matter; it never labels them good or bad.

const ok = (v) => typeof v === "number" && Number.isFinite(v);
const DAY = 86400000;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

// ── XBRL company facts ──────────────────────────────────────────

export const CAPITAL_TAGS = {
  dilutedShares: { unit: "shares", tags: ["WeightedAverageNumberOfDilutedSharesOutstanding"] },
  buybackUsd: { unit: "USD", tags: ["PaymentsForRepurchaseOfCommonStock", "PaymentsForRepurchaseOfEquity"] },
  buybackShares: { unit: "shares", tags: ["StockRepurchasedAndRetiredDuringPeriodShares", "StockRepurchasedDuringPeriodShares", "TreasuryStockSharesAcquired", "StockRepurchaseProgramNumberOfSharesRepurchased"] },
  sbcUsd: { unit: "USD", tags: ["ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"] },
};
// The dollar amount reported next to each share count (same note, same
// basis), used for the average price: cash-flow payments can include taxes
// paid on employees' vested shares.
export const VALUE_TAG = {
  StockRepurchasedAndRetiredDuringPeriodShares: "StockRepurchasedAndRetiredDuringPeriodValue",
  StockRepurchasedDuringPeriodShares: "StockRepurchasedDuringPeriodValue",
  TreasuryStockSharesAcquired: "TreasuryStockValueAcquiredCostMethod",
  StockRepurchaseProgramNumberOfSharesRepurchased: null,
};

// Full-year values from 10-K filings, by period end: every filing that
// reported the year, newest first.
export function annualFacts(companyFacts, { unit, tags }) {
  const byEnd = new Map();
  for (const tag of tags) {
    const rows = companyFacts?.facts?.["us-gaap"]?.[tag]?.units?.[unit] || [];
    const seen = new Map();
    for (const r of rows) {
      if (!/^10-K/.test(r.form || "") || !r.start || !r.end || !ok(r.val)) continue;
      const d = days(r.start, r.end);
      if (d < 340 || d > 390) continue;
      const list = seen.get(r.end) || [];
      if (!list.some((x) => x.accn === r.accn)) list.push({ val: r.val, accn: r.accn, filed: r.filed, tag });
      seen.set(r.end, list);
    }
    // The first tag with a value for a year wins (tags are in priority order).
    for (const [end, list] of seen) if (!byEnd.has(end)) byEnd.set(end, list.sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0)));
  }
  return byEnd;
}

// Stock splits: a year's share count restated in a later filing by a whole
// ratio (4-for-1: ×4; a 1-for-10 reverse split: ×0.1). Returns, for each
// filing, the factor that puts its share counts on the newest filing's basis.
export function splitFactors(sharesByEnd) {
  const filings = new Map();
  for (const list of sharesByEnd.values()) for (const x of list) if (!filings.has(x.accn) || filings.get(x.accn) < x.filed) filings.set(x.accn, x.filed);
  const order = [...filings.entries()].sort((a, b) => (a[1] < b[1] ? 1 : -1)).map(([accn]) => accn);
  const factor = new Map(order.length ? [[order[0], 1]] : []);
  const splits = [];
  const asRatio = (r) => {
    for (const k of [2, 3, 4, 5, 7, 8, 10, 15, 20, 25, 30, 40, 50]) {
      if (Math.abs(r - k) / k < 0.03) return k;
      if (Math.abs(r - 1 / k) * k < 0.03) return 1 / k;
    }
    return 1;
  };
  // Each older filing: the ratio to the nearest newer filing that reported
  // one of the same years.
  for (let i = 1; i < order.length; i++) {
    let f = null;
    for (let j = i - 1; j >= 0 && f === null; j--) {
      for (const list of sharesByEnd.values()) {
        const a = list.find((x) => x.accn === order[j]);
        const b = list.find((x) => x.accn === order[i]);
        if (a && b && b.val > 0) { f = asRatio(a.val / b.val) * factor.get(order[j]); break; }
      }
    }
    factor.set(order[i], f ?? factor.get(order[i - 1]));
  }
  for (let i = order.length - 1; i > 0; i--) {
    const a = factor.get(order[i]);
    const b = factor.get(order[i - 1]);
    if (a && b && Math.abs(a / b - 1) > 0.01) splits.push({ before: order[i], after: order[i - 1], ratio: a / b, reportedIn: filings.get(order[i - 1]) });
  }
  return { factor, splits };
}

const fyLabel = (end) => {
  const d = new Date(`${end}T00:00:00Z`);
  return `fiscal year ended ${d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}`;
};

// One row per fiscal year (newest first, up to six, so five years of
// change): diluted shares and buyback shares on today's basis, buyback
// dollars, stock-based compensation, average buyback price.
export function capitalYears(companyFacts, { years = 6 } = {}) {
  const shares = annualFacts(companyFacts, CAPITAL_TAGS.dilutedShares);
  const { factor, splits } = splitFactors(shares);
  const usd = annualFacts(companyFacts, CAPITAL_TAGS.buybackUsd);
  const bought = annualFacts(companyFacts, CAPITAL_TAGS.buybackShares);
  const sbc = annualFacts(companyFacts, CAPITAL_TAGS.sbcUsd);
  const ends = [...shares.keys()].sort().reverse().slice(0, years);
  const pick = (map, end) => map.get(end)?.[0] || null;
  // A filing not in the share-count list: use the factor of the nearest
  // share-count filing made at or after it.
  const factorOf = (x) => {
    if (!x) return 1;
    if (factor.has(x.accn)) return factor.get(x.accn);
    let best = null;
    for (const list of shares.values()) for (const s of list) if (s.filed >= x.filed && (!best || s.filed < best.filed)) best = s;
    return best ? factor.get(best.accn) ?? 1 : 1;
  };
  return {
    rows: ends.map((end) => {
      const s = pick(shares, end);
      const u = pick(usd, end);
      const b = pick(bought, end);
      const c = pick(sbc, end);
      const sharesNow = s ? s.val * factorOf(s) : null;
      const boughtNow = b ? b.val * factorOf(b) : null;
      const spent = u ? u.val : null;
      // The amount from the same note as the share count. Cash paid for
      // buybacks can include other items (taxes paid on employees' vested
      // shares, timing), so it isn't used for the average price.
      const vt = b ? VALUE_TAG[b.tag] : null;
      const paired = vt ? (annualFacts(companyFacts, { unit: "USD", tags: [vt] }).get(end) || []).find((x) => x.accn === b.accn) || null : null;
      const forPrice = paired ? paired.val : null;
      return {
        end, label: fyLabel(end),
        dilutedShares: sharesNow,
        buybackUsd: spent,
        buybackShares: boughtNow,
        sbcUsd: c ? c.val : null,
        avgPrice: ok(forPrice) && forPrice > 0 && boughtNow > 0 ? forPrice / boughtNow : null,
        repurchasedUsd: forPrice,
        splitAdjusted: (s && factorOf(s) !== 1) || (b && factorOf(b) !== 1),
        sources: { shares: s?.accn || null, buybacks: u?.accn || null, bought: b?.accn || null, sbc: c?.accn || null },
      };
    }),
    // Only splits that changed the years shown.
    splits: splits.filter((x) => ends.length && x.reportedIn > ends[ends.length - 1]),
  };
}

// ── Share count summary ─────────────────────────────────────────

const money = (v) => {
  if (!ok(v)) return "—";
  const a = Math.abs(v);
  const s = a >= 1e12 ? `${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(0)}M` : a.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return `${v < 0 ? "−" : ""}$${s}`;
};
const count = (v) => (!ok(v) ? "—" : v >= 1e9 ? `${(v / 1e9).toFixed(2)} billion` : v >= 1e6 ? `${(v / 1e6).toFixed(0)} million` : Math.round(v).toLocaleString("en-US"));
const pctText = (v) => `${Math.abs(v * 100).toFixed(1)}%`;
export const SHARE_FLAT = 0.02; // within ±2% over five years: about the same

export const WHY = {
  shares: "Each share's slice of the company's profit depends on how many shares there are. Buybacks reduce the count; shares given to employees as pay add to it. Comparing the two shows how much of the money spent on buybacks went to shrinking the count.",
  prices: "The price paid decides how many shares each dollar retires. Comparing it with an estimate made at the time shows whether the company paid more or less than that estimate, which can itself be wrong.",
  insiders: "Officers and directors know the company well, so their own trades are followed closely. Many sales are planned or routine: pre-planned 10b5-1 trading plans are set up months in advance, and many sales or withheld shares cover taxes on stock that vested. Purchases with their own money are less common.",
};

export function shareSummary({ rows }) {
  const used = rows.filter((r) => ok(r.dilutedShares));
  if (used.length < 2) return null;
  const last = used[0];
  const first = used[Math.min(5, used.length - 1)];
  const span = used.indexOf(first);
  const change = last.dilutedShares / first.dilutedShares - 1;
  const window = rows.slice(0, span);
  const sum = (k) => window.reduce((a, r) => a + (ok(r[k]) ? r[k] : 0), 0);
  const spent = sum("buybackUsd");
  const sbc = sum("sbcUsd");
  // The number of shares only when every year with buybacks reports it.
  const retired = window.every((r) => !(r.buybackUsd > 0) || ok(r.buybackShares)) ? sum("buybackShares") : 0;
  const yearsText = `${span} fiscal year${span === 1 ? "" : "s"}`;
  const move = Math.abs(change) < SHARE_FLAT ? `stayed about the same (${change >= 0 ? "+" : "−"}${pctText(change)})` : `${change < 0 ? "fell" : "rose"} ${pctText(change)}`;
  let effect;
  if (!(spent > 0)) effect = null;
  else if (change <= -SHARE_FLAT) effect = "The buybacks more than offset the shares issued, so the count shrank.";
  else if (change < SHARE_FLAT) effect = "The buybacks mostly offset the shares issued to employees and others, so the count changed little.";
  else effect = "The buybacks did not offset the shares issued (to employees, for acquisitions or in offerings), so the count grew.";
  return {
    change, from: first.dilutedShares, to: last.dilutedShares, fromLabel: first.label, toLabel: last.label, years: span,
    buybackUsd: spent, sbcUsd: sbc, buybackShares: retired || null,
    shrank: change <= -SHARE_FLAT, offset: Math.abs(change) < SHARE_FLAT,
    text: `Over the last ${yearsText}, the diluted share count ${move}, from ${count(first.dilutedShares)} to ${count(last.dilutedShares)}. `
      + (spent > 0
        ? `The company spent ${money(spent)} on buybacks${retired ? ` (${count(retired)} shares)` : ""} and recorded ${money(sbc)} of stock-based compensation. ${effect}`
        : `The company reported no share buybacks over this period and recorded ${money(sbc)} of stock-based compensation.`),
  };
}

// ── Buyback prices against estimates made at the time ───────────

// FinModel estimates the user saved during each fiscal year (method results
// with a low and high). The most recent one in the year is used.
export function savedRangeFor(row, saved) {
  const start = new Date(Date.parse(`${row.end}T00:00:00Z`) - 365 * DAY).toISOString().slice(0, 10);
  const inYear = (saved || [])
    .filter((s) => ok(s.low) && ok(s.high) && s.date > start && s.date <= row.end)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return inYear[0] || null;
}

const usd2 = (v) => (ok(v) ? `$${v.toFixed(2)}` : "—");
const shortDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function buybackPriceLine(row, range) {
  if (!ok(row.avgPrice)) {
    if (!(ok(row.buybackUsd) && row.buybackUsd > 0)) return null;
    return ok(row.buybackShares)
      ? "The company's SEC data for this year gives the number of shares repurchased but not the amount paid for those same shares (the cash paid for buybacks can include other items), so the average price can't be calculated."
      : "The company's SEC data for this year gives the amount spent on buybacks but not the number of shares in a standard form, so the average price can't be calculated.";
  }
  const base = `Bought back shares at an average of ${usd2(row.avgPrice)}${row.splitAdjusted ? " (adjusted for later stock splits)" : ""}`;
  if (!range) return `${base}. No FinModel estimate was saved during that year to compare with.`;
  const where = row.avgPrice < range.low ? "below" : row.avgPrice > range.high ? "above" : "within";
  return `${base}, ${where} the estimated range at the time (${range.methodName}, ${usd2(range.low)}–${usd2(range.high)}, saved ${shortDate(range.date)}).`;
}

// ── Form 4 insider trades ───────────────────────────────────────

const decode = (s) => String(s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/\s+/g, " ").trim();
const blocks = (xml, tag) => [...String(xml).matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const inner = (xml, tag) => blocks(xml, tag)[0] ?? null;
const valueOf = (xml, tag) => {
  const b = inner(xml, tag);
  if (b == null) return null;
  const v = inner(b, "value");
  return decode(v ?? b);
};
const flag = (v) => /^(1|true)$/i.test(String(v ?? "").trim());

export const CODES = { P: "purchase", S: "sale", F: "withheld" };
export const CODE_TEXT = { P: "Purchase on the market", S: "Sale", F: "Shares withheld for taxes or the exercise price" };
const TAX = /\b(tax(es)?\s+withholding|withholding\s+tax|to\s+(cover|satisfy|pay)\s+(the\s+)?(reporting person's\s+)?(income\s+)?tax|tax\s+(liabilit|obligation)\w*|withholding\s+obligations?)\b/i;
const PLAN = /10b5-?1/i;

// The raw XML path for a Form 4 (the submissions list points at the styled
// HTML version, "xslF345X05/form4.xml").
export const form4XmlName = (primaryDocument) => String(primaryDocument || "").replace(/^xsl[^/]+\//, "");

// Tidy "COOK TIMOTHY D" into "Cook Timothy D" (the SEC lists last name first).
const tidyName = (n) => decode(n).toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());

export function parseForm4(xml) {
  const owners = blocks(xml, "reportingOwner").map((o) => {
    const rel = inner(o, "reportingOwnerRelationship") || "";
    return {
      name: tidyName(inner(o, "rptOwnerName")),
      director: flag(inner(rel, "isDirector")),
      officer: flag(inner(rel, "isOfficer")),
      title: decode(inner(rel, "officerTitle") || ""),
    };
  });
  const insiders = owners.filter((o) => o.director || o.officer);
  const notes = new Map(blocks(xml, "footnotes").flatMap((f) => [...f.matchAll(/<footnote\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/footnote>/g)].map((m) => [m[1], decode(m[2])])));
  const planBox = flag(inner(xml, "aff10b5One"));
  const trades = [];
  for (const t of blocks(xml, "nonDerivativeTransaction")) {
    const code = decode(inner(inner(t, "transactionCoding") || "", "transactionCode"));
    if (!CODES[code]) continue;
    const shares = Number(valueOf(t, "transactionShares"));
    const price = Number(valueOf(t, "transactionPricePerShare"));
    const ids = [...t.matchAll(/footnoteId\s+id="([^"]+)"/g)].map((m) => m[1]);
    const text = ids.map((id) => notes.get(id) || "").join(" ");
    const all = [...notes.values()].join(" ");
    trades.push({
      date: valueOf(t, "transactionDate"),
      code, kind: CODES[code],
      shares: ok(shares) ? shares : null,
      price: ok(price) && price > 0 ? price : null,
      value: ok(shares) && ok(price) && price > 0 ? shares * price : null,
      // The checkbox, the sale's own footnote, or (when the sale has no
      // footnote) a plan footnote elsewhere in the filing.
      plan: code === "S" && (planBox || PLAN.test(text) || (!ids.length && PLAN.test(all))),
      tax: code === "F" || (code === "S" && TAX.test(text)),
      security: valueOf(t, "securityTitle"),
    });
  }
  return { owners, insiders, trades };
}

export function roleOf(owner) {
  const parts = [];
  if (owner.officer) parts.push(owner.title || "Officer");
  if (owner.director) parts.push("Director");
  return parts.join(", ");
}

// Last 12 months of trades by officers and directors, newest first, with
// totals. Net = purchases − sales (shares withheld for taxes are listed but
// are not sales on the market, so they are left out of the net).
export function insiderSummary(filings, { asOf }) {
  const since = new Date(Date.parse(`${asOf}T00:00:00Z`) - 365 * DAY).toISOString().slice(0, 10);
  const rows = [];
  for (const f of filings) {
    if (!f?.parsed?.insiders?.length) continue;
    const who = f.parsed.insiders;
    for (const t of f.parsed.trades) {
      if (!t.date || t.date <= since || t.date > asOf) continue;
      rows.push({
        ...t,
        name: who.map((o) => o.name).join(" and "),
        role: who.map(roleOf).filter(Boolean).join("; "),
        filed: f.filed, accession: f.accession, url: f.url,
      });
    }
  }
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.value || 0) - (a.value || 0)));
  const sum = (pred) => rows.filter(pred).reduce((a, r) => a + (r.value || 0), 0);
  const purchases = sum((r) => r.code === "P");
  const sales = sum((r) => r.code === "S");
  const planned = sum((r) => r.code === "S" && r.plan);
  const salesForTax = sum((r) => r.code === "S" && r.tax);
  const withheld = sum((r) => r.code === "F");
  const net = purchases - sales;
  const people = new Set(rows.filter((r) => r.code !== "F").map((r) => r.name)).size;
  let text;
  if (!rows.length) text = "No purchases, sales or shares withheld for taxes by officers or directors were reported on Form 4 in the last 12 months.";
  else {
    const head = purchases === 0 && sales === 0
      ? "Officers and directors reported no purchases or sales on the market in the last 12 months"
      : `Net insider ${net >= 0 ? "purchases" : "sales"} of ${money(Math.abs(net))} in the last 12 months (${money(purchases)} of purchases and ${money(sales)} of sales by ${people} officer${people === 1 ? "" : "s"} and director${people === 1 ? "" : "s"})`;
    const parts = [];
    if (sales > 0) parts.push(planned > 0 ? `${money(planned)} of the sales were under pre-planned 10b5-1 trading plans` : "none of the sales were marked as made under a pre-planned 10b5-1 trading plan");
    if (salesForTax > 0) parts.push(`${money(salesForTax)} were sales to cover taxes`);
    if (withheld > 0) parts.push(`a further ${money(withheld)} of shares were withheld by the company to pay taxes on vested stock or an option's exercise price, which isn't a sale on the market and isn't in the net figure`);
    text = `${head}.${parts.length ? ` ${parts.join("; ").replace(/^./, (c) => c.toUpperCase())}.` : ""}`;
  }
  return { since, rows, purchases, sales, planned, salesForTax, withheld, net, people, text };
}
