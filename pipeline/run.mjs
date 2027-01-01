#!/usr/bin/env node
// FinModel AI market data pipeline.
//
//   node pipeline/run.mjs sample   [--tickers AAPL,MSFT] [--dry-run]
//   node pipeline/run.mjs nightly  [--since 2026-12-01]
//   node pipeline/run.mjs weekly   [--limit 100]
//   node pipeline/run.mjs estimate
//   node pipeline/run.mjs spotcheck [--tickers AAPL,MSFT]
//   node pipeline/run.mjs refresh   --tickers AAPL,MSFT   (SEC data only: no prices, no sector stats)
//
// Locally, load the environment with `node --env-file=.env.local ...` (see
// package.json). Needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY,
// FINNHUB_API_KEY and SEC_USER_AGENT. This script never prints their values.

import { parseArgs } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { createSecClient, parseDailyIndex, REFRESH_FORMS, HttpError, indexDatesToCheck, advanceProcessedThrough } from "../lib/market/sec.js";
import {
  latestPeriodicFiling, instanceUrl, parseCoverPage, marketCapFromClasses, normalizeSymbol,
  shareCountMismatch, loadShareAdjustments, MAX_MARKET_CAP_TO_FLOAT, incorporatedOutsideUS, symbolCandidates,
} from "../lib/market/shareClasses.js";
import { createFinnhubClient } from "../lib/market/finnhub.js";
import { parseTickersExchange, pickListings, classifySubmission, recentFilings, hasFinancialStatements, BDC_GROUP } from "../lib/market/universe.js";
import { extractFinancials, latestPublicFloat, latestSharesOutstanding } from "../lib/market/xbrl.js";
import { fundamentalMetrics, priceMetrics } from "../lib/market/metrics.js";
import { computeGroupStats, loadSectorOverrides, applySectorOverride } from "../lib/market/sectors.js";
import { isPriceStale, filingStatus } from "../lib/market/staleness.js";
import { downloadBulkCompanyFacts, readCompanyFactsFromZip } from "../lib/market/bulk.js";
import { createStore } from "../lib/market/store.js";
import { estimateStorage } from "../lib/market/estimate.js";
import { readFileSync } from "node:fs";
import { companyTraits, rowsFromPeriods } from "../lib/valuation/traits.js";
import { withCommonDividends, dividendPeriods } from "../lib/market/commonDividends.js";
import { reitOwnFacts, reportedFfo, withReportedFfo } from "../lib/market/ffo.js";
import { supplementalPeriods, withSupplementalShares } from "../lib/market/supplementalDividends.js";
import { MORTGAGE_REITS } from "../lib/valuation/mortgageReits.js";
import { isMidstream } from "../lib/valuation/midstream.js";
import { methodFit } from "../lib/valuation/fit.js";
import { moatExtras, fyRowsFromPeriods } from "../lib/valuation/moat.js";
import { EXTRAS_KEY, computeNumbers, saveNumbers } from "../lib/valuation/moatStore.js";
import { writeExcerpts } from "../lib/valuation/promiseStore.js";
import { ownPeriodFacts, guardedOut, guardLines, futureDates } from "../lib/market/dateGuard.js";
import { lateFilingFacts } from "../lib/market/lateFilings.js";
import { readStatedSpending, withStatedSpending } from "../lib/market/statedSpending.js";
import { legalEntityFacts, mergeLegalEntity } from "../lib/market/legalEntity.js";
import { debtFromFiling, financeLeaseLocation, leasesInsideDebt, removeAddedFinanceLeases } from "../lib/market/filingDebt.js";
import { mayMissLeases, addUncountedLeases, carryYearEndLeases } from "../lib/market/yearEndLeases.js";
import { readStatedBalance, applyStatedBalance } from "../lib/market/statedDebt.js";
import { readSecurities } from "../lib/market/statedSecurities.js";
import { extensionFacts } from "../lib/market/extensionFacts.js";
import { loadRecasts, applyRecast, recastYtd } from "../lib/market/recasts.js";
import { detectSpinOff } from "../lib/market/spinoffs.js";
import { bankOfCanadaRates, toUsd, currencyName } from "../lib/market/currency.js";
import { RateLimiter, limitedGet } from "../lib/market/http.js";
import { withPredecessorPairs } from "../lib/market/predecessorPeriods.js";
import { detectPredecessor, loadManualLinks, mergeCompanyFacts, successorFilings, olderPagesToCheck, pickVerifiedPredecessor } from "../lib/market/successors.js";

// Manual predecessor links (always used; automatic detection fills the gaps).
const MANUAL_LINKS = loadManualLinks(JSON.parse(readFileSync(new URL("./predecessors.json", import.meta.url), "utf8")));
// Industry/sector corrections for peer comparison (applied before sector stats).
const SECTOR_OVERRIDES = loadSectorOverrides(JSON.parse(readFileSync(new URL("./sector-overrides.json", import.meta.url), "utf8")));
// ADS ratios and unlisted share-class conversion rates for market cap.
const SHARE_ADJUSTMENTS = loadShareAdjustments(JSON.parse(readFileSync(new URL("./share-adjustments.json", import.meta.url), "utf8")));
// Figures some companies tag only with their own extension tags (debt, capex).
const EXTENSION_TAGS = JSON.parse(readFileSync(new URL("./extension-tags.json", import.meta.url), "utf8"));
// Recast figures after a spin-off, from filings outside XBRL (lib/market/recasts.js).
const RECASTS = loadRecasts(JSON.parse(readFileSync(new URL("./recasts.json", import.meta.url), "utf8")));
// A companyfacts share count older than this (vs. the latest balance sheet) is stale.
// Exchange rates for companies that file in another currency
// (lib/market/currency.js), fetched only when one is processed.
const FX_LIMITER = new RateLimiter(500);
const FX = bankOfCanadaRates({
  fetchJson: (url) => limitedGet(url, { limiter: FX_LIMITER }),
  fetchText: (url) => limitedGet(url, { limiter: FX_LIMITER, as: "text" }),
});

const STALE_SHARES_DAYS = 400;
// Fiscal years of history the pipeline keeps; fewer means a predecessor may help.
const HISTORY_YEARS = 12;

import { SAMPLE_TICKERS, SPOT_CHECK } from "../lib/market/sample.js";
import { splitDocuments, companySplitDocuments, findSplit, pendingSplit, splitsToRecheck, SHARE_DIVIDENDS_DECLARED, factsAfterSplit, splitText } from "../lib/market/recentSplits.js";
import { SPLITS_AFTER_FILING } from "../lib/market/splitsAfterFiling.js";
import { owners } from "../lib/market/partnerships.js";
import { readDeal } from "../lib/market/deals.js";
import { shareChange } from "../lib/market/shareChange.js";
import { universeChanges, saveEach } from "../lib/market/removals.js";
import { readHeld, releaseTickers, applyLeaving, TooManyLeaving } from "../lib/market/held.js";
import { isMemoryMaker } from "../lib/valuation/memoryMakers.js";

const { positionals, values: opts } = parseArgs({
  allowPositionals: true,
  options: {
    tickers: { type: "string" },
    ciks: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    limit: { type: "string" },
    every: { type: "string" }, // with weekly --dry-run: one listing in N, to time the run
    since: { type: "string" },
  },
});
const mode = positionals[0];
const dryRun = opts["dry-run"];

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s]`, ...a);
const errors = [];
const recordError = (step, ticker, err) => {
  const message = String(err?.message || err).slice(0, 300);
  errors.push({ step, ticker, message });
  log(`  ! ${step} ${ticker ?? ""}: ${message}`);
};

function clients({ needStore = true, needFinnhub = true } = {}) {
  const sec = createSecClient({ userAgent: process.env.SEC_USER_AGENT });
  const finnhub = needFinnhub ? createFinnhubClient({ apiKey: process.env.FINNHUB_API_KEY }) : null;
  const store = needStore && !dryRun
    ? createStore({ url: process.env.NEXT_PUBLIC_SUPABASE_URL, secretKey: process.env.SUPABASE_SECRET_KEY })
    : null;
  return { sec, finnhub, store };
}

// ── Companies: classify, extract, derive ─────────────────────────

function fundamentalsFrom(extracted, isFinancial, industry = null, cik = null, sic = null) {
  const fys = extracted.periods.filter((p) => p.type === "FY");
  const shares = extracted.sharesOutstanding;
  return {
    ...fundamentalMetrics({
      ttm: extracted.periods.find((p) => p.type === "TTM"),
      fyLatest: fys[fys.length - 1],
      fyPrior: fys[fys.length - 2],
      balanceSheet: extracted.balanceSheet,
      isFinancial,
    }),
    shares_outstanding: shares?.value ?? null,
    shares_as_of: shares?.asOf ?? null,
    ...fitFields(extracted, isFinancial, industry, cik, sic),
  };
}

// Traits and method fit labels (fixed rules, lib/valuation/fit.js), plus
// payout ratio, dividend growth and 10 years of dividend history.
function fitFields(extracted, isFinancial, industry = null, cik = null, sic = null) {
  const traits = companyTraits({ ...rowsFromPeriods(extracted.periods), isFinancial, industry, profitInputs: extracted.profitInputs ?? null, mortgageReit: MORTGAGE_REITS.has(Number(cik)), midstream: isMidstream({ cik, sic }) });
  // Fiscal year-end non-cash working capital and sales, for the DCF's
  // working capital assumption (lib/valuation/assumptions.js). Kept with
  // the traits: it needs no column of its own.
  traits.workingCapital = (extracted.workingCapital || []).slice(-6).map(({ end, revenue, nwc }) => ({ end, revenue, nwc }));
  if (extracted.shareChange) traits.shareChange = extracted.shareChange;
  if (isMemoryMaker({ cik })) traits.memoryMaker = true;
  if (isMidstream({ cik, sic })) traits.midstream = true;
  // Finance leases added to the latest balance sheet's debt (xbrl.js
  // withFinanceLeases), so the second-source check can compare borrowings
  // with a source that leaves them out.
  const bsDebt = extracted.balanceSheet?.total_debt;
  traits.financeLeases = bsDebt?.financeLeases > 0 ? { date: extracted.balanceSheet.date, value: bsDebt.financeLeases, ...(bsDebt.financeLeasesAsOf ? { asOf: bsDebt.financeLeasesAsOf } : {}) } : null;
  // What the latest balance sheet page says about debt (statedDebt.js).
  traits.balanceSheet = extracted.statedBalance ?? null;
  // A large spin-off or sale in the last 3 years (lib/market/spinoffs.js),
  // and the recast figures used for it (lib/market/recasts.js).
  traits.deal = extracted.deal ?? null;
  traits.owners = extracted.owners ?? null;
  traits.ownedStock = extracted.ownedStock ?? null;
  traits.splitAfterFiling = extracted.splitAfterFiling ?? null;
  traits.splitUnconfirmed = extracted.splitUnconfirmed ?? null;
  traits.splitAnnounced = extracted.splitAnnounced ?? null;
  traits.shareDividend = extracted.shareDividend ?? null;
  traits.spinOff = extracted.spinOff ?? null;
  traits.recast = extracted.recast ?? null;
  // Figures converted from another currency (lib/market/currency.js): the
  // page says so.
  // Gains on property sales, net investment income and reported funds from
  // operations per fiscal year: the profit measures REITs' and BDCs'
  // dividends are compared with (lib/valuation/traits.js). Kept so the
  // app's recomputed traits can use them too.
  traits.profitInputs = extracted.profitInputs ?? null;
  traits.currency = extracted.currency
    ? { from: extracted.currency.from, reporting: extracted.currency.reporting, source: extracted.currency.source, basis: extracted.currency.basis }
    : null;
  return {
    payout_ratio: traits.payoutRatio,
    dividend_growth_5y: traits.dividendGrowth5y,
    dividend_growth_10y: traits.dividendGrowth10y,
    dividend_history: extracted.dividendHistory ?? null,
    traits,
    method_fit: methodFit(traits),
  };
}

// Predecessors to combine with: the manual mapping, else automatic
// detection (only for companies with less than the full history window).
async function predecessorsFor(sec, cik, sub, fiscalYears) {
  const manual = MANUAL_LINKS.get(cik);
  if (manual) return { ciks: manual.predecessorCiks, source: "manual", since: null };
  if (fiscalYears >= HISTORY_YEARS) return { ciks: [], source: null };
  if (!successorFilings(sub).length && !olderPagesToCheck(sub).length) return { ciks: [], source: null };
  const d = await detectPredecessor(sec, cik, sub);
  // Every company the successor filing cites is a candidate; verification
  // against the successor's own figures decides (see processCompany).
  const candidates = d.evidence?.predecessors?.map((p) => p.cik) || [];
  return { ciks: candidates, source: candidates.length ? "detected" : null, since: d.evidence?.filed ?? null };
}

// The latest 10-K/10-Q cover page: every share class, its trading symbol,
// and any ADS ratio.
async function coverPage(sec, cik, sub) {
  const filing = latestPeriodicFiling(sub || (await sec.submissions(cik)));
  if (!filing) return null;
  const xml = await sec.document(instanceUrl(cik, filing.accession, filing.primaryDocument));
  return xml ? { ...parseCoverPage(xml), filing } : null;
}

// Shares outstanding for market cap. The companyfacts count is missing or
// stale for companies with several share classes (the SEC drops facts broken
// down by class), so those use the latest cover page, which has every class.
async function sharesForMarketCap(sec, listing, sub, extracted) {
  const sh = extracted.sharesOutstanding;
  const bsDate = extracted.balanceSheet?.date;
  const stale = !sh || (bsDate && (Date.parse(bsDate) - Date.parse(sh.asOf)) / 86400000 > STALE_SHARES_DAYS);
  const multiClass = (listing.tickers?.length ?? 0) > 1 || (listing.share_classes?.length ?? 0) > 1 ||
    (sh && sh.tag !== "dei:EntityCommonStockSharesOutstanding");
  // Incorporated outside the US: may list ADSs; the cover page states the ratio.
  const foreign = incorporatedOutsideUS(sub?.stateOfIncorporation);
  if (!stale && !multiClass && !foreign) return sh;
  try {
    const cover = await coverPage(sec, listing.cik, sub);
    if (cover?.classes.length) {
      return {
        value: cover.classes.reduce((t, c) => t + c.shares, 0),
        asOf: cover.asOf,
        tag: cover.classes.length > 1 ? "dei:EntityCommonStockSharesOutstanding (all classes)" : "dei:EntityCommonStockSharesOutstanding",
        accn: cover.filing.accession, form: cover.filing.form, filed: cover.filing.filed,
        classes: cover.classes.map(({ member, symbol, shares }) => ({ member, symbol, shares })),
        adsRatio: cover.adsRatio,
      };
    }
  } catch (err) {
    recordError("cover page", listing.ticker, err);
  }
  // A count from years ago is worse than none.
  return stale ? null : sh;
}

// Debt the company facts API can't give (lib/market/filingDebt.js): the
// latest balance sheet has none although the last 10-K had some, because
// the filing tags it only by business (Caterpillar and Cat Financial) or
// with the company's own tags (pipeline/extension-tags.json). Read from the
// filing itself and checked against the 10-K's year-end debt.
async function debtFromLatestFiling(sec, listing, sub, extracted) {
  const bs = extracted.balanceSheet;
  if (!bs || bs.total_debt) return;
  const fy = extracted.periods.filter((p) => p.type === "FY" && p.values.total_debt?.value > 0).at(-1);
  if (!fy) return;
  const filing = latestPeriodicFiling(sub);
  const r = sub.filings.recent;
  const reportDate = filing ? r.reportDate[r.accessionNumber.indexOf(filing.accession)] : null;
  if (!filing || reportDate !== bs.date) return;
  try {
    const xml = await sec.document(instanceUrl(listing.cik, filing.accession, filing.primaryDocument));
    const res = debtFromFiling(xml, {
      filing, balanceSheetDate: bs.date, fyEnd: fy.end, fyDebt: fy.values.total_debt.value,
      extensionTags: EXTENSION_TAGS[String(listing.cik)]?.debt ?? null,
    });
    if (res.value === null) { log(`${listing.ticker}: debt not in company facts at ${bs.date}; not read from the filing either (${res.reason})`); return; }
    const entry = {
      value: res.value, tag: res.tag, accn: filing.accession, form: filing.form, filed: filing.filed,
      derived: `read from the filing: ${res.how}; checked against the ${fy.end} 10-K debt (${(res.check * 100).toFixed(2)}%)`,
      inputs: Object.entries(res.lines).map(([, value]) => ({ value, start: null, end: bs.date, accn: filing.accession, form: filing.form, filed: filing.filed })),
    };
    bs.total_debt = entry;
    for (const p of extracted.periods) if (p.type !== "FY" && p.end === bs.date && !p.values.total_debt) p.values.total_debt = entry;
    log(`${listing.ticker}: debt at ${bs.date} read from the filing: $${(res.value / 1e9).toFixed(2)}B (${res.how})`);
  } catch (err) {
    recordError("debt from filing", listing.ticker, err);
  }
}

// Finance leases are debt (lib/market/xbrl.js adds them when the debt lines
// FinModel reads don't include them). Before keeping that, the latest 10-K's
// own statement of where its finance lease liabilities sit is read: when it
// names a debt line (Duke Energy: long-term debt), they're already counted
// and are taken back out. When its debt line only sounds as if it held them,
// and the 10-K puts them elsewhere, they're added. Then a figure stated only
// at the year end is carried to the latest quarter (yearEndLeases.js), but
// not when the 10-K couldn't be read. Banks and insurers aren't valued on debt.
async function financeLeasesCheck(sec, listing, sub, extracted, cf, isFinancial) {
  const added = [extracted.balanceSheet, ...extracted.periods.map((p) => p.values)].some((v) => v?.total_debt?.financeLeases > 0);
  const missed = !isFinancial && mayMissLeases(extracted, cf);
  if (!added && !missed) return;
  const r = sub.filings.recent;
  const k = r.form.findIndex((f) => /^10-K/.test(f));
  if (k < 0 || !r.primaryDocument[k]) return;
  try {
    const xml = await sec.document(instanceUrl(listing.cik, r.accessionNumber[k], r.primaryDocument[k]));
    const lines = financeLeaseLocation(xml);
    if (leasesInsideDebt(lines)) {
      removeAddedFinanceLeases(extracted);
      log(`${listing.ticker}: finance leases already inside its debt lines (${lines.join(", ")}), not added again`);
    } else if (missed && addUncountedLeases(extracted, cf, lines)) {
      log(`${listing.ticker}: finance leases added to debt: the 10-K puts them in ${lines.join(", ")}`);
    }
    const carried = isFinancial ? null : carryYearEndLeases(extracted, cf);
    if (carried) log(`${listing.ticker}: finance leases of $${(carried.value / 1e6).toFixed(1)}M from ${carried.asOf} added to the latest debt`);
  } catch (err) {
    recordError("finance lease location", listing.ticker, err);
  }
}

// Splits since each company's latest filing: 8-Ks that mention one, found
// once per run with EDGAR full-text search, and read only for the company
// being processed. In effect before today, so the closing price is from
// after it. When part of the search failed, each company is searched by
// itself. When that fails too, the split stored for it earlier is used and
// the company goes on the run's list (details.splitSkipped), which the next
// nightly run reads again.
let splitDocs = null;
let storedSplits = new Map(); // cik → what the last run stored (loadStoredSplits)
const splitSkipped = [];
let searchFailures = 0; // in a row
const SEARCH_GIVE_UP = 10;

async function loadStoredSplits(store) {
  const rows = await store.readAll("company_metrics", "cik, after:traits->splitAfterFiling, unconfirmed:traits->splitUnconfirmed, announced:traits->splitAnnounced, dividend:traits->shareDividend");
  storedSplits = new Map(rows.map((r) => [r.cik, r]));
  return rows;
}

async function splitDocumentsFor(sec, cik, today) {
  const search = (url) => sec.search(url);
  splitDocs ??= splitDocuments(search, { today }).then((r) => {
    if (r.missed) log(`Split search: ${r.missed} result pages couldn't be read; searching company by company`);
    return r;
  });
  const all = await splitDocs;
  // A company with new shares pending is always searched by itself: that search is wider.
  const pending = storedSplits.get(cik)?.dividend ?? SHARE_DIVIDENDS_DECLARED.find((x) => x.cik === cik);
  if (!all.byCompany && !all.missed && !(pending && !pending.effective)) return all.docs.get(Number(cik)) ?? [];
  if (searchFailures >= SEARCH_GIVE_UP) throw new Error("the SEC search isn't answering");
  try {
    const own = await companySplitDocuments(search, cik, { today });
    searchFailures = 0;
    return own;
  } catch (err) {
    searchFailures++;
    throw err;
  }
}

// { pending, announced, dividend } (recentSplits.js).
async function splitSinceFiling(sec, listing, cls, shares, sub) {
  const today = isoDay(new Date()), yesterday = isoDay(new Date(), -1);
  const co = { cik: listing.cik, last_10k_filed: cls.last10kFiled, last_10q_filed: cls.last10qFiled, shares_outstanding: shares?.value ?? null, shares_as_of: null };
  try {
    const docs = await splitDocumentsFor(sec, listing.cik, today);
    const after = [cls.last10kFiled, cls.last10qFiled].filter(Boolean).sort().at(-1);
    const recent = sub?.filings?.recent;
    const registered = (recent?.form || []).flatMap((f, i) => (f === "8-A12B" ? [{ filed: recent.filingDate[i], url: `https://www.sec.gov/Archives/edgar/data/${Number(listing.cik)}/${recent.accessionNumber[i].replace(/-/g, "")}/${recent.primaryDocument[i]}` }] : []));
    // One counted by the cover page long ago is dropped.
    const was = storedSplits.get(listing.cik)?.dividend ?? SHARE_DIVIDENDS_DECLARED.find((x) => x.cik === listing.cik) ?? null;
    const known = was && (!was.effective || was.effective > isoDay(new Date(), -200)) ? was : null;
    const { split, dividend } = await findSplit((url) => sec.document(url), listing.cik, docs, { after, today, registered, known });
    return { pending: split && pendingSplit(co, [split], { asOf: yesterday }), announced: split && split.effective > yesterday ? split : null, dividend };
  } catch (err) {
    splitSkipped.push(listing.ticker);
    log(`  ! splits ${listing.ticker}: ${String(err?.message || err).slice(0, 200)}; the split stored earlier is kept, if any`);
    const was = storedSplits.get(listing.cik) || {};
    const known = [...SPLITS_AFTER_FILING.filter((x) => x.cik === listing.cik), ...(was.after ? [{ cik: listing.cik, confirmed: true, ...was.after }] : []), ...(was.unconfirmed ? [{ cik: listing.cik, confirmed: false, ...was.unconfirmed }] : [])];
    return { pending: pendingSplit(co, known, { asOf: yesterday }), announced: was.announced ?? null, dividend: was.dividend ?? null };
  }
}

async function processCompany(sec, listing, getFacts) {
  const sub = await sec.submissions(listing.cik);
  if (!sub) throw new Error("no SEC submissions data");
  const cls = applySectorOverride(SECTOR_OVERRIDES, listing.cik, classifySubmission(sub));
  if (!cls.include) return { excluded: { cik: listing.cik, ticker: listing.ticker, name: sub.name, reason: cls.reason } };
  let cf = await getFacts(listing.cik);
  // 10-K and 10-Q filings missing from the company facts API (joint filers,
  // SEC delays): read from each filing's own XBRL (lib/market/lateFilings.js).
  if (cf) {
    try {
      const late = await lateFilingFacts(sec, listing.cik, sub, cf);
      if (late.add.length) {
        cf = mergeCompanyFacts(cf, late.add);
        log(`${listing.ticker}: ${late.read.length} filing(s) missing from SEC company facts read from the filing itself (${late.read.join(", ")})`);
      }
    } catch (err) {
      recordError("late filings", listing.ticker, err);
    }
    // Figures tagged only under the company's own name as a legal entity
    // (Tanger, Cinemark; lib/market/legalEntity.js).
    try {
      const own = await legalEntityFacts(sec, listing.cik, sub, cf);
      if (own.add.length) {
        cf = mergeLegalEntity(cf, own.add);
        log(`${listing.ticker}: ${own.read.length} filing(s) tag the company's figures under its legal entity; read from the filing itself`);
      }
    } catch (err) {
      recordError("legal entity", listing.ticker, err);
    }
    // Figures tagged only with the company's own tags (pipeline/extension-tags.json).
    const ext = EXTENSION_TAGS[String(listing.cik)];
    if (ext) {
      try {
        const add = await extensionFacts(sec, listing.cik, sub, ext);
        if (add.length) cf = mergeCompanyFacts(cf, add);
      } catch (err) {
        recordError("extension tags", listing.ticker, err);
      }
    }
    // Property companies' capital spending, line by line from the cash flow
    // statement (lib/market/statedSpending.js).
    try {
      cf = withStatedSpending(cf, await readStatedSpending(sec, listing.cik, sub, cf, { industry: cls.industry, sic: cls.sic ?? null }));
    } catch (err) {
      recordError("capital spending", listing.ticker, err);
    }
  }
  // A REIT's funds from operations and property gains, when its latest 10-K
  // or 10-Q tags them with its own tags (lib/market/ffo.js).
  let reitFfo = null;
  let reitFlow = null;
  const spending = { industry: cls.industry, sic: cls.sic ?? null, ownPropertyLines: false };
  if (cf && cls.industry === "REITs") {
    try {
      const { add, flow, ownPropertyLines } = await reitOwnFacts(sec, listing.cik, sub);
      reitFlow = flow;
      // The FFO it reports in the text of its filings. Mortgage REITs are
      // judged on net income, so theirs isn't read.
      spending.ownPropertyLines = ownPropertyLines;
      if (!MORTGAGE_REITS.has(Number(listing.cik))) reitFfo = await reportedFfo(sec, listing.cik, sub, cf, { facts: flow });
      if (add.length) cf = mergeCompanyFacts(cf, add);
    } catch (err) {
      recordError("REIT own tags", listing.ticker, err);
    }
  }
  // Filings in another currency (Enbridge, Imperial Oil: Canadian dollars),
  // converted to dollars at the period-end exchange rate.
  let currency = null;
  if (cf) {
    ({ cf, currency } = await toUsd(cf, FX));
    if (currency) log(`${listing.ticker}: ${currency.converted} figures converted from ${currency.from.map(currencyName).join(" and ")} (${currency.source}, period-end rates)${currency.missingRates.length ? `; no rate for ${currency.missingRates.join(", ")}` : ""}`);
  }
  // Spin-offs: detected on the filings as reported, then any recast figures
  // from pipeline/recasts.json replace the old company's.
  const recasts = cf ? RECASTS.get(Number(listing.cik)) || [] : [];
  const spinOff = cf ? detectSpinOff(cf, { today: isoDay(new Date()), latest10kFiled: cls.last10kFiled, hasRecast: recasts.length > 0 }) : null;
  let recastInfo = null;
  for (const entry of recasts) {
    cf = applyRecast(cf, entry);
    recastInfo = { accn: entry.accn, form: entry.form || "8-K", filed: entry.filed, newBasisFrom: entry.newBasisFrom, event: entry.event ?? null, ytd: recastYtd(cf, entry) };
    log(`${listing.ticker}: recast figures from ${entry.form || "8-K"} ${entry.accn} (pipeline/recasts.json)`);
  }
  // A year split into a predecessor's and a successor's part is added
  // together only when the filing labels the two that way.
  const checkSplitYears = async (facts, ciks) => {
    const r = await withPredecessorPairs(sec, ciks, facts, { sub });
    if (r.rejected.length) log(`${listing.ticker}: not combined, the filing doesn't label them predecessor and successor: ${r.rejected.map((p) => `${p.start} to ${p.cut} and ${p.next} to ${p.end} (${p.accn})`).join("; ")}`);
    return r.cf;
  };
  if (cf) cf = await checkSplitYears(cf, [listing.cik]);
  // Nothing dated after its filing's own period is read (lib/market/dateGuard.js).
  // The facts as filed are kept beside them, to say what was left out.
  let asFiled = cf;
  cf = ownPeriodFacts(cf);
  // A split since the latest 10-K or 10-Q (lib/market/recentSplits.js):
  // every share count and per-share figure goes on the new basis first.
  const since = cf ? await splitSinceFiling(sec, listing, cls, latestSharesOutstanding(cf), sub) : null;
  const split = since?.pending ?? null;
  if (split?.confirmed) {
    cf = factsAfterSplit(cf, split);
    asFiled = factsAfterSplit(asFiled, split);
  }
  let extracted = cf ? extractFinancials(cf, { fiscalYearEnd: cls.fiscalYearEnd, isFinancial: cls.isFinancial, latest10kFiled: cls.last10kFiled, ...spending }) : { periods: [], sharesOutstanding: null, balanceSheet: null };

  // Combine with predecessor companies' history (e.g. a new holding company).
  const fiscalYears = extracted.periods.filter((p) => p.type === "FY").length;
  const preds = await predecessorsFor(sec, listing.cik, sub, fiscalYears);
  if (preds.ciks.length) {
    const predFacts = [];
    const fetched = [];
    for (const pc of preds.ciks) {
      const pcf = (await toUsd(await getFacts(pc), FX)).cf;
      if (pcf) fetched.push({ cik: pc, cf: pcf });
    }
    if (preds.source === "manual") {
      predFacts.push(...fetched);
    } else {
      // Detected: keep the one cited company whose figures match the
      // successor's comparatives, and only its history before the successor filing.
      const pick = pickVerifiedPredecessor(cf, fetched, preds.since);
      if (pick.cik) {
        predFacts.push({ ...fetched.find((f) => f.cik === pick.cik), before: preds.since });
      } else {
        recordError("predecessor", listing.ticker, `successor filing of ${preds.since} cites CIK ${preds.ciks.join(", ")}; none (or more than one) matches this company's figures, so nothing was combined. Add a manual link in pipeline/predecessors.json if needed.`);
      }
    }
    preds.ciks = predFacts.map((p) => p.cik);
    if (!preds.ciks.length) preds.source = null;
    if (predFacts.length) {
      asFiled = await checkSplitYears(mergeCompanyFacts(asFiled || { cik: listing.cik, facts: {} }, predFacts), [listing.cik, ...preds.ciks]);
      cf = ownPeriodFacts(asFiled);
      extracted = extractFinancials(cf, { fiscalYearEnd: cls.fiscalYearEnd, isFinancial: cls.isFinancial, latest10kFiled: cls.last10kFiled, ...spending });
    }
  }

  // Every figure the date rules left out or changed, in the run's log.
  if (cf !== asFiled) {
    const read = (facts, dateGuard) => ({
      extracted: extractFinancials(facts, { fiscalYearEnd: cls.fiscalYearEnd, isFinancial: cls.isFinancial, latest10kFiled: cls.last10kFiled, ...spending, dateGuard }),
      publicFloat: latestPublicFloat(facts),
      moat: moatExtras(facts),
    });
    for (const line of guardLines(listing.ticker, guardedOut(read(asFiled, false), read(cf, true)))) log(line);
  }

  await debtFromLatestFiling(sec, listing, sub, extracted);
  // Every debt line of the latest balance sheet, and its cash, read from the
  // page itself (lib/market/statedDebt.js). Banks and insurers aren't valued
  // on debt.
  let stated = null;
  if (extracted.balanceSheet && !cls.isFinancial) {
    try {
      stated = await readStatedBalance(sec, listing.cik, sub, cf, extracted.balanceSheet.date);
    } catch (err) {
      recordError("balance sheet", listing.ticker, err);
    }
    const { changed, had, cashRead, ...kept } = applyStatedBalance(extracted, stated, cf);
    extracted.statedBalance = kept;
    if (changed) log(`${listing.ticker}: debt at ${kept.date} added up from the balance sheet: $${(extracted.balanceSheet.total_debt.value / 1e6).toFixed(1)}M (from tags: ${had === null ? "none" : `$${(had / 1e6).toFixed(1)}M`})`);
    // Marketable securities the tags miss, long-term ones included, without
    // stakes in other companies (lib/market/statedSecurities.js).
    try {
      const sec2 = await readSecurities(sec, listing.cik, extracted, stated, cf, { industry: cls.industry });
      if (sec2) log(`${listing.ticker}: marketable securities at ${kept.date}: short-term ${sec2.short === null ? "none" : `$${(sec2.short / 1e6).toFixed(1)}M`}, long-term ${sec2.long === null ? "none" : `$${(sec2.long / 1e6).toFixed(1)}M`} (${sec2.how.join(", ")})`);
    } catch (err) {
      recordError("marketable securities", listing.ticker, err);
    }
    if (cashRead) log(`${listing.ticker}: cash at ${kept.date} read from the balance sheet: $${(extracted.balanceSheet.cash.value / 1e6).toFixed(1)}M`);
  }
  // Outside owners of subsidiaries; for partnerships also the common units'
  // share of profit, preferred units, and partners' capital as equity (lib/market/partnerships.js).
  if (extracted.balanceSheet) {
    extracted.owners = owners(cf, stated, { name: sub.name, isFinancial: cls.isFinancial, industry: cls.industry, date: extracted.balanceSheet.date });
    const eq = extracted.owners?.equity;
    if (typeof eq === "number" && !extracted.balanceSheet.total_equity) {
      const f = stated.filing;
      extracted.balanceSheet.total_equity = { value: eq, tag: "PartnersCapital", accn: f?.accession, form: f?.form, filed: f?.filed };
    }
  }
  await financeLeasesCheck(sec, listing, sub, extracted, cf, cls.isFinancial);
  // A large acquisition in the last two years (lib/market/deals.js).
  if (cf && !cls.isFinancial) {
    try {
      extracted.deal = await readDeal(sec, listing.cik, sub, cf, extracted, isoDay(new Date()));
      if (extracted.deal) log(`${listing.ticker}: bought ${extracted.deal.name ?? "a large business"} on ${extracted.deal.date}, about ${(extracted.deal.added * 100).toFixed(0)}% of sales`);
    } catch (err) {
      recordError("acquisitions", listing.ticker, err);
    }
  }

  if (reitFfo && Array.isArray(extracted.profitInputs)) extracted.profitInputs = withReportedFfo(extracted.profitInputs, reitFfo);
  // A REIT's dividends on common shares only, where the stored figure also
  // holds preferred ones (lib/market/commonDividends.js).
  if (cls.industry === "REITs" && Array.isArray(extracted.profitInputs)) {
    extracted.profitInputs = withCommonDividends(extracted.profitInputs, cf, dividendPeriods(extracted.periods), { flow: reitFlow || [] });
  }

  // A business development company's supplemental and special dividends,
  // when its latest 10-K and 10-Q separate them from the regular dividend
  // (lib/market/supplementalDividends.js): the dividend rules judge the
  // regular part against net investment income.
  if (cls.industry === BDC_GROUP.industry && Array.isArray(extracted.profitInputs)) {
    try {
      extracted.profitInputs = withSupplementalShares(extracted.profitInputs, await supplementalPeriods(sec, listing.cik, sub));
    } catch (err) {
      recordError("supplemental dividends", listing.ticker, err);
    }
  }

  // No XBRL financial statements at all (royalty trusts, bond-only listings):
  // not an operating company we can value.
  if (!hasFinancialStatements(cf)) {
    return { excluded: { cik: listing.cik, ticker: listing.ticker, name: sub.name, reason: "no XBRL financial data (e.g. a royalty trust or bond-only listing)" } };
  }

  extracted.spinOff = spinOff;
  extracted.recast = recastInfo;
  extracted.currency = currency;
  if (extracted.splits?.length) log(`${listing.ticker}: share counts and per-share figures put on the latest basis across ${extracted.splits.map((x) => `a ${x.ratio >= 1 ? `${+x.ratio.toFixed(3)}-for-1 split` : `1-for-${+(1 / x.ratio).toFixed(3)} reverse split`} (between filings of ${x.before} and ${x.after})`).join(", ")}`);
  extracted.sharesOutstanding = await sharesForMarketCap(sec, listing, sub, extracted);
  if (split?.confirmed) {
    // The cover page's own classes are read after the facts were restated, so
    // they are still on the old basis; a count from the facts (where
    // `classes` is only how many there are) isn't.
    const s = extracted.sharesOutstanding;
    if (s) extracted.sharesOutstanding = { ...s, asOf: split.effective, ...(Array.isArray(s.classes) ? { value: s.value * split.ratio, classes: s.classes.map((x) => ({ ...x, shares: x.shares * split.ratio })) } : {}) };
    extracted.splitAfterFiling = { ratio: split.ratio, effective: split.effective, url: split.url };
    log(`${listing.ticker}: figures put on the basis of its ${splitText(split.ratio)} of ${split.effective} (${split.url})`);
  } else if (split) {
    extracted.splitUnconfirmed = { effective: split.effective, url: split.url };
    log(`${listing.ticker}: a split around ${split.effective} couldn't be confirmed (${split.url}); per-share results hidden`);
  }
  if (since?.announced) {
    const { ratio, effective, filed, url } = since.announced;
    extracted.splitAnnounced = { ratio, effective, filed, url };
    log(`${listing.ticker}: a split announced for ${effective} (${url}), read again then`);
  }
  if (since?.dividend) {
    const { cik, ...x } = since.dividend;
    extracted.shareDividend = x;
    log(`${listing.ticker}: new ${x.class ? `Class ${x.class} ` : ""}shares declared as a dividend, ${x.effective ? `paid ${x.effective}` : "no payment date yet"} (${x.url})`);
  }
  // What explains a share count that moved more than 10% since the 10-K cover.
  const nowShares = extracted.sharesOutstanding?.value, thenShares = extracted.sharesOutstanding10k?.value;
  if (cf && nowShares > 0 && thenShares > 0 && Math.abs(nowShares - thenShares) / Math.max(nowShares, thenShares) > 0.1) {
    extracted.shareChange = shareChange(cf, { yearEnd: extracted.periods.filter((p) => p.type === "FY").at(-1)?.end });
  }
  // Figures the Moat page needs beyond the financials table (small; the
  // company facts themselves aren't kept).
  const moat = cf ? moatExtras(cf) : null;
  const publicFloat = latestPublicFloat(cf);

  return {
    company: {
      ...listing, name: sub.name || listing.name, cls, extracted, publicFloat,
      predecessors: preds,
      fund: fundamentalsFrom(extracted, cls.isFinancial, cls.industry, listing.cik),
      status: filingStatus({ lastPeriodEnd: cls.lastPeriodEnd, fiscalYearEnd: cls.fiscalYearEnd }),
      filings: recentFilings(sub, REFRESH_FORMS).slice(0, 20),
      moatExtras: moat,
    },
  };
}

// Moat page numbers for companies that filed a new 10-K: recomputed now,
// and their filing evidence marked for a refresh the next time someone
// opens the page. Runs after prices so the cost of capital uses fresh metrics.
async function refreshMoat(store, companies, tenKs) {
  let n = 0;
  for (const c of companies) {
    const t = tenKs.get(c.cik);
    if (!t || !c.moatExtras) continue;
    try {
      await writeExcerpts(store.sb, c.cik, [{ source_key: EXTRAS_KEY(t.accession), kind: "moat", source: c.moatExtras }]);
      const { data: metrics } = await store.sb.from("company_metrics").select("*").eq("cik", c.cik).maybeSingle();
      const co = { cik: c.cik, sic: c.cls.sic, ticker: c.ticker, industry: c.cls.industry, sector: c.cls.sector, is_financial: c.cls.isFinancial };
      const numbers = computeNumbers(co, { fy: fyRowsFromPeriods(c.extracted.periods), extras: c.moatExtras, metrics, tenK: t });
      await saveNumbers(store.sb, co, numbers, { markStale: true });
      n++;
    } catch (err) {
      recordError("moat", c.ticker, err);
    }
  }
  return n;
}

async function saveCompanies(store, batch) {
  // Recent filings first (they include the report date), then the filing
  // behind each company's shares outstanding.
  await store.ensureFilings(batch.flatMap((c) => c.filings.map((f) => ({ ...f, cik: c.cik }))));
  const withShares = batch.filter((c) => c.extracted.sharesOutstanding);
  await store.ensureTags(withShares.map((c) => c.extracted.sharesOutstanding.tag));
  await store.ensureFilings(withShares.map((c) => {
    const s = c.extracted.sharesOutstanding;
    return { accession: s.accn, cik: s.cik ?? c.cik, form: s.form, filed: s.filed };
  }));

  await store.upsertCompanies(batch.map((c) => {
    const s = c.extracted.sharesOutstanding;
    return {
      cik: c.cik, ticker: c.ticker, name: c.name, exchange: c.exchange,
      sic: c.cls.sic, industry: c.cls.industry, sector: c.cls.sector,
      fiscal_year_end: c.cls.fiscalYearEnd, is_financial: c.cls.isFinancial,
      last_10k_filed: c.cls.last10kFiled, last_10q_filed: c.cls.last10qFiled, last_period_end: c.cls.lastPeriodEnd,
      next_filing_due: c.status.dueBy, filing_overdue: c.status.overdue,
      shares_outstanding: s?.value ?? null, shares_as_of: s?.asOf ?? null,
      shares_src: s ? store.filingId(s.accn) : null, shares_tag: s ? store.tagId(s.tag) : null,
      share_classes: s?.classes ?? null,
      ads_ratio: s?.adsRatio ?? null,
      shares_10k: c.extracted.sharesOutstanding10k?.value ?? null,
      shares_10k_as_of: c.extracted.sharesOutstanding10k?.asOf ?? null,
      shares_10k_accn: c.extracted.sharesOutstanding10k?.accn ?? null,
      public_float: c.publicFloat?.value ?? null, public_float_as_of: c.publicFloat?.asOf ?? null,
      predecessor_ciks: c.predecessors?.ciks.length ? c.predecessors.ciks : null,
      predecessor_source: c.predecessors?.source ?? null,
      updated_at: new Date().toISOString(),
    };
  }));
  await store.saveFinancials(batch.map((c) => ({ cik: c.cik, extracted: c.extracted })));
  await store.upsertMetrics(batch.map((c) => ({ cik: c.cik, ...c.fund, updated_at: new Date().toISOString() })));
}

async function refreshCompanies({ sec, store }, listings, getFacts, label) {
  const included = [];
  const excluded = [];
  const failed = []; // processing or saving failed: never removed
  let batch = [];
  const flush = async () => {
    if (!batch.length || !store) { batch = []; return; }
    for (const { company, err } of await saveEach(batch, (b) => saveCompanies(store, b))) {
      recordError("save", company.ticker, err);
      failed.push(company);
    }
    batch = [];
  };
  // A short list is searched company by company; only the weekly run needs
  // the search over every 8-K.
  if (listings.length <= 500) splitDocs ??= Promise.resolve({ docs: new Map(), missed: 0, byCompany: true });
  let i = 0;
  for (const listing of listings) {
    i++;
    try {
      const r = await processCompany(sec, listing, getFacts);
      if (r.excluded) { excluded.push(r.excluded); continue; }
      // A date still ahead of today is wrong: nothing of this company is
      // written, so its old rows stay, and the run says why.
      const ahead = futureDates(r.company, isoDay(new Date()));
      if (ahead.length) {
        recordError("future date", listing.ticker, `not saved, the old row is kept: ${ahead.join("; ")}`);
        failed.push(r.company);
        continue;
      }
      included.push(r.company);
      batch.push(r.company);
      if (batch.length >= 25) await flush();
    } catch (err) {
      recordError("company", listing.ticker, err);
      failed.push(listing);
    }
    if (i % 100 === 0) log(`${label}: ${i}/${listings.length} companies`);
  }
  await flush();
  log(`${label}: ${included.length} included, ${excluded.length} excluded`);
  return { included, excluded, failed };
}

// ── Prices, metrics, stats, flags ────────────────────────────────

// A share-class symbol of digits only is an exchange code outside the US
// (Hong Kong, Tokyo), which no US quote service has.
const isForeignListingCode = (symbol) => /^\d+$/.test(String(symbol || "").trim());

// Market cap and the checks around it for one company.
async function valueCompany(c, quote, { sec, store, getQuote }) {
  const adj = SHARE_ADJUSTMENTS.get(c.cik);
  let adsRatio = adj?.adsRatio ?? c.ads_ratio ?? null;
  const classes = c.share_classes?.length ? c.share_classes : null;

  const compute = async () => {
    if (classes) {
      const quotes = new Map([[normalizeSymbol(c.ticker), quote.price]]);
      // Classes not quoted on their own (priced at the primary listing by
      // marketCapFromClasses): the only class with a symbol is the company's
      // own traded class even when the cover page still shows an old ticker
      // (NTH Cycle's Class A as "KCAC", the SPAC's ticker); an all-digit
      // symbol is a listing outside the US (Zai Lab's Hong Kong "9688").
      const ownClass = classes.filter((cl) => cl.symbol).length === 1;
      for (const cl of classes) {
        if (!cl.symbol || normalizeSymbol(cl.symbol) === normalizeSymbol(c.ticker)) continue;
        if (ownClass || isForeignListingCode(cl.symbol)) continue;
        const p = await getQuote(cl.symbol);
        if (p) quotes.set(normalizeSymbol(cl.symbol), p);
      }
      return marketCapFromClasses({ classes, primaryTicker: c.ticker, quotes, conversions: adj?.conversions, adsRatio });
    }
    return { marketCap: c.shares_outstanding > 0 ? (quote.price * c.shares_outstanding) / (adsRatio || 1) : null, detail: null };
  };

  let { marketCap, detail } = await compute();
  // Far above the public float: the count doesn't match the traded security,
  // usually ordinary shares behind ADSs. The cover page states the ratio.
  if (shareCountMismatch(marketCap, c.public_float) && !adsRatio && sec) {
    try {
      const cover = await coverPage(sec, c.cik);
      if (cover?.adsRatio) {
        adsRatio = cover.adsRatio;
        c.ads_ratio = adsRatio;
        if (store) await store.sb.from("companies").update({ ads_ratio: adsRatio }).eq("cik", c.cik);
        ({ marketCap, detail } = await compute());
      }
    } catch (err) {
      recordError("cover page", c.ticker, err);
    }
  }
  const warning = shareCountMismatch(marketCap, c.public_float)
    ? `market cap is over ${MAX_MARKET_CAP_TO_FLOAT}x the latest public float; check the share count (ADS ratio, reverse split) or the float`
    : null;
  return { marketCap, detail, adsRatio, multiClass: (classes?.length ?? 0) > 1, warning };
}

async function refreshPrices({ finnhub, store, sec }, companies, { fetchQuotes = true } = {}) {
  // companies: [{ cik, ticker, is_financial, shares_outstanding, share_classes, ads_ratio, public_float, fund }]
  let stored = new Map();
  if (store && !fetchQuotes) {
    stored = new Map((await store.readAll("prices", "cik, price, price_time")).map((p) => [p.cik, p]));
  }
  // Prices of other listed share classes (GOOG next to GOOGL, BRK-A next to BRK-B).
  const classQuotes = new Map();
  const getQuote = async (symbol) => {
    const key = normalizeSymbol(symbol);
    if (classQuotes.has(key)) return classQuotes.get(key);
    let p = null;
    if (finnhub) {
      // "BFA" as written on the cover page, then "BF-A" (Finnhub's BF.A).
      for (const candidate of symbolCandidates(key)) {
        try {
          p = (await finnhub.quote(candidate))?.price ?? null;
        } catch (err) {
          recordError("price", candidate, err);
        }
        if (p) break;
      }
      if (!p) recordError("price", key, `no price from Finnhub for this share class (tried ${symbolCandidates(key).join(", ")})`);
    }
    classQuotes.set(key, p);
    return p;
  };

  const prices = [];
  const metrics = [];
  let n = 0;
  for (const c of companies) {
    n++;
    let quote = null;
    if (fetchQuotes) {
      try {
        quote = await finnhub.quote(c.ticker);
        if (!quote) recordError("price", c.ticker, "no price from Finnhub");
      } catch (err) {
        recordError("price", c.ticker, err);
      }
    } else {
      const p = stored.get(c.cik);
      quote = p ? { price: p.price, time: p.price_time } : null;
      // A company added by this run has no stored price yet: quoted now,
      // so it doesn't wait for the next nightly run (NACB, TLWR and AASE,
      // added by the weekly run of 2026-12-20, had none for two days).
      if (!quote && finnhub) {
        try {
          quote = await finnhub.quote(c.ticker);
          if (!quote) recordError("price", c.ticker, "no price from Finnhub");
        } catch (err) {
          recordError("price", c.ticker, err);
        }
        if (quote) prices.push({ cik: c.cik, price: quote.price, price_time: quote.time, fetched_at: new Date().toISOString(), is_stale: isPriceStale(quote.time) });
      }
    }
    if (quote && fetchQuotes) {
      prices.push({ cik: c.cik, price: quote.price, price_time: quote.time, fetched_at: new Date().toISOString(), is_stale: isPriceStale(quote.time) });
    }
    const v = quote ? await valueCompany(c, quote, { sec, store, getQuote }) : {};
    const pm = priceMetrics(c.fund, {
      price: quote?.price ?? null, sharesOutstanding: c.shares_outstanding, marketCap: v.marketCap,
      adsRatio: v.adsRatio, multiClass: v.multiClass, warning: v.warning, isFinancial: c.is_financial,
    });
    metrics.push({
      cik: c.cik, price: quote?.price ?? null, price_time: quote?.time ?? null, ...pm,
      market_cap_detail: v.detail?.length ? v.detail : null, updated_at: new Date().toISOString(),
    });
    c.quote = quote;
    c.priceMetrics = pm;
    if (store && (metrics.length >= 100 || n === companies.length)) {
      try {
        if (prices.length) await store.upsertPrices(prices.splice(0));
        await store.upsertMetrics(metrics.splice(0));
      } catch (err) {
        recordError("save prices", null, err);
      }
    }
    if (fetchQuotes && n % 250 === 0) log(`prices: ${n}/${companies.length}`);
  }
}

// Hidden companies (lib/market/held.js) aren't priced or counted.
async function companiesForPricing(store, held) {
  const [companies, metrics] = await Promise.all([
    store.readAll("companies", "cik, ticker, is_financial, shares_outstanding, share_classes, ads_ratio, public_float, industry, sector, fiscal_year_end, last_period_end, filing_overdue"),
    store.readAll("company_metrics", "*"),
  ]);
  const byCik = new Map(metrics.map((m) => [m.cik, m]));
  return companies.filter((c) => !held.has(c.cik)).map((c) => ({ ...c, fund: byCik.get(c.cik) || {} }));
}

function statsRows(companies) {
  return computeGroupStats(companies.map((c) => {
    const group = applySectorOverride(SECTOR_OVERRIDES, c.cik, { industry: c.industry ?? c.cls?.industry, sector: c.sector ?? c.cls?.sector });
    const fund = c.fund || {};
    const fcfMargin = Number.isFinite(fund.fcf_ttm) && fund.revenue_ttm > 0 ? fund.fcf_ttm / fund.revenue_ttm : null;
    return { ...fund, ...(c.priceMetrics || {}), roe_5y: fund.traits?.roeAvg5 ?? null, fcf_margin: fcfMargin, industry: group.industry, sector: group.sector };
  }));
}

// Writes sector overrides to companies already in the database, so they take
// effect without waiting for each company's next refresh.
async function syncSectorOverrides(store, companies) {
  let changed = 0;
  for (const c of companies) {
    const o = SECTOR_OVERRIDES.get(c.cik);
    if (!o || (o.industry === c.industry && o.sector === c.sector)) continue;
    const { error } = await store.sb.from("companies").update({ industry: o.industry, sector: o.sector }).eq("cik", c.cik);
    if (error) recordError("sector override", c.ticker, error);
    else { c.industry = o.industry; c.sector = o.sector; changed++; }
  }
  return changed;
}

async function updateOverdueFlags(store, companies) {
  let changed = 0;
  for (const c of companies) {
    const s = filingStatus({ lastPeriodEnd: c.last_period_end, fiscalYearEnd: c.fiscal_year_end });
    if (s.overdue !== c.filing_overdue) {
      const { error } = await store.sb.from("companies").update({ filing_overdue: s.overdue, next_filing_due: s.dueBy }).eq("cik", c.cik);
      if (error) recordError("flags", c.ticker, error);
      else changed++;
    }
  }
  return changed;
}

// ── Modes ────────────────────────────────────────────────────────

async function runSample() {
  const { sec, finnhub, store } = clients();
  const wanted = (opts.tickers ? opts.tickers.split(",") : SAMPLE_TICKERS).map((t) => t.trim().toUpperCase());
  const runId = store ? await store.startRun("sample", { tickers: wanted }) : null;

  log(`Sample run on ${wanted.length} tickers${dryRun ? " (dry run: nothing is written to Supabase)" : ""}`);
  const rows = parseTickersExchange(await sec.tickersExchange());
  const listings = pickListings(rows);
  const byTicker = new Map([...listings.values()].map((l) => [l.ticker, l]));
  const notListed = [];
  const chosen = [];
  for (const t of wanted) {
    if (byTicker.has(t)) { chosen.push(byTicker.get(t)); continue; }
    const raw = rows.find((r) => r.ticker === t);
    notListed.push({ ticker: t, reason: raw ? `listed on ${raw.exchange || "no exchange"}, not NYSE/Nasdaq/TXSE (or not its primary ticker)` : "not in the SEC ticker list" });
  }

  const { included, excluded } = await refreshCompanies({ sec, store }, chosen, (cik) => sec.companyFacts(cik), "sample");
  for (const c of included) {
    c.shares_outstanding = c.extracted.sharesOutstanding?.value ?? null;
    c.share_classes = c.extracted.sharesOutstanding?.classes ?? null;
    c.ads_ratio = c.extracted.sharesOutstanding?.adsRatio ?? null;
    c.public_float = c.publicFloat?.value ?? null;
    c.is_financial = c.cls.isFinancial;
  }
  log("Fetching prices…");
  await refreshPrices({ finnhub, store, sec }, included);
  const stats = statsRows(included);
  if (store) await store.replaceSectorStats(stats);

  console.log("\nExcluded:");
  for (const e of [...excluded, ...notListed]) console.log(`  ${e.ticker.padEnd(6)} ${e.reason}`);

  if (store) {
    await store.finishRun(runId, finalStatus(included.length));
    // Read back from Supabase, so the check covers what was actually stored.
    await runSpotCheck(SPOT_CHECK);
  } else {
    printSpotCheck(SPOT_CHECK.map((t) => included.find((c) => c.ticker === t)).filter(Boolean).map(spotFromMemory));
  }
  printCoverage(included);
  console.log("\nStorage estimate for the full universe:");
  printEstimate(estimateStorage({ companies: 5500, sample: included }));
}

// Re-reads SEC data for the named companies only (financials, balance
// sheet, cover page) and saves it. No prices, no sector statistics, nothing
// removed: safe to run on the live database for a few companies after an
// extraction fix. Peer statistics pick the new figures up on the next nightly run.
async function runRefresh() {
  if (!opts.tickers) throw new Error("refresh needs --tickers A,B");
  const { sec, store } = clients({ needFinnhub: false });
  const wanted = opts.tickers.split(",").map((t) => t.trim().toUpperCase());
  const held = await readHeld(store.sb);
  const known = (await store.readAll("companies", "cik, ticker, name, exchange, share_classes", (q) => q.in("ticker", wanted))).filter((c) => !held.has(c.cik));
  const missing = wanted.filter((t) => !known.some((c) => c.ticker === t));
  if (missing.length) log(`Not in the database, or hidden (skipped): ${missing.join(", ")}`);
  const runId = await store.startRun("refresh", { tickers: wanted });
  await loadStoredSplits(store);
  const { included } = await refreshCompanies({ sec, store }, known, (cik) => sec.companyFacts(cik), "refresh");
  await store.finishRun(runId, { ...finalStatus(included.length), details: { tickers: wanted, splitSkipped } });
}

async function runNightly() {
  const { sec, finnhub, store } = clients();
  const runId = await store.startRun("nightly");
  const today = isoDay(new Date());
  // Every daily index after the last date fully processed, up to yesterday.
  const prevThrough = opts.since ? isoAdd(opts.since, -1) : await store.lastIndexProcessedThrough();
  const dates = indexDatesToCheck(prevThrough, today);
  log(`Nightly run: SEC daily index for ${dates.join(", ") || "(none due)"}`);

  // Hidden companies aren't read; the weekly run looks whether they're back.
  const held = await readHeld(store.sb);
  const universe = (await store.readAll("companies", "cik, ticker, name, exchange, share_classes")).filter((c) => !held.has(c.cik));
  const byCik = new Map(universe.map((c) => [c.cik, c]));
  const changed = new Map();
  const newFilings = [];
  const indexResults = [];
  for (const date of dates) {
    try {
      const text = await sec.dailyIndex(date);
      indexResults.push({ date, found: !!text });
      const rows = parseDailyIndex(text);
      for (const r of rows) {
        if (!REFRESH_FORMS.has(r.form) || !byCik.has(r.cik)) continue;
        changed.set(r.cik, byCik.get(r.cik));
        if (r.accession) newFilings.push({ accession: r.accession, cik: r.cik, form: r.form, filed: r.filed });
      }
    } catch (err) {
      // The SEC answers 403 for an index that isn't published yet.
      if (err instanceof HttpError && err.status === 403) indexResults.push({ date, found: false });
      else { recordError("daily index", date, err); break; }
    }
  }
  const processedThrough = advanceProcessedThrough(prevThrough, indexResults, today);
  const pending = indexResults.filter((r) => !r.found && r.date > (processedThrough ?? "")).map((r) => r.date);
  if (pending.length) log(`Not published yet, retried next run: ${pending.join(", ")}`);
  await store.ensureFilings(newFilings);
  const filers = changed.size;
  const again = splitsToRecheck(await loadStoredSplits(store), today);
  const skippedBefore = new Set(await store.lastSplitSkipped());
  for (const c of universe) if (again.has(c.cik) || skippedBefore.has(c.ticker)) changed.set(c.cik, c);
  log(`${filers} companies filed a 10-K, 10-Q or 8-K; ${changed.size - filers} more read again for a split`);

  const { included } = await refreshCompanies({ sec, store }, [...changed.values()], (cik) => sec.companyFacts(cik), "refresh");

  log("Refreshing prices for every company…");
  const all = await companiesForPricing(store, held);
  await refreshPrices({ finnhub, store, sec }, all);
  await syncSectorOverrides(store, all);
  await store.replaceSectorStats(statsRows(all));
  const flagged = await updateOverdueFlags(store, all);
  const tenKs = new Map(newFilings.filter((f) => f.form === "10-K" || f.form === "10-K/A").map((f) => [f.cik, f]));
  const moatRefreshed = await refreshMoat(store, included, tenKs);
  if (moatRefreshed) log(`Moat numbers refreshed for ${moatRefreshed} companies with a new 10-K`);

  await store.finishRun(runId, {
    ...finalStatus(included.length),
    details: { dates, processedThrough, pending, filers, splitSkipped, priced: all.length, overdueFlagsChanged: flagged, moatRefreshed },
  });
}

async function runWeekly() {
  const { sec, finnhub, store } = clients();
  if (dryRun && !opts.every && !opts.limit) throw new Error("A weekly dry run needs --every N or --limit N.");
  const runId = store ? await store.startRun("weekly") : null;
  const zip = join(tmpdir(), `companyfacts-${Date.now()}.zip`);
  try {
    const listings = [...pickListings(parseTickersExchange(await sec.tickersExchange())).values()];
    const every = dryRun && opts.every ? Math.max(1, Number(opts.every)) : 1;
    const limited = (opts.limit ? listings.slice(0, Number(opts.limit)) : listings).filter((_, i) => i % every === 0);
    log(`Weekly run: ${limited.length} NYSE/Nasdaq/TXSE listings. Downloading SEC bulk companyfacts…`);
    await downloadBulkCompanyFacts(sec, zip);
    log("Download complete.");

    const existing = store ? await store.readAll("companies", "cik, ticker") : [];
    let held = store ? await readHeld(store.sb) : new Set();
    const full = store && !opts.limit && listings.length > 1000;
    if (full) await releaseTickers(store.sb, { existing, listed: listings, held, onError: (error) => recordError("free ticker", null, error) });
    if (store) await loadStoredSplits(store);
    const started = Date.now();
    const { included, excluded, failed } = await refreshCompanies({ sec, store }, limited, async (cik) => readCompanyFactsFromZip(zip, cik), "weekly");
    if (!store) {
      const each = (Date.now() - started) / limited.length / 1000;
      log(`Dry run, nothing written: ${limited.length} listings at ${each.toFixed(2)} s each. All ${listings.length} would take about ${Math.round((each * listings.length) / 60)} minutes after the download.`);
      return;
    }
    let changes = null;

    // Hide companies that left the universe (delisted, now foreign, etc.) and
    // show again those that are back, but only after a healthy full run.
    // Nothing is deleted (lib/market/held.js).
    if (!opts.limit && included.length > 1000) {
      changes = universeChanges({ existing, included, excluded, failed, listed: listings, heldBefore: held });
      let applied;
      try {
        applied = await applyLeaving(store.sb, { changes, included, failed, held, today: isoDay(new Date()), onError: (error) => recordError("hide companies", null, error) });
      } catch (err) {
        if (err instanceof TooManyLeaving) {
          recordError("hide companies", null, err);
          await store.finishRun(runId, { ...finalStatus(included.length), status: "failed" });
        }
        throw err;
      }
      held = applied.held;
      log(`Hid ${applied.left.length} companies no longer in the universe.`);
      for (const c of applied.left) log(`  hidden ${c.ticker}: ${c.reason}`);
      if (applied.returned.length) log(`Back: ${applied.returned.map((c) => c.ticker).join(", ")}`);
      changes = { ...changes, removed: applied.left, returned: applied.returned };
      log(`Added ${changes.added.length}: ${changes.added.map((c) => c.ticker).join(", ") || "none"}`);
      if (changes.kept.length) log(`Kept with older figures (failed this time): ${changes.kept.map((c) => c.ticker).join(", ")}`);
    }

    const all = await companiesForPricing(store, held);
    // Stored prices; only other share classes are quoted.
    await refreshPrices({ finnhub, store, sec }, all, { fetchQuotes: false });
    await syncSectorOverrides(store, all);
    await store.replaceSectorStats(statsRows(all));
    const flagged = await updateOverdueFlags(store, all);
    await store.finishRun(runId, { ...finalStatus(included.length - new Set(failed.map((c) => c.cik)).size), details: { listings: limited.length, overdueFlagsChanged: flagged, splitSkipped, added: changes?.added ?? [], removed: changes?.removed ?? [], returned: changes?.returned ?? [], failed: failed.map((c) => c.ticker) } });
  } finally {
    rmSync(zip, { force: true });
  }
}

// Scans the whole universe for reorganizations: companies with a successor
// filing (8-K12B, 8-K12G3, 8-K15D5) since 2013, whether a predecessor was
// identified, and whether combining adds fiscal years of history.
async function runPredecessorScan() {
  const { sec } = clients({ needStore: false, needFinnhub: false });
  const listings = [...pickListings(parseTickersExchange(await sec.tickersExchange())).values()];
  let list = opts.limit ? listings.slice(0, Number(opts.limit)) : listings;
  if (opts.ciks) {
    const only = new Set(opts.ciks.split(",").map(Number));
    list = list.filter((l) => only.has(l.cik));
  }
  log(`Scanning ${list.length} NYSE/Nasdaq/TXSE listings for successor filings…`);
  let included = 0;
  const results = [];
  let i = 0;
  for (const l of list) {
    i++;
    if (i % 250 === 0) log(`  ${i}/${list.length}`);
    try {
      const sub = await sec.submissions(l.cik);
      if (!sub || !classifySubmission(sub).include) continue;
      included++;
      const manual = MANUAL_LINKS.get(l.cik);
      const d = await detectPredecessor(sec, l.cik, sub);
      if (d.status === "none" && !d.evidence && !manual) continue;
      const cited = manual ? manual.predecessorCiks : d.evidence?.predecessors?.map((p) => p.cik) || [];
      const row = { ticker: l.ticker, cik: l.cik, status: manual ? "manual" : d.status, predCiks: [], cited, evidence: d.evidence, fyAlone: null, fyCombined: null, names: "", check: "" };
      if (cited.length) {
        const own = await sec.companyFacts(l.cik);
        const fetched = [];
        for (const pc of cited) {
          const pcf = await sec.companyFacts(pc);
          if (pcf) fetched.push({ cik: pc, cf: pcf });
        }
        let preds = [];
        if (manual) {
          preds = fetched;
        } else {
          const pick = pickVerifiedPredecessor(own, fetched, d.evidence?.filed);
          row.check = pick.results.map((r) => `${r.cik}: ${r.matches}/${r.overlaps}`).join("; ");
          if (pick.cik) {
            preds = [{ ...fetched.find((f) => f.cik === pick.cik), before: d.evidence.filed }];
            row.status = "verified";
          } else {
            row.status = "not verified";
          }
        }
        row.predCiks = preds.map((p) => p.cik);
        row.names = preds.map((p) => p.cf.entityName).join(", ");
        const count = (cf) => extractFinancials(cf).periods.filter((p) => p.type === "FY").length;
        row.fyAlone = own ? count(own) : 0;
        row.fyCombined = preds.length ? count(mergeCompanyFacts(own || { cik: l.cik, facts: {} }, preds)) : row.fyAlone;
      }
      results.push(row);
    } catch (err) {
      recordError("scan", l.ticker, err);
    }
  }

  const linked = results.filter((r) => r.predCiks.length);
  const affected = linked.filter((r) => r.fyCombined > r.fyAlone);
  const rows = [["Ticker", "CIK", "Status", "Linked", "Predecessor name", "Matching periods (cited CIK: matched/overlapping)", "Successor filing", "FYs alone → combined"]];
  for (const r of results.sort((a, b) => a.ticker.localeCompare(b.ticker))) {
    const ev = r.evidence;
    rows.push([
      r.ticker, r.cik, r.status, r.predCiks.join(", "), (r.names || "").slice(0, 34), r.check.slice(0, 60),
      ev?.accession ? `${ev.form} ${ev.filed} ${ev.accession}` : ev?.filings ? `${ev.filings.length} filing(s), no predecessor file number` : "",
      r.fyAlone == null ? "" : `${r.fyAlone} → ${r.fyCombined}`,
    ]);
  }
  console.log("");
  printTable(rows, -1);
  console.log(`\nCompanies in the universe: ${included}`);
  console.log(`With a successor filing since 2013 (or a manual link): ${results.length}`);
  console.log(`  predecessor linked: ${linked.length} (${linked.filter((r) => r.status === "manual").length} manual, ${linked.filter((r) => r.status === "verified").length} detected and verified)`);
  console.log(`  cited companies, but none matched the successor's figures: ${results.filter((r) => r.status === "not verified").length}`);
  console.log(`  no other company cited: ${results.filter((r) => r.status === "none").length}`);
  console.log(`Companies whose history gains fiscal years from a predecessor: ${affected.length}`);
}

async function runEstimate() {
  const { sec } = clients({ needStore: false, needFinnhub: false });
  const listings = pickListings(parseTickersExchange(await sec.tickersExchange()));
  console.log(`NYSE + Nasdaq companies in the SEC ticker list: ${listings.size} (before excluding foreign filers, funds and SPACs)`);
  printEstimate(estimateStorage({ companies: listings.size }));
}

async function runSpotCheck(forTickers) {
  const store = createStore({ url: process.env.NEXT_PUBLIC_SUPABASE_URL, secretKey: process.env.SUPABASE_SECRET_KEY });
  const tickers = Array.isArray(forTickers)
    ? forTickers
    : opts.tickers ? opts.tickers.split(",").map((t) => t.trim().toUpperCase()) : SPOT_CHECK;
  const companies = await store.readAll("companies", "cik, ticker, name, shares_outstanding, shares_as_of, shares_src, predecessor_ciks", (q) => q.in("ticker", tickers));
  const out = [];
  for (const c of companies) {
    const fin = await store.readAll("financials", "*", (q) => q.eq("cik", c.cik));
    const [price] = await store.readAll("prices", "price, price_time", (q) => q.eq("cik", c.cik));
    const [m] = await store.readAll("company_metrics", "*", (q) => q.eq("cik", c.cik));
    const ids = new Set([c.shares_src].filter(Boolean));
    const tagIds = new Set();
    for (const r of fin) for (const k of Object.keys(r)) {
      if (k.endsWith("_src") && r[k]) ids.add(r[k]);
      if (k.endsWith("_tag") && r[k]) tagIds.add(r[k]);
    }
    const filings = new Map((await store.readAll("filings", "id, accession, form, filed, cik", (q) => q.in("id", [...ids]))).map((f) => [f.id, f]));
    const tags = new Map((await store.readAll("xbrl_tags", "id, name", (q) => q.in("id", [...tagIds]))).map((t) => [t.id, t.name]));
    const value = (r, k) => {
      if (!r || r[k] == null) return null;
      const f = filings.get(r[`${k}_src`]);
      const d = r.derived?.[k];
      return {
        value: r[k], tag: tags.get(r[`${k}_tag`]), accn: f?.accession, form: f?.form, filed: f?.filed, cik: f?.cik,
        derived: d ? d.how ?? d : null,
        inputs: d?.inputs?.map(([accn, v, start, end]) => ({ accn, value: v, start, end })),
      };
    };
    const sorted = fin.slice().sort((x, y) => x.period_end.localeCompare(y.period_end));
    const fy = sorted.filter((r) => r.period_type === "FY").pop();
    const ttm = sorted.find((r) => r.period_type === "TTM");
    const bsRow = sorted.find((r) => r.period_end === m?.balance_sheet_date && r.period_type !== "TTM") || sorted.find((r) => r.period_end === m?.balance_sheet_date);
    const quarters = sorted.filter((r) => r.period_type === "Q" && ttm && r.period_end <= ttm.period_end);
    const epsTtm = value(ttm, "eps_diluted");
    if (epsTtm?.derived === "sum of the last 4 quarters") {
      epsTtm.parts = quarters.slice(-4).map((q) => ({ end: q.period_end, ...value(q, "eps_diluted") }));
    }
    const sf = filings.get(c.shares_src);
    out.push({
      ticker: c.ticker,
      predecessors: c.predecessor_ciks || [],
      fy: fy && { end: fy.period_end, revenue: value(fy, "revenue"), net_income: value(fy, "net_income"), eps_diluted: value(fy, "eps_diluted") },
      bs: m?.balance_sheet_date ? { date: m.balance_sheet_date, cash: value(bsRow, "cash"), total_debt: value(bsRow, "total_debt") } : null,
      shares: c.shares_outstanding != null ? { value: c.shares_outstanding, asOf: c.shares_as_of, accn: sf?.accession, form: sf?.form, filed: sf?.filed } : null,
      quote: price ? { price: price.price, time: price.price_time } : null,
      ttmEnd: ttm?.period_end ?? null,
      eps: epsTtm,
      pm: m || {},
      fund: m || {},
    });
  }
  printSpotCheck(out.sort((a, b) => tickers.indexOf(a.ticker) - tickers.indexOf(b.ticker)));
}

// The same shape as runSpotCheck() builds, from an in-memory company.
function spotFromMemory(c) {
  const fyRow = c.extracted.periods.filter((p) => p.type === "FY").pop();
  const ttm = c.extracted.periods.find((p) => p.type === "TTM");
  const bs = c.extracted.balanceSheet;
  return {
    ticker: c.ticker,
    predecessors: c.predecessors?.ciks || [],
    fy: fyRow && { end: fyRow.end, revenue: fyRow.values.revenue, net_income: fyRow.values.net_income, eps_diluted: fyRow.values.eps_diluted },
    bs: bs && { date: bs.date, cash: bs.cash, total_debt: bs.total_debt },
    shares: c.extracted.sharesOutstanding,
    quote: c.quote,
    ttmEnd: ttm?.end ?? null,
    eps: ttm?.values.eps_diluted ?? null,
    pm: c.priceMetrics || {},
    fund: c.fund,
  };
}

// ── Output ───────────────────────────────────────────────────────

const fmtNum = (v, digits = 0) => (v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const EPS_BREAKDOWN = ["JPM", "LWAY"];

function printTable(rows, numericCol = 2) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  rows.forEach((r, ri) => {
    console.log(r.map((cell, i) => (i === numericCol ? String(cell).padStart(widths[i]) : String(cell).padEnd(widths[i]))).join("  ").trimEnd());
    if (ri === 0) console.log(widths.map((w) => "─".repeat(w)).join("  "));
  });
}

function printSpotCheck(companies) {
  console.log("\nSpot check. Revenue, net income and EPS: latest fiscal year. Cash, debt, shares and every valuation");
  console.log("figure: the most recent balance sheet and cover page; the \"As of\" column shows which date was used.");
  const rows = [["Ticker", "Item", "Value", "As of", "Form", "Filed", "Accession", "Source"]];
  const src = (v) => (v ? [v.form ?? "", v.filed ?? "", v.accn ?? "", `${v.tag ?? ""}${v.derived ? ` (${v.derived})` : ""}${v.cik ? ` [CIK ${v.cik}]` : ""}`] : ["", "", "", ""]);
  for (const c of companies) {
    const fy = c.fy || {};
    for (const [label, key, digits] of [["Revenue (FY)", "revenue", 0], ["Net income (FY)", "net_income", 0], ["Diluted EPS (FY)", "eps_diluted", 2]]) {
      const v = fy[key];
      rows.push([c.ticker, label, v ? fmtNum(v.value, digits) : "missing", fy.end ?? "—", ...src(v)]);
    }
    for (const [label, key] of [["Cash", "cash"], ["Total debt", "total_debt"]]) {
      const v = c.bs?.[key];
      rows.push([c.ticker, label, v ? fmtNum(v.value) : "missing", c.bs ? `${c.bs.date} (balance sheet)` : "—", ...src(v)]);
    }
    rows.push([c.ticker, "Shares outstanding", c.shares ? fmtNum(c.shares.value) : "missing", c.shares ? `${c.shares.asOf} (cover page)` : "—", ...src(c.shares && { ...c.shares, tag: c.shares.tag ?? "shares outstanding" })]);
    rows.push([c.ticker, "Price", c.quote ? fmtNum(c.quote.price, 2) : "missing", c.quote ? `${c.quote.time.slice(0, 16).replace("T", " ")} UTC` : "—", "Finnhub", "", "", ""]);
    rows.push([c.ticker, "Market cap", fmtNum(c.pm.market_cap), c.shares ? `shares ${c.shares.asOf}` : "—", "", "", "", "price × shares outstanding"]);
    rows.push([c.ticker, "Enterprise value", c.pm.enterprise_value != null ? fmtNum(c.pm.enterprise_value) : "n/a", c.bs ? `${c.bs.date} (balance sheet)` : "—", "", "", "", "market cap + total debt − cash"]);
    rows.push([c.ticker, "P/E (TTM)", c.pm.pe != null ? fmtNum(c.pm.pe, 1) : "n/a", c.ttmEnd ?? "—", ...src(c.eps && { ...c.eps, tag: `price ÷ TTM EPS ${fmtNum(c.eps.value, 2)}` })]);
    rows.push([c.ticker, "EV/EBITDA (TTM)", c.pm.ev_ebitda != null ? fmtNum(c.pm.ev_ebitda, 1) : "n/a", c.bs ? `EV ${c.bs.date}` : "—", "", "", "", c.fund?.ebitda_ttm != null ? `EBITDA ${fmtNum(c.fund.ebitda_ttm)} to ${c.ttmEnd}` : ""]);
    rows.push([c.ticker, "EV/Sales (TTM)", c.pm.ev_sales != null ? fmtNum(c.pm.ev_sales, 2) : "n/a", c.bs ? `EV ${c.bs.date}` : "—", "", "", "", c.fund?.revenue_ttm != null ? `revenue ${fmtNum(c.fund.revenue_ttm)} to ${c.ttmEnd}` : ""]);
    if (c.predecessors?.length) rows.push([c.ticker, "Predecessors", c.predecessors.join(", "), "", "", "", "", "history combined"]);
  }
  printTable(rows);

  for (const c of companies.filter((x) => EPS_BREAKDOWN.includes(x.ticker))) {
    console.log(`\n${c.ticker}: trailing diluted EPS behind the P/E (${c.eps?.derived ?? "reported"})`);
    if (!c.eps) { console.log("  no TTM EPS"); continue; }
    const parts = c.eps.parts || [{ end: c.ttmEnd, ...c.eps }];
    const er = [["Quarter end", "Diluted EPS", "Form", "Filed", "Accession", "How"]];
    for (const p of parts) {
      er.push([p.end, fmtNum(p.value, 2), p.form ?? "", p.filed ?? "", p.accn ?? "", p.derived ?? "reported"]);
      // A derived quarter: show each input so it can be checked in its filing.
      for (const inp of p.inputs || []) {
        const months = inp.start ? Math.round((Date.parse(inp.end) - Date.parse(inp.start)) / 86400000 / 30.4) : null;
        er.push([`  ${months ? `${months}M to ` : ""}${inp.end}`, fmtNum(inp.value, 2), inp.form ?? "", inp.filed ?? "", inp.accn ?? "", "input"]);
      }
    }
    er.push(["TTM", fmtNum(c.eps.value, 2), "", "", "", c.quote && c.pm.pe != null ? `P/E = ${fmtNum(c.quote.price, 2)} ÷ ${fmtNum(c.eps.value, 2)} = ${fmtNum(c.pm.pe, 1)}` : ""]);
    printTable(er, 1);
  }
}

function printCoverage(companies) {
  console.log("\nCoverage (latest fiscal year; — = not reported, stored as missing)");
  const keys = ["revenue", "gross_profit", "operating_income", "net_income", "eps_diluted", "d_and_a", "capex", "operating_cash_flow", "cash", "total_debt", "total_equity", "total_assets", "shares_diluted", "interest_expense", "income_tax"];
  console.log(`${"Ticker".padEnd(7)} FYs Qs  ${keys.map((k) => k.slice(0, 4).padEnd(4)).join(" ")}  sector / industry`);
  for (const c of companies) {
    const fys = c.extracted.periods.filter((p) => p.type === "FY");
    const qs = c.extracted.periods.filter((p) => p.type === "Q");
    const fy = fys[fys.length - 1];
    const cells = keys.map((k) => (fy?.values[k] ? " ✓  " : " —  "));
    console.log(`${c.ticker.padEnd(7)} ${String(fys.length).padStart(3)} ${String(qs.length).padStart(2)}  ${cells.join(" ")}  ${c.cls.sector} / ${c.cls.industry}${c.cls.isFinancial ? " (financial)" : ""}`);
  }
}

function printEstimate(e) {
  for (const [table, mb] of Object.entries(e.byTable)) console.log(`  ${table.padEnd(16)} ${mb.toFixed(1).padStart(7)} MB`);
  console.log(`  ${"total".padEnd(16)} ${e.totalMb.toFixed(1).padStart(7)} MB  (free plan limit: 500 MB)`);
}

function finalStatus(updated) {
  // One error for the whole run, not one per company.
  if (splitSkipped.length) recordError("splits", null, `The SEC search failed for ${splitSkipped.length} companies: new splits there weren't checked. The next nightly run reads them again.`);
  return { status: errors.length ? "partial" : "succeeded", companiesUpdated: updated, errors, details: {} };
}

function isoDay(d, offset = 0) {
  return new Date(d.getTime() + offset * 86400000).toISOString().slice(0, 10);
}

function isoAdd(iso, days) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

// ── Main ─────────────────────────────────────────────────────────

const MODES = {
  sample: runSample, nightly: runNightly, weekly: runWeekly, estimate: runEstimate, spotcheck: runSpotCheck, refresh: runRefresh,
  predecessors: runPredecessorScan,
};

if (!MODES[mode]) {
  console.error(`Usage: node pipeline/run.mjs <${Object.keys(MODES).join("|")}> [--tickers A,B] [--dry-run] [--limit N] [--since YYYY-MM-DD]`);
  process.exit(2);
}

try {
  await MODES[mode]();
  log(`Done. ${errors.length} error(s).`);
  process.exit(0);
} catch (err) {
  console.error(`Pipeline failed: ${err?.message || err}`);
  process.exit(1);
}
