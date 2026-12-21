# Later

Work decided against for now, kept so it isn't lost.

- **BDC supplemental dividends from the filing text** (decided 2026-12-21). Today only
  filings whose XBRL separates supplemental or special dividends are split
  (`lib/market/supplementalDividends.js`). 26 BDCs describe them only in the text of their
  10-K or 10-Q, and the dividend rules judge those on the whole dividend. Reading the
  amounts from the text would change at least FDUS ($85.1M of dividends against $84.1M of
  net investment income over the 12 months to September 2026); also worth checking
  CSWC, CCAP, BCSF and OBDC. List: `exports/audit-2026-12-21-followup3/1-bdc-supplemental-dividends.csv`.
