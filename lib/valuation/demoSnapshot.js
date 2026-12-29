// What goes into the public demo's saved files (app/demo/snapshot), used by
// scripts/build-demo.mjs. The demo is public, so a file holds only what its
// page shows: SEC figures, Narwhal closes and what's worked out from them.
// No stored Finnhub figure, run cost, or user data.

import { PRICE_FIELDS } from "./marketPrices.js";
import { impliedGrowth10, impliedGrowthLine, impliedGrowthTip } from "./meaning.js";
import { keyStats, businessTiles, moatReturns } from "./grades.js";
import { methodComparison } from "./compare.js";
import { managementTiles } from "./managementTiles.js";
import { archiveUrl } from "./promises.js";
import { priceGapSentence } from "./compute.js";
import { joinedName } from "../market/splitNames.js";
import { cashForValuation, cashOwed } from "./basics.js";

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

// ── Read only ───────────────────────────────────────────────────

// A fetch for the database client that lets reads through and nothing else:
// inserts, updates, deletes and function calls all use other HTTP methods,
// so they're refused here and never leave this computer.
export function readOnlyFetch(realFetch = fetch) {
  return async (url, init = {}) => {
    const method = String(init.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") return realFetch(url, init);
    return new Response(JSON.stringify({ message: "The demo script only reads the database." }), { status: 405, headers: { "Content-Type": "application/json" } });
  };
}

// The price service loadCompany expects (lib/market/narwhal.js), with only
// the closes already saved in narwhal_prices. It has no Narwhal client, so
// it can't get a new one.
export function savedPricesOnly(store) {
  return {
    async get(requests) {
      const symbols = [...new Set(requests.map((r) => r?.symbol).filter(Boolean))];
      const saved = symbols.length ? await store.readPrices(symbols) : new Map();
      const prices = new Map([...saved].map(([s, r]) => [s, { close: r.close, date: r.close_date, fetchedAt: r.fetched_at, fresh: true }]));
      return { prices, overBudget: false, failed: false, billed: 0 };
    },
  };
}

// ── The parts ───────────────────────────────────────────────────

// The snapshot isn't live: FinModel's own sentences that say "today's price"
// or "the current price" name the close instead. Never applied to quotes.
function closingWords(v) {
  if (typeof v === "string") return v.replace(/\b(today's|the current) price\b/g, "the closing price").replace(/\b(Today's|The current) price\b/g, "The closing price").replace(" (previous trading day)", "");
  if (Array.isArray(v)) return v.map(closingWords);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, closingWords(x)])) : v;
}

const RESULT_KEYS = ["method", "methodName", "kind", "ticker", "companyName", "price", "priceDate", "low", "base", "high", "fullLow", "fullHigh", "summary", "position",
  "inputs", "warnings", "alternative", "unavailable", "reason", "sources"];

export function dcfPart(c, result) {
  const implied = impliedGrowth10(c);
  const compare = methodComparison(c, result);
  const fit = (f) => (f ? pick(f, ["label", "reason"]) : null);
  return closingWords({
    result: {
      ...pick(result, RESULT_KEYS),
      fit: fit(result.fit),
      flags: (result.flags || []).map((f) => pick(f, ["code", "message"])),
      extra: pick(result.extra, ["assumptions", "ownedStock", "terminalShare", "rateSensitivity"]),
    },
    view: {
      implied: implied && { line: impliedGrowthLine(implied), tip: impliedGrowthTip(implied) },
      gap: priceGapSentence(result.extra?.priceGap),
      stats: keyStats(c),
      compare: compare && { ...compare, rows: compare.rows.map((r) => ({ ...r, fit: fit(r.fit) })) },
    },
  });
}

// Saved evidence can hold part names split at a capital ("Linked in
// corporation"); the file gets them as they should read.
const partNames = (v) => {
  if (Array.isArray(v)) return v.map(partNames);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "name" && typeof x === "string" ? joinedName(x) : partNames(x)]));
};

export function moatPart(c, numbers, evidence) {
  const { tenK, ...shown } = numbers;
  return {
    numbers: shown,
    tiles: businessTiles(c, moatReturns(numbers)),
    evidence: evidence?.items?.length ? {
      ranAt: evidence.ranAt,
      summary: evidence.summary ? partNames(pick(evidence.summary, ["version", "advantages", "threats", "noSign", "generic", "small", "ranked"])) : null,
      segments: partNames(evidence.segments ?? null),
      items: evidence.items.map((it) => pick(it, ["id", "type", "side", "point", "quote", "section", "segments", "specific", "change", "fiscalYear", "sinceYear", "filed", "url"])),
      filings: (evidence.filings || []).map((f) => pick(f, ["accession", "fiscalYear", "filed", "url"])),
    } : null,
  };
}

const NO_SAVED_ESTIMATE = " No FinModel estimate was saved during that year to compare with.";

export function managementPart(c, result, capital) {
  return {
    tiles: managementTiles(c, result),
    tracker: result ? {
      ...pick(result, ["ticker", "asOf", "ranAt", "years", "firstFiled", "lastFiled", "filingsRead", "dataReason", "record"]),
      name: c.name,
      promises: result.promises.map((p, i) => ({ ...p, id: `p${i + 1}` })),
    } : null,
    capital: capital ? {
      ...pick(capital, ["asOf", "shares", "splits", "insiders", "form4Read", "form4Capped", "tenK"]),
      why: pick(capital.why, ["shares", "insiders"]),
      years: capital.years.map((y) => ({ ...pick(y, ["end", "label", "dilutedShares", "buybackUsd", "sbcUsd"]), priceLine: y.priceLine ? y.priceLine.replace(NO_SAVED_ESTIMATE, "") : null })),
    } : null,
  };
}

// The latest yearly and quarterly reports, linked on the SEC's site.
export function reportLinks(cik, filings) {
  return ["10-K", "10-Q"].map((form) => filings.find((f) => f.form === form)).filter(Boolean)
    .map((f) => ({ form: f.form, filed: f.filed, periodEnd: f.report_date, url: `${archiveUrl(cik, f.accession)}/${f.accession}-index.htm` }));
}

// The figures behind the DCF. Finance leases that the company only reports
// at year end can be older than the rest of the balance sheet.
export function keyFigures(c, result) {
  const lease = c.traits?.financeLeases;
  const leaseDate = lease?.asOf ?? null;
  return {
    debt: c.m.total_debt ?? null,
    cash: cashForValuation(c),
    dividendsOwed: cashOwed(c).total || null,
    shares: result.extra?.assumptions?.sharesOutstanding ?? c.m.shares_outstanding ?? null,
    freeCashFlow: c.m.fcf_ttm ?? null,
    financeLeases: lease?.value > 0 && leaseDate && leaseDate !== c.m.balance_sheet_date ? { value: lease.value, asOf: leaseDate } : null,
  };
}

// ── Check before saving ─────────────────────────────────────────

// Names that must never be in a public file: the stored Finnhub fields (the
// one price kept is Narwhal's close, as "price" with a priceDate), run
// costs, model names and anything about a user.
export const BANNED_KEYS = new Set([...PRICE_FIELDS.filter((k) => k !== "price"), "cost", "cost_usd", "seconds", "models", "steps", "cik", "user", "user_id", "email", "notes_user", "saved"]);

// Everything wrong with a snapshot, as a list of sentences (empty: fine).
export function snapshotProblems(snapshot) {
  const out = [];
  const walk = (v, path) => {
    if (typeof v === "string" && /finnhub|financials\.dev|\bclaude\b|\banthropic\b/i.test(v)) out.push(`${path} names a source or service that can't be shown`);
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (BANNED_KEYS.has(k)) out.push(`${path}.${k} must not be in the demo`);
      walk(x, `${path}.${k}`);
    }
  };
  walk(snapshot, snapshot?.ticker || "snapshot");
  if (snapshot?.ready) {
    if (snapshot.priceSource !== "Narwhal API") out.push("the price must come from Narwhal API");
    for (const k of ["snapshotDate", "priceDate", "balanceSheetDate", "financialsThrough"]) if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshot.dates?.[k] || "")) out.push(`no ${k}`);
    if (!snapshot.dcf || !snapshot.moat || !snapshot.management) out.push("a section is missing");
  }
  return out;
}

// What /demo shows until the real numbers are saved.
export const placeholder = (ticker) => ({ ready: false, ticker });
