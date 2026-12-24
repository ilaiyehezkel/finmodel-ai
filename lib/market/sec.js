// SEC EDGAR client. Follows the SEC's fair access rules: every request sends
// SEC_USER_AGENT ("Company Name contact@email") as the User-Agent, and
// requests are spaced to stay under 10 per second.

import { RateLimiter, limitedGet } from "./http.js";
export { HttpError } from "./http.js";

export const SEC_MAX_REQUESTS_PER_SECOND = 8; // safely under the SEC's limit of 10

export const URLS = {
  tickersExchange: "https://www.sec.gov/files/company_tickers_exchange.json",
  submissions: (cik) => `https://data.sec.gov/submissions/CIK${padCik(cik)}.json`,
  companyFacts: (cik) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${padCik(cik)}.json`,
  // e.g. https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/master.20261204.idx
  dailyIndex: (isoDate) => {
    const [y, m, d] = isoDate.split("-");
    const q = Math.floor((Number(m) - 1) / 3) + 1;
    return `https://www.sec.gov/Archives/edgar/daily-index/${y}/QTR${q}/master.${y}${m}${d}.idx`;
  },
  bulkCompanyFacts: "https://www.sec.gov/Archives/edgar/daily-index/xbrl/companyfacts.zip",
};

export function padCik(cik) {
  return String(cik).padStart(10, "0");
}

export function createSecClient({ userAgent, fetchImpl = fetch, now, sleep } = {}) {
  if (!userAgent || !/\S+@\S+/.test(userAgent)) {
    throw new Error("SEC_USER_AGENT must be set to a name and contact email, e.g. \"FinModel AI you@example.com\".");
  }
  const limiter = new RateLimiter(1000 / SEC_MAX_REQUESTS_PER_SECOND, { now, sleep });
  const headers = { "User-Agent": userAgent, "Accept-Encoding": "gzip, deflate" };
  const get = (url, as = "json", more = {}) => limitedGet(url, { limiter, headers, fetchImpl, as, sleep, ...more });

  return {
    limiter,
    headers,
    tickersExchange: () => get(URLS.tickersExchange),
    submissions: (cik) => get(URLS.submissions(cik)),
    companyFacts: (cik) => get(URLS.companyFacts(cik)),
    // null when there is no index for that date (weekends, holidays).
    dailyIndex: (isoDate) => get(URLS.dailyIndex(isoDate), "text"),
    // Older pages of a company's filing history, e.g. "CIK0000320193-submissions-001.json".
    submissionsPage: (name) => get(`https://data.sec.gov/submissions/${name}`),
    // A filing's primary document (HTML/text), or null.
    document: (url) => get(url, "text"),
    // EDGAR company search by Exchange Act file number (atom feed of 10-K filers).
    lookupFileNumber: (fileNumber) =>
      get(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&filenum=${encodeURIComponent(fileNumber)}&type=10-K&dateb=&owner=include&count=10&output=atom`, "text"),
    // EDGAR full-text search (lib/market/recentSplits.js).
    // It fails or hangs at times, so it gets 20 seconds and three tries.
    search: (url) => get(url, "json", { timeoutMs: 20000, retries: 2 }),
    // Streaming download (the bulk file is over 1 GB).
    download: (url) => get(url, "response"),
  };
}

// master.YYYYMMDD.idx: a header, a dashed line, then
// "CIK|Company Name|Form Type|Date Filed|Filename" rows.
export function parseDailyIndex(text) {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^-{5,}/.test(l));
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    const parts = line.split("|");
    if (parts.length < 5 || !/^\d+$/.test(parts[0])) continue;
    const filename = parts[4].trim();
    const m = filename.match(/(\d{10}-\d{2}-\d{6})\.txt$/);
    const filed = parts[3].trim();
    rows.push({
      cik: Number(parts[0]),
      name: parts[1].trim(),
      form: parts[2].trim(),
      filed: /^\d{8}$/.test(filed) ? `${filed.slice(0, 4)}-${filed.slice(4, 6)}-${filed.slice(6)}` : filed,
      accession: m ? m[1] : null,
    });
  }
  return rows;
}

export const REFRESH_FORMS = new Set(["10-K", "10-K/A", "10-Q", "10-Q/A", "10-KT", "10-QT", "8-K", "8-K/A"]);

// ── Which daily indexes the nightly run still has to process ─────
//
// Each nightly run records `processedThrough`: every date up to it has been
// handled. The next run checks each day after it, up to yesterday. A day's
// index can be missing because it's a weekend or holiday (no index will ever
// exist) or because the SEC hasn't published it yet. A missing weekday from
// the last few days stays pending and is retried next run; older or weekend
// days count as handled.
const DAY_MS = 86400000;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const INDEX_RETRY_DAYS = 4;
export const MAX_INDEX_DAYS = 10;

export function indexDatesToCheck(processedThrough, today) {
  const yesterday = addDays(today, -1);
  const start = processedThrough ? addDays(processedThrough, 1) : yesterday;
  const dates = [];
  for (let d = start; d <= yesterday && dates.length < MAX_INDEX_DAYS; d = addDays(d, 1)) dates.push(d);
  return dates;
}

// results: [{ date, found }] in date order → the new processedThrough.
export function advanceProcessedThrough(processedThrough, results, today) {
  let through = processedThrough;
  for (const { date, found } of results) {
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const weekend = dow === 0 || dow === 6;
    const recent = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY_MS <= INDEX_RETRY_DAYS;
    if (found || weekend || !recent) through = date;
    else break; // a recent weekday without an index yet: retry it next run
  }
  return through;
}
