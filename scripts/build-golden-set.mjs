// Builds a draft of the verified test set (lib/valuation/goldenSet.json):
// for each company, the key figures of its latest 10-K, read straight from
// that filing's XBRL facts (by accession number), next to FinModel's stored
// fiscal-year row and financials.dev's annual row for the same year. Every
// difference is printed for a person to settle; the draft is never the
// answer on its own.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --env-file=.env.local scripts/build-golden-set.mjs --out draft.json [--tickers COST,WMT] [--cache dir] [--no-fd]
//
// Uses 1 financials.dev call per company (free plan: 250 a day).

import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createSecClient } from "../lib/market/sec.js";
import { adminClient } from "../lib/valuation/promiseStore.js";

const { values: opts } = parseArgs({ options: { out: { type: "string" }, tickers: { type: "string" }, cache: { type: "string" }, "no-fd": { type: "boolean", default: false } } });
const LIST = (opts.tickers || "COST,WMT,HD,AAPL,NVDA,ORCL,GOOGL,BRK-B,JPM,BAC,WFC,PGR,TRV,NEE,DUK,O,PLD,XOM,CVX,CAT,HON,UNP,JNJ,UNH,LLY,RIVN,MCD,CRWV,PG,VZ").split(",");
const sec = createSecClient({ userAgent: process.env.SEC_USER_AGENT });
const db = adminClient();
const cacheDir = opts.cache || null;
if (cacheDir) mkdirSync(cacheDir, { recursive: true });

async function cached(name, fn) {
  if (!cacheDir) return fn();
  const f = `${cacheDir}/${name}.json`;
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  const v = await fn();
  writeFileSync(f, JSON.stringify(v));
  return v;
}

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
// Facts of one 10-K: durations of about a year ending at the report date, and instants at it.
function filingFacts(cf, accn, end) {
  const out = new Map(); // "ns:tag" → [{ val, start, end, unit }]
  for (const [ns, tags] of Object.entries(cf.facts || {})) {
    for (const [tag, body] of Object.entries(tags)) {
      for (const [unit, list] of Object.entries(body.units || {})) {
        for (const f of list) {
          if (f.accn !== accn) continue;
          const yearly = f.start ? f.end === end && days(f.start, f.end) > 340 && days(f.start, f.end) < 380 : f.end === end || ns === "dei";
          if (!yearly) continue;
          const k = `${ns}:${tag}`;
          if (!out.has(k)) out.set(k, []);
          out.get(k).push({ val: f.val, start: f.start ?? null, end: f.end, unit, frame: f.frame ?? null });
        }
      }
    }
  }
  return out;
}

// The first tag (or sum) that is reported. Each entry: tag, or { sum: [...], optional: [...] }.
function pick(facts, entries) {
  const one = (t) => {
    const list = facts.get(t.includes(":") ? t : `us-gaap:${t}`);
    if (!list?.length) return null;
    // Duplicates in one filing carry the same value; prefer the one with a frame (the consolidated figure).
    const f = list.find((x) => x.frame) || list[0];
    return f.val;
  };
  for (const e of entries) {
    if (typeof e === "string") {
      const v = one(e);
      if (v !== null) return { value: v, tag: e };
    } else {
      const parts = e.sum.map(one);
      if (parts.some((v) => v === null)) continue;
      const opt = (e.optional || []).map((t) => [t, one(t)]).filter(([, v]) => v !== null);
      return { value: parts.reduce((a, b) => a + b, 0) + opt.reduce((a, [, v]) => a + v, 0), tag: [...e.sum, ...opt.map(([t]) => t)].join("+") };
    }
  }
  return { value: null, tag: null };
}

const FIELDS = {
  revenue: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense", "RegulatedAndUnregulatedOperatingRevenue"],
  operating_income: ["OperatingIncomeLoss"],
  net_income: ["NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"],
  operating_cash_flow: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
  cash: ["CashAndCashEquivalentsAtCarryingValue", "Cash", "CashAndDueFromBanks", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
  short_term_investments: ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
  total_debt: [
    "DebtLongtermAndShorttermCombinedAmount",
    { sum: ["LongTermDebt"], optional: ["ShortTermBorrowings", "CommercialPaper"] },
    { sum: ["LongTermDebtNoncurrent", "DebtCurrent"] },
    { sum: ["LongTermDebtNoncurrent"], optional: ["LongTermDebtCurrent", "ShortTermBorrowings", "CommercialPaper"] },
    { sum: ["LongTermDebtAndCapitalLeaseObligations"], optional: ["LongTermDebtAndCapitalLeaseObligationsCurrent", "ShortTermBorrowings", "CommercialPaper"] },
  ],
  dividends_paid: ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends", "PaymentsOfOrdinaryDividends"],
  dividends_per_share: ["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"],
};
const FD_KEY = { revenue: "revenue", operating_income: "operating_income", net_income: "net_income", operating_cash_flow: "operating_cash_flow", capex: "capex", cash: "cash", short_term_investments: "short_term_investments", total_debt: "total_debt", dividends_paid: "dividends_paid", dividends_per_share: "dividend_per_share" };

async function fdAnnual(ticker) {
  if (opts["no-fd"] || !process.env.FINANCIALS_DEV_API_KEY) return null;
  return cached(`fd-${ticker}`, async () => {
    const res = await fetch(`https://api.financials.dev/v2/companies/${encodeURIComponent(ticker.replace(/-/g, "."))}/financials?period=annual&fields=all`, { headers: { Authorization: `Bearer ${process.env.FINANCIALS_DEV_API_KEY}` } });
    await new Promise((r) => setTimeout(r, 6500)); // 10 a minute
    return res.ok ? res.json() : { status: res.status };
  });
}

const out = [];
for (const ticker of LIST) {
  const { data: co } = await db.from("companies").select("cik, ticker, name, predecessor_ciks").eq("ticker", ticker).single();
  // The latest 10-K: the company's own, or its predecessor's when it has none yet.
  let filing = null;
  let filerCik = co.cik;
  for (const cik of [co.cik, ...(co.predecessor_ciks || [])]) {
    const subs = await cached(`subs-${cik}`, () => sec.submissions(cik));
    const r = subs.filings.recent;
    const i = r.form.findIndex((f) => f === "10-K");
    if (i >= 0) { filing = { accn: r.accessionNumber[i], filed: r.filingDate[i], reportDate: r.reportDate[i], doc: r.primaryDocument[i] }; filerCik = cik; break; }
  }
  if (!filing) { console.log(`${ticker}: no 10-K found`); continue; }
  const cf = await cached(`facts-${filerCik}`, () => sec.companyFacts(filerCik));
  const facts = filingFacts(cf, filing.accn, filing.reportDate);
  const values = {};
  const tags = {};
  for (const [k, entries] of Object.entries(FIELDS)) {
    const p = pick(facts, entries);
    values[k] = p.value;
    tags[k] = p.tag;
  }
  // Cover page: one figure per class, as of a date after the year end.
  const cover = (facts.get("dei:EntityCommonStockSharesOutstanding") || []);
  const coverByDate = cover.reduce((m, f) => m.set(f.end, [...(m.get(f.end) || []), f.val]), new Map());
  const coverDate = [...coverByDate.keys()].sort().pop() ?? null;
  const coverClasses = coverDate ? [...new Set(coverByDate.get(coverDate))] : [];
  values.shares_cover = coverClasses.length ? coverClasses.reduce((a, b) => a + b, 0) : null;

  const { data: fyRow } = await db.from("financials").select("*").eq("cik", co.cik).eq("period_type", "FY").eq("period_end", filing.reportDate).maybeSingle();
  const fd = await fdAnnual(ticker);
  const fdRow = fd?.data?.rows?.find((r) => r.end === filing.reportDate) || null;
  const url = `https://www.sec.gov/Archives/edgar/data/${filerCik}/${filing.accn.replace(/-/g, "")}/${filing.doc}`;
  console.log(`\n${ticker} 10-K ${filing.reportDate} filed ${filing.filed} ${url}${filerCik !== co.cik ? ` (predecessor CIK ${filerCik})` : ""}`);
  console.log(`  ${"field".padEnd(22)} ${"10-K".padStart(16)} ${"FinModel FY".padStart(16)} ${"financials.dev".padStart(16)}  tag`);
  for (const k of [...Object.keys(FIELDS), "shares_cover"]) {
    const fm = k === "shares_cover" ? null : fyRow?.[k];
    let fdv = k === "shares_cover" ? null : fdRow?.[FD_KEY[k]];
    if (fdv != null) fdv = Math.abs(Number(fdv));
    const v = values[k];
    const off = (x) => (x != null && v != null && Math.abs(x - v) > Math.max(Math.abs(v), 1) * 0.005 ? " ≠" : "  ");
    console.log(`  ${k.padEnd(22)} ${String(v ?? "—").padStart(16)} ${String(fm ?? "—").padStart(14)}${off(fm)} ${String(fdv ?? "—").padStart(14)}${off(fdv)}  ${tags[k] ?? ""}`);
  }
  if (coverClasses.length > 1) console.log(`  cover classes on ${coverDate}: ${coverClasses.join(" + ")}`);
  out.push({ ticker, cik: co.cik, filerCik, name: co.name, form: "10-K", accession: filing.accn, filed: filing.filed, periodEnd: filing.reportDate, url,
    values, tags, coverAsOf: coverDate, coverClasses, finmodel: fyRow ? Object.fromEntries(Object.keys(FIELDS).map((k) => [k, fyRow[k]])) : null,
    financialsDev: fdRow ? Object.fromEntries(Object.entries(FD_KEY).map(([k, f]) => [k, fdRow[f] == null ? null : Math.abs(Number(fdRow[f]))])) : null });
}
if (opts.out) writeFileSync(opts.out, JSON.stringify(out, null, 1));
