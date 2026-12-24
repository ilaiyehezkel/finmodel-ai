# Narwhal API public prices: 10-company test and opening valuation to everyone

Run on 2026-12-19 (a Saturday; every close is Friday 2026-12-18). Valuation stays on the allowlist.
How prices work is in `docs/market-data.md`, "Public prices".

## The 10-company test

`scripts/narwhal-test.mjs` opens each company the way the pages do (`loadCompany` with Narwhal,
plus the price-to-book peer list for banks and insurers), with prices and the usage ledger kept
in memory. The migration isn't applied yet, so nothing was saved to the database.

| Company | Sector | Closing price on Dec 18, 2026 | Market cap | P/E | Prices bought |
|---|---|---|---|---|---|
| AAPL | Information Technology | 337.76 | $4,908B | 37.6 | 33 |
| GOOGL (3 share classes) | Communication Services | 282.49 | $3,451B | 14.6 | 227 |
| BRK-B (2 listed classes) | Financials (insurer) | 576.17 | $1,224B | 15.9 | 113 |
| JPM | Financials (bank) | 304.23 | $808B | 12.8 | 298 |
| XOM | Energy | 154.31 | $630B | 15.8 | 106 |
| JNJ | Health Care | 254.11 | $612B | 38.6 | 221 |
| HD | Consumer Discretionary | 332.20 | $332B | 23.1 | 90 |
| ONC (ADR) | Health Care | 447.92 | $51B | 57.4 | 0 (peers saved by JNJ) |
| ARCC (BDC) | Other | 17.92 | $13B | 14.7 | 37 |
| ABCL | Health Care | 11.71 | $3.8B | — (loss) | 1 (peers saved by JNJ) |

"Prices bought" is for one clean pass in this order (1,126 prices, $2.25). Every close matches
the Finnhub close in `docs/price-source-test.md`. Opening all 10 again cost nothing; they used
the saved prices.

A company's own price is one price, plus one more for each other listed share class. The rest
is peers: from 33 (AAPL, a 26-company industry) to 298 (JPM, the Banks industry). When the
industry has fewer than 8 usable companies, the whole sector is priced: GOOGL (Interactive Media
has 2) and XOM (Integrated Oil & Gas has 2).

### Credit used

- **One clean pass of the 10 companies: $2.25** (1,126 prices).
- **Actually spent while building and testing: about $3.16** by our own count (1,579 prices in 3
  runs, plus 2 single prices). The first two runs hit Narwhal's rate limit (below). Fixing that
  meant buying some prices again, because the test keeps them in memory.
- Narwhal's `X-Narwhal-Balance` header read **$6.42** after the last run. It read $8.54 after the
  first run, so about $0.88 had already been used this month before this work, including the
  earlier $0.40 source test. The header didn't always rise and fall in step with our count. The
  dashboard (https://narwhalapi.com/dashboard/billing) has the exact figure. The free credit
  renews on January 1 at 00:00 UTC.

### What the test found and fixed

- **Rate limit:** on free credit Narwhal allows a burst of 8 requests, then about one a second.
  A refused request (free) pushes the reset later, and `Retry-After: 1` understates the wait.
  The first runs sent requests 4 at a time and gave up on 429s, so some peer groups came back
  partial. A median built from 11 of 73 retailers would have shown with no warning. Now:
  - requests go one at a time and wait for `X-RateLimit-Reset`;
  - one page load spends at most about 20 seconds fetching;
  - peer statistics show only when at least 90% of the peers have a price. Otherwise the
    comparison methods say the peers' prices couldn't all be loaded, and the next open fetches
    what's missing.
  - Checked live: 25 free requests in a row, all answered, in 32 seconds.
- **Banks and insurers** have no enterprise-value methods, so only their P/E peers are priced.
  Before this fix, BRK-B bought the whole Financials sector (619 prices); now it buys 113.

## Cost after the cuts (estimate, no new test)

Since the test, peer groups are at most the 20 largest peers by SEC revenue, peer prices are
saved 30 days (a company's own price still 1 day), and price-to-book is built on the server.
Estimated from the database with the same selection code (`topPeers`, `levelsNeeded`), using
the test's prices of $0.002 each; nothing was called.

- **Cost per new company opened, nothing saved yet:** 21 prices ($0.042) for the median
  company and 90% of them (the company, any other listed share class, and 20 peers); at most
  36 ($0.072) when the industry and sector are both priced. With its peers already saved: 1
  price ($0.002), 2 for a company with two listed classes. The test's 10 companies would now
  cost at most about $0.43 from cold, against $2.25 before.
- **How many new companies the free credit covers per month** (the cap is $9.50, 4,750
  prices):
  - if no two companies shared peers: about 220 (4,750 ÷ 21.3);
  - in practice peers are shared: once the peers of every company are saved (below, 1,075
    prices), each further company costs 1 price, so about 3,600 more opens (one price per
    company per day it's opened).
- **Every company's peers kept fresh: about $2.15 a month.** The peer groups of all 4,075
  companies use 1,075 different tickers, each bought once per 30 days.
- **Every company's own price kept fresh daily** (not needed, for scale): 4,075 a day, about
  $250 a month.

## What would change if valuation opened to everyone

### Done on this branch

- The stored Finnhub tables (`prices`, `company_metrics`, `sector_stats`) are server-only once
  migration `20261225000000_server_only_finnhub_and_company_views.sql` is applied: no user,
  allowlisted or not, can read them through the database API. The routes read them with the
  secret key after their checks.
- Company price endpoints (`/api/valuation/company`, `/assumptions`) need sign-in and allow 30
  different companies an hour per user. They return one company and its peer statistics
  (low / median / high, with the peers' names and SEC revenue). The peer list endpoint is
  removed; no endpoint returns peer prices or peer multiples.

### Still needed to open

1. **Turn on the beta switch** (built, off by default): signed-in users, S&P 500 companies only.
   See "Public beta switch" in `docs/valuation.md`. The allowlist check stays, and so do the
   `can_use_valuation()` read policies: beta users read nothing directly from the market tables.
2. **Signed-out visitors:** the API routes need sign-in, so "everyone" means everyone with an
   account. Letting signed-out visitors open companies would need another per-visitor limit.
3. **Rate limit at Narwhal:** one request a second, shared by all visitors. A cold company is
   now 1–2 requests (21 ids fit in one batch), so this matters much less than before.
4. **Cost:** within the free credit for about 3,600 company opens a month once peers are
   saved; past $9.50 prices freeze for the month as described in `docs/market-data.md`.

Apply migrations `20261225000000` and `20261228000000` before opening, and check `/admin/status` for real usage.

## Beta estimate: S&P 500 companies only (2026-12-23, nothing called)

Simulated with the app's own peer selection over the 498 S&P 500 companies in the
database, starting with no saved prices, at $0.002 a price. Larger companies are opened more
often. An own close is bought once per company per day it's opened, a peer's once per month.

| Users | Low (4 days, 2 companies a day) | Typical (8 days, 4 a day) | High (20 days, 8 a day) |
|---|---|---|---|
| 50 | $2.48 | $4.51 | $11.13, limit reached about day 25 |
| 200 | $4.52 | $9.77, limit reached about day 29 | $22.45, limit reached about day 12 |

The amounts are what would be spent without the limit; spending stops at $9.50.
