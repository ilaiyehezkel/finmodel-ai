// The company universe: US-listed (NYSE or Nasdaq) companies that file 10-K
// and 10-Q reports with the SEC.
//
// Excluded: OTC and other exchanges, foreign private issuers (whose latest
// annual report is a 20-F or 40-F), ETFs and funds, blank check companies
// (SPACs), asset-backed trust certificates, anything without a 10-K or 10-Q
// in the last 18 months, and (checked by the pipeline once the XBRL data is
// fetched) anything with no XBRL financial statements at all, such as
// royalty trusts and bond-only listings.

import { classifySic, isFinancialSic } from "./sectors.js";

export const LISTED_EXCHANGES = new Set(["NYSE", "Nasdaq"]);

const ANNUAL_FORMS = new Set(["10-K", "10-K/A", "10-KT", "10-KT/A", "20-F", "20-F/A", "40-F", "40-F/A"]);
const PERIODIC_FORMS = new Set(["10-K", "10-K/A", "10-KT", "10-Q", "10-Q/A", "10-QT"]);
const FOREIGN_FORMS = new Set(["20-F", "20-F/A", "40-F", "40-F/A"]);

// SIC codes used by ETFs, commodity trusts and investment funds.
//   6221 commodity contracts brokers & dealers (e.g. physically backed gold/oil trusts)
//   6722 open-end management investment offices (mutual funds)
//   6726 closed-end funds and unit investment trusts
const FUND_SICS = new Set([6221, 6722, 6726]);
const BLANK_CHECK_SIC = 6770;
// 6189: asset-backed securities, e.g. exchange-listed trust certificates
// that pass through a corporate bond's payments. Not operating companies.
const ASSET_BACKED_SIC = 6189;
const ETF_NAME = /\b(ETF|ETN|exchange[- ]traded)\b/i;

const RECENT_DAYS = 548; // about 18 months

// company_tickers_exchange.json: { fields: [...], data: [[cik, name, ticker, exchange], ...] }
export function parseTickersExchange(json) {
  const f = json?.fields || [];
  const idx = (name) => f.indexOf(name);
  const [ci, ni, ti, ei] = [idx("cik"), idx("name"), idx("ticker"), idx("exchange")];
  return (json?.data || []).map((r) => ({ cik: Number(r[ci]), name: r[ni], ticker: r[ti], exchange: r[ei] }));
}

// One listing per company on NYSE or Nasdaq. Companies with several share
// classes or preferred shares appear several times; the primary ticker is the
// first plain one (letters only, e.g. "GOOGL" over "GOOG-P"), else the first.
export function pickListings(rows) {
  const byCik = new Map();
  for (const r of rows) {
    if (!LISTED_EXCHANGES.has(r.exchange) || !r.ticker) continue;
    const list = byCik.get(r.cik) || [];
    list.push(r);
    byCik.set(r.cik, list);
  }
  const out = new Map();
  for (const [cik, list] of byCik) {
    const plain = list.find((r) => /^[A-Z]{1,5}$/.test(r.ticker));
    out.set(cik, plain || list[0]);
  }
  return out;
}

const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;

// Decides whether a company belongs in the universe from its SEC submissions
// data, and extracts what we store about it.
export function classifySubmission(sub, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const sic = Number(sub?.sic) || null;
  const recent = sub?.filings?.recent || {};
  const forms = recent.form || [];
  const filed = recent.filingDate || [];
  const reportDates = recent.reportDate || [];

  const base = {
    sic,
    sicDescription: sub?.sicDescription || null,
    fiscalYearEnd: /^\d{4}$/.test(sub?.fiscalYearEnd || "") ? sub.fiscalYearEnd : null,
    ...classifySic(sic),
    isFinancial: isFinancialSic(sic),
  };

  if (sic === BLANK_CHECK_SIC) return { ...base, include: false, reason: "blank check company (SIC 6770)" };
  if (FUND_SICS.has(sic)) return { ...base, include: false, reason: `fund or ETF (SIC ${sic})` };
  if (sic === ASSET_BACKED_SIC) return { ...base, include: false, reason: "asset-backed trust certificates (SIC 6189)" };
  if (ETF_NAME.test(sub?.name || "")) return { ...base, include: false, reason: "ETF or ETN" };

  // `recent` is newest first.
  const latestAnnual = forms.findIndex((f) => ANNUAL_FORMS.has(f));
  if (latestAnnual >= 0 && FOREIGN_FORMS.has(forms[latestAnnual])) {
    return { ...base, include: false, reason: `foreign filer (${forms[latestAnnual].replace("/A", "")})` };
  }

  let last10k = null;
  let last10q = null;
  let lastPeriodEnd = null;
  forms.forEach((form, i) => {
    if (!PERIODIC_FORMS.has(form)) return;
    if (form.startsWith("10-K") && (!last10k || filed[i] > last10k)) last10k = filed[i];
    if (form.startsWith("10-Q") && (!last10q || filed[i] > last10q)) last10q = filed[i];
    if (reportDates[i] && (!lastPeriodEnd || reportDates[i] > lastPeriodEnd)) lastPeriodEnd = reportDates[i];
  });
  const lastPeriodic = [last10k, last10q].filter(Boolean).sort().pop();
  if (!lastPeriodic || daysBetween(lastPeriodic, today) > RECENT_DAYS) {
    return { ...base, include: false, reason: "no 10-K or 10-Q in the last 18 months" };
  }

  return { ...base, include: true, last10kFiled: last10k, last10qFiled: last10q, lastPeriodEnd };
}

// Recent filings from submissions, for the filings table.
export function recentFilings(sub, forms) {
  const r = sub?.filings?.recent || {};
  const out = [];
  (r.accessionNumber || []).forEach((accn, i) => {
    if (forms && !forms.has(r.form[i])) return;
    out.push({ accession: accn, form: r.form[i], filed: r.filingDate[i], report_date: r.reportDate[i] || null });
  });
  return out;
}

// Whether a companyfacts file has any financial statement data at all.
// Royalty trusts and bond-only listings file 10-Ks without it.
export function hasFinancialStatements(cf) {
  return Object.keys(cf?.facts?.["us-gaap"] || {}).length > 0;
}
