// SEC EDGAR client. Follows the SEC's fair access rules: every request sends
// SEC_USER_AGENT ("Company Name contact@email") as the User-Agent, and
// requests are spaced to stay under 10 per second.

import { RateLimiter, limitedGet } from "./http.js";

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
  const get = (url, as = "json") => limitedGet(url, { limiter, headers, fetchImpl, as, sleep });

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
