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

## What would change if valuation opened to everyone

### Code and database changes needed

1. **Remove the allowlist gate:** the check in `app/valuation/layout.js`, `valuationBlocked()` in
   `lib/valuationGate.js` (used by every `/api/valuation` route), and the
   `can_use_valuation()` read policies on the market tables
   (`20261214000000_valuation_allowlist.sql`). Then every signed-in user can read `companies`,
   `financials`, `company_metrics` and `sector_stats` directly through the Supabase API, not
   just through our pages.
2. **Hide the Finnhub data first.** Today any allowlisted user can read the stored Finnhub
   prices directly: the `prices` table, the price columns of `company_metrics` (`price`,
   `market_cap`, `pe`, `ev_ebitda`, `ev_sales`, `dividend_yield`, …) and the P/E and EV rows of
   `sector_stats`. The pages never show them, but before opening:
   - make `prices` admin-only;
   - move those columns out of `company_metrics`, or revoke them by column and change
     `loadCompany`'s `select("*")` to a column list;
   - filter those `sector_stats` rows with a policy.
3. **Signed-out visitors:** the API routes require sign-in. Opening to signed-out visitors as
   well would also make Narwhal prices fetchable without an account.
4. **Narwhal's terms** say our backend "must not let others fetch the data from it". Once open,
   anyone with an account could script `/api/valuation/company` to collect prices. There is a
   per-user rate limit (`rateLimited(user, "api")`), but it may need to be tighter, or prices
   could leave the JSON for pages that don't show them.

### Cost and limits under public use

- **Every usable peer priced once: $6.31** (3,156 tickers; 3,119 of the 4,075 companies could
  give a peer statistic).
- **Keeping all peers within 7 days: about $28 a month** (4.4 refreshes a month), plus own
  prices at $0.002 per company per day opened.
- **So the $9.50 cap would be reached within about 10 days** if visitors open a wide spread of
  companies. After that, for the rest of the month:
  - companies opened before show their last saved close with its date and "Prices update again
    next month";
  - companies never opened that month show no price, and their comparison methods are
    unavailable;
  - nothing is bought.
- **Rate limit:** one request a second is shared by all visitors. A first open of a large
  sector (about 15–20 requests) takes about 20 seconds, and several visitors doing that at once
  will often see "couldn't all be loaded right now".
- **The attribution link** is required only on free credit. It's on every valuation page now
  either way.

### Levers if you open it (your call; none are applied)

- **Paid Narwhal credit:**
  - about $28 a month keeps all peers within 7 days;
  - it removes the attribution requirement;
  - the documented limit rises to 500 requests a minute.
  - That means changing the "never buy credit" rule and the $9.50 cap in
    `lib/market/narwhal.js`.
- **A longer peer limit:** 30 days instead of 7 would cost about $6.31 a month for peers. Own
  prices stay at 1 day.
- **A nightly batch for all companies:** 3,156 prices a night, about $195 a month. That only
  makes sense on paid credit.

Before opening, apply migration `20261224000000_narwhal_prices.sql` (needed now too, see below)
and check `/admin/status` for a few days of real usage.
