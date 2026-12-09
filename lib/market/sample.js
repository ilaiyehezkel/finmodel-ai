// Companies for the first local run (`npm run pipeline:sample`): 25 US
// companies that file 10-Ks, across sectors and sizes, plus two foreign
// filers that should be excluded.
export const SAMPLE_TICKERS = [
  "AAPL", "MSFT", "JPM", "KO", "GOOGL", "AMZN", "NVDA", "XOM", "JNJ", "PFE", "WMT", "HD", "CAT",
  "BAC", "PGR", "NEE", "O", "T", "DIS",
  // small caps
  "LWAY", "CRMT", "HBCP", "UFPT", "PLPC", "HCKT",
  // should be excluded: both file 20-F annual reports
  "TSM", "SHEL",
];

export const EXPECTED_EXCLUSIONS = ["TSM", "SHEL"];

// Printed after a sample run, to check against the filings.
export const SPOT_CHECK = ["AAPL", "MSFT", "JPM", "KO", "LWAY", "XOM"];
