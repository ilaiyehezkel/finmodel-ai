# Market data: sources and formulas

Every formula the market data pipeline uses. Code: `lib/market/` (extraction
in `xbrl.js`, metrics in `metrics.js`, groups and percentiles in `sectors.js`,
stale-data rules in `staleness.js`). Keep this file in sync with the code.

## Universe

**Saves and removals** (`lib/market/removals.js`). Companies are saved 25 at a time; when a
group fails, each is saved by itself and only the failing one is logged. The weekly run removes
a company only when it left the SEC's listing file or its filings exclude it, never because
processing or saving it failed. Names added and removed are in the run's details.
`weekly-timing` in the Market data workflow times a weekly run without writing anything.


A company is included when all of these hold:

- Listed on the **NYSE, Nasdaq or Texas Stock Exchange (TXSE)** in the SEC's `company_tickers_exchange.json`
  (OTC and other venues are excluded). One row per company: the first plain
  ticker (letters only) is the primary one, else the first share-class ticker
  (e.g. `BRK-B`). Companies with **only preferred shares listed** (tickers
  like `PCG-PE`, typically utility subsidiaries) are excluded: their common
  stock doesn't trade.
- Its latest annual report is a **10-K**, not a 20-F or 40-F (foreign filers
  are excluded), and it filed a 10-K or 10-Q in the last 18 months.
- It is not a **blank check company** (SIC 6770), **fund or ETF** (SIC 6221,
  6722, 6726, or "ETF"/"ETN" in the name), or **asset-backed trust
  certificates** (SIC 6189).
- It still files 10-Ks and 10-Qs. Left out: a company that **became a registered fund**
  (N-CSR reports after its last 10-K or 10-Q, Ellington Credit); one that **deregistered**
  (Form 15 after its last 10-K or 10-Q, and its next one past due, Qwest); and one
  **acquired and delisted** (the exchange's Form 25 within 5 days of an 8-K reporting the
  completed deal (item 2.01) and the delisting (item 3.01), without item 5.06, which marks
  a SPAC merger whose company trades on: Organon, MarketAxess, Iridium in December 2026).
- It has **XBRL financial statements**. Royalty trusts and bond-only listings
  file 10-Ks without them and can't be valued, so they're excluded.

**A company that leaves the universe is kept and hidden, never deleted**
(`lib/market/held.js`). The weekly run marks it in `filings` (form `UNLISTED`).
Search, peer groups, medians, pricing and filing reads leave it out, and its
page says it is no longer listed or covered. When a weekly run includes it
again, the mark becomes `RELISTED`. If more than 100 would leave at once, none
is hidden and the run fails.

`is_financial` = SIC 6000–6199 (banks and other lenders) or 6300–6411
(insurers), except 6324 (health plans such as UnitedHealth, which are Health
Care companies), or a business development company.

**Business development companies** (Ares Capital, Main Street, Golub) file their
10-K and 10-Q under an Investment Company Act number starting `814-` and usually
have no SIC code. A company with such a filing and no SIC code (or a financial
one) is in the industry "Business Development Companies", sector Financials, and
is financial (`isBdc` in `universe.js`). Enterprise value, EV multiples and ROIC are left empty for these
companies, because debt and cash are part of their operating business.

## Fundamentals (SEC XBRL companyfacts)

- **In US dollars** (EPS in USD per share, share counts in shares). Companies
  that file their 10-K and 10-Q in another currency are converted first (see
  "Filings in another currency" below); a third currency inside a filing stays unused.
- **Only 10-K and 10-Q values** (and their amendments and transition reports).
- **Predecessor and successor periods:** after fresh-start accounting (a company
  leaving bankruptcy) or a new basis after a change of control, one filing can report
  a year in two pieces (Diebold Nixdorf 2023: January 1 to August 11 and August 12 to
  December 31), neither of which is a year or quarter. For additive figures the two are
  added into one period when they come from the same filing, the second starts the day
  after the first ends, neither is a 3-, 6-, 9- or 12-month period itself, together they
  span one, the filing doesn't give that period directly, and **the filing itself labels
  the first piece predecessor and the second successor** (`predecessorPeriods.js`: each
  word within 400 characters of that piece's date in the filing's text; `combinedStubs` in
  `xbrl.js`). Dates alone never combine: Oramed's 2021 change of fiscal year end looks the
  same. If the filing can't be read, the stored figures stay. The value is marked derived ("predecessor + successor periods (…)") and
  the company page says which year adds two periods. Per-share figures and share
  counts aren't combined (the share bases differ), so that year has no EPS.
- **Restatements:** when a period is reported more than once, the most
  recently filed value is used.
- **Tags:** each item has an ordered list of XBRL tags (`concepts.js`). For
  each period the first tag with a value is used, and stored with the value. For
  revenue, a zero never beats another revenue tag's figure for the same period
  (Flowserve tags `Revenues` as $0 beside $4.7B of contract revenue).
- **Partnership distributions** (`distributions.js`): a partnership (named as one, with
  partners' capital in its accounts) pays distributions, not dividends. Its total is the
  cash paid to limited partners, else the cash flow statement's distribution line when
  another figure for the year agrees within 10%, else the statement of partners' capital
  less payments to preferred and minority owners. It's checked against distributions per
  unit × units; when the two are far apart the wrong one is dropped, and with no total,
  per unit × units stands in.
- **Missing stays missing:** nothing is estimated. A value is only calculated
  from other reported values with the formulas below, and is then marked as
  derived (the `derived` column says how).
- **Source of every value:** filing accession number, form, filing date and
  the period end of its row. For a calculated value, the newest filing among
  its inputs.

### Periods

| Period | Rule |
|---|---|
| Fiscal year (FY) | A 12-month value from a 10-K (350–380 days, allowing for 52/53-week years). Labeled with the calendar year it ends in; years ending in the first week of January belong to the year before. The last 12 are kept. |
| Q1 | The reported 3-month value |
| Q2 | Reported 3-month value, else 6-month YTD − Q1 |
| Q3 | Reported 3-month value, else 9-month YTD − 6-month YTD |
| Q4 | Reported 3-month value, else FY − (Q1 + Q2 + Q3), else FY − 9-month YTD |
| TTM | Last FY + current YTD − prior-year YTD of the same length; just the last FY if no quarter has been reported since |

The last 8 quarters are kept. Weighted share counts aren't additive, so their
quarters are only taken when reported. Diluted EPS isn't additive either:
its Q1–Q3 are the reported 3-month figures, and an unreported Q4 is
FY EPS − 9-month YTD EPS (an approximation, since share counts change during
the year; marked as derived).

**Trailing diluted EPS** (used for P/E): the reported full-year EPS when the
latest quarter ends the fiscal year; otherwise the sum of the last four
quarters' diluted EPS. Each quarter is stored with its filing, and a derived
quarter lists its inputs.

Every derived value stores how it was derived and each input
(accession, value, period start and end) in the `derived` column.

The TTM row has one period end: the latest TTM of revenue or net income. Other
items are included only if their TTM ends on that same date; balance sheet
items are taken at that date.

### Items with more than one source

| Item | Rule |
|---|---|
| Gross profit | Reported `GrossProfit`; otherwise revenue − cost of revenue (`CostOfRevenue`, `CostOfGoodsAndServicesSold`, `CostOfGoodsSold` or `CostOfServices`) for the same period |
| Operating income | Reported `OperatingIncomeLoss`; otherwise pretax income (`IncomeLossFromContinuingOperationsBeforeIncomeTaxes…`) + interest expense for the same period. Not derived for banks and insurers. Both derivations are marked as derived, with both inputs stored. |
| D&A | First reported of the D&A tags; otherwise `Depreciation` + `AmortizationOfIntangibleAssets` |
| Capex | `PaymentsToAcquirePropertyPlantAndEquipment`, then the productive-asset tags; for real estate companies, spending on property: development + acquisitions + capital improvements + leasing costs and tenant improvements (Prologis 2025: $2,781M + $1,801M + $562M + $327M; Realty Income: $4,648M + $132M). Loans and stakes in other companies aren't capex. `PaymentsForCapitalImprovements` (`lib/market/capitalSpending.js`) is used when it's the company's whole capital spending line (Corning, Gartner, Snap-on); for property companies it's added to development, property, land and leasing costs, each once. It isn't used for banks, mortgage lenders, or companies that report more property spending under their own tags. **Read first, for property companies and any company with that tag**: the lines of the cash flow statement itself (`lib/market/statedSpending.js`), property and equipment each once, when the statement's net investing cash flow matches company facts. Loans, joint ventures, companies bought and software aren't counted. The tags are the fallback. NextEra: its own tag (`pipeline/extension-tags.json`). |
| Total debt | The options in `DEBT_OPTIONS` (`concepts.js`), in order; each is required lines plus optional groups (the first reported tag of each group is added; a group with `unless` is skipped when any of those tags is reported). In short: (1) `DebtLongtermAndShorttermCombinedAmount`; (2) `LongTermDebtNoncurrent` + `DebtCurrent`; (3) the lease-inclusive long-term and current lines + short-term; (4) `LongTermDebt` + short-term; (5) the lease-inclusive total including current maturities + short-term; (6) `LongTermDebtNoncurrent` + current maturities + short-term + other short-term borrowings; (7) `LongTermDebtAndCapitalLeaseObligations` + its current part, else `LongTermDebtCurrent`, else `DebtCurrent` when nothing more specific is reported + short-term; then notes payable forms (`LongTermNotesPayable`, `LongTermNotesAndLoans`, REIT notes + loans + commercial paper + secured debt + lines of credit). "Short-term" = `ShortTermBorrowings`, or `CommercialPaper` when short-term borrowings aren't reported. `pickDebt` then checks the first choice against the balance-sheet lines: a combined figure is replaced when the lines add up to more than 0.5% more (Honeywell and Walmart tag long-term debt alone with it); a `LongTermDebt` footnote total is replaced by its noncurrent + current lines when those are more than 0.5% smaller (Alphabet). |
| Shares outstanding (for market cap) | The latest cover-page `dei:EntityCommonStockSharesOutstanding`, else the latest `CommonStockSharesOutstanding`. The SEC's companyfacts data drops facts broken down by share class, so this count is missing or years old for multi-class companies. Then (and for companies with several listed classes, or incorporated outside the US) the latest 10-K/10-Q's own XBRL cover page is read: every share class with its count and trading symbol, and any ADS ratio. Totals and non-class figures on that axis ("fully diluted shares", "exchangeable units"), preferred stock and warrants aren't counted. A companyfacts count more than 400 days older than the latest balance sheet is treated as missing. |

## Derived metrics (`company_metrics`)

Income statement and cash flow figures are TTM unless noted. **Cash, total
debt and equity come from the most recent balance sheet** (the latest 10-Q or
10-K), not the fiscal year-end column; `balance_sheet_date` records the date.
**Shares outstanding** is the latest cover-page figure; `shares_as_of`
records its date. A metric is empty when an input is missing or the result is
meaningless.

| Metric | Formula | Empty when |
|---|---|---|
| EBITDA | operating income + D&A | either is missing |
| Free cash flow | operating cash flow − capital expenditure | either is missing |
| Gross margin | gross profit ÷ revenue | revenue ≤ 0 |
| Operating margin | operating income ÷ revenue | revenue ≤ 0 |
| Net margin | net income ÷ revenue | revenue ≤ 0 |
| Effective tax rate | income tax ÷ (net income + income tax), limited to 0–100% | pre-tax income ≤ 0 |
| ROIC | operating income × (1 − effective tax rate) ÷ (total debt + total equity − cash and investments beyond operating cash, 2% of TTM revenue, and dividends payable; lib/market/investedCapital.js) | financial company; invested capital ≤ 0 |
| Revenue growth | latest FY revenue ÷ prior FY revenue − 1 | the two years aren't consecutive; prior revenue ≤ 0 |
| Market cap | Σ over share classes of shares × price. A listed class uses its own price (GOOG and GOOGL, BRK-A and BRK-B); an unlisted class (Alphabet B, Meta B, Visa B/C, Mastercard B) uses the primary class's price × its conversion ratio (1:1 unless `pipeline/share-adjustments.json` gives one, e.g. Visa's). For ADSs, ordinary shares ÷ the ADS ratio from the cover page. How it was built is stored in `market_cap_detail`. | no shares outstanding |
| Cash and investments | cash + short-term investments + long-term marketable securities (latest balance sheet; missing investment lines count as 0) | cash missing |
| Enterprise value | market cap + total debt − cash and investments (latest balance sheet) | financial company; debt or cash missing |
| P/E | price ÷ TTM diluted EPS; for ADSs, price ÷ (EPS × ADS ratio); for companies with several share classes, or without EPS, market cap ÷ TTM net income (EPS may be reported per class) | EPS ≤ 0 or net income ≤ 0 |
| EV/EBITDA | enterprise value ÷ EBITDA | EV ≤ 0 or EBITDA ≤ 0 |
| EV/Sales | enterprise value ÷ revenue | EV ≤ 0 or revenue ≤ 0 |

## Prices

Two sources, kept apart:

- **Finnhub (admin use only).** The nightly pipeline stores the latest quote
  per company (`/quote`, the `c` price and `t` time) in `prices`, and the
  multiples built on it in `company_metrics` and `sector_stats`, fetched at 55
  calls per minute (the free tier allows 60). SEC share-class tickers like
  `BRK-B` are sent as `BRK.B`. No public page shows these: `loadCompany`
  removes every price-based column before anything reaches a page, and
  `prices`, `company_metrics` and `sector_stats` are server-only (migration
  `20261225000000`): routes read them with the secret key after their checks.
- **Narwhal API (public pages).** See below.

### Public prices (Narwhal API)

`lib/market/narwhal.js`, `lib/market/narwhalStore.js`, `lib/valuation/marketPrices.js`;
tables in migration `20261224000000_narwhal_prices.sql`. The plan and the test
behind the choice are in `docs/price-source-test.md`.

- **When:** only when someone opens a company (`/api/valuation/company` and
  `/assumptions` call `loadCompany` with the Narwhal service). The ticker tape
  and company search show no prices.
- **Scraping:** those routes need sign-in and valuation access (the allowlist, or
  the beta for S&P 500 companies), and allow each
  user 30 different companies an hour (`lib/companyViews.js`: server memory
  plus `public.note_company_view`; reopening a company doesn't count). They
  return the one company and its peer statistics (low / median / high, and
  the peers' names and SEC revenue). No endpoint returns peer prices or peer
  multiples.
- **Which price:** the previous trading day's close, never a live price,
  labelled "Closing price on [date]". From the batch item
  (`GET /v1/equities/prices?ids=…`): when the market is closed and the price
  is from an earlier day, that price and its New York date (it matched the
  official close for all 200 companies in the test); when there's a session
  today (pre, open, post, or closed after it), `previous_close`, dated the
  trading day before today (`lib/market/tradingDays.js`, NYSE holidays). A
  pre/open/post item with no trade yet today is ambiguous and not used.
- **Listing ids:** `XNAS:` or `XNYS:` plus the ticker with a dot (`XNYS:BRK.B`,
  `XNAS:GOOG`), so share classes are exact; an id that isn't found is retried
  once as a bare ticker (free). The canonical id Narwhal returns is saved and
  used next time. Other listed share classes (GOOG next to GOOGL) are priced
  in the same batch, from the SEC cover page (`classDetail` in `marketPrices.js`), not from the
  pipeline's `market_cap_detail`.
- **Saved:** `narwhal_prices`, one close per ticker. A company's own price is
  reused for 1 day, a peer's for 30 days. Up to 50 ids per request.
- **What's rebuilt from it:** price, market cap, P/E, EV/EBITDA, EV/Sales,
  dividend yield and the market-cap check (key stats, price vs range, reverse
  DCF); the peer statistics (P/E, EV/EBITDA, EV/Sales; P/E and price-to-book
  for banks and insurers) and the custom peer groups.
- **Peer groups:** at most the 20 largest companies by SEC revenue (last 12
  months) in the industry, or in the sector when the industry has fewer than
  8 usable companies; companies without a revenue figure (many banks and
  insurers) come after those with one, by book value. No price is needed to
  pick them. The company itself is left out. Peers that couldn't give any
  statistic (no profit, revenue or book value) aren't picked. Statistics are
  only shown when at least 90% of the picked peers have a price; otherwise
  the comparison methods say the peers' prices couldn't all be loaded.
- **Nothing from Finnhub:** the stored price columns are dropped before
  anything is worked out (`loadCompany`), so no figure, statistic or label can
  rest on them; `publicPrices.test.js` loads a company with different stored
  prices and checks the answer is identical.
- **Texas Stock Exchange:** Narwhal doesn't list it among its exchanges
  (checked 2026-12-23). Those companies are asked for by bare ticker, then
  under NYSE and Nasdaq (`listingIds`). Ids that aren't found are free. If
  none is found the company has no price.
- **Not paid for twice:** a ticker without a usable close isn't asked for again
  for 30 minutes; a close that couldn't be saved is kept in the server's
  memory; saved prices that can't be read are never bought again. A request
  that timed out may have been billed, so its cost stays counted and nothing
  is sent for 5 minutes.
- **Hard stop:** every request reserves its cost first (`narwhal_reserve`,
  atomic): refused when the month (UTC, when the free credit renews) would
  pass $9.50, or the balance Narwhal last reported (`X-Narwhal-Balance`) would
  fall below $0.50. Unbilled ids are refunded after the request
  (`narwhal_settle`, from `X-Narwhal-Cost`); a 402 stops the month. Nothing
  can buy credit. Past the stop, the last saved close is shown with its date
  and "Prices update again next month"; if the ledger can't be read, nothing
  is fetched. Usage is on `/admin/status`.
- **Rate limit (measured 2026-12-19 on free credit):** a burst of 8 requests,
  refilled at about one a second; a refused request pushes the reset later.
  Requests go one at a time and wait for `X-RateLimit-Reset`; one page load
  spends at most about 20 seconds fetching, and the rest is fetched next time.
- **Attribution:** on free credit, Narwhal's terms require a visible "Data by
  Narwhal API" link to https://narwhalapi.com on every page that shows their
  data. Every valuation page has it (`ValuationShell`), next to the price too;
  the Excel sources line names it.

## Sector and industry statistics (`sector_stats`)

- Each SIC code maps to an industry and each industry to one of 11 sectors
  (`sectors.js`).
- **Overrides:** `pipeline/sector-overrides.json` sets the industry and sector
  by CIK where the SIC code puts a company in the wrong peer group (e.g.
  Walmart is SIC 5331 "variety stores"; it's Consumer Staples). Overrides are
  applied before sector statistics are computed and don't change
  `is_financial`.
- For every industry and sector: the 25th percentile, median and 75th
  percentile of P/E, EV/EBITDA, EV/Sales, gross, operating and net margin,
  ROIC and revenue growth, with `n` = the number of companies included.
- Percentiles use linear interpolation between ranks (Excel's
  `PERCENTILE.INC`): position = (n − 1) × p.
- P/E, EV/EBITDA and EV/Sales values of zero or below are excluded; missing
  values are always excluded.
- **Which group to compare against:** a company's industry when that
  industry has at least 8 companies with valid data for the metric, otherwise
  its sector (`resolveBenchmark`). Honeywell's "Industrial Automation" has no
  other company, so it's compared with the Industrials sector. The weekly
  health check follows the same rule (and the custom groups in
  docs/valuation.md for an industry unlike its sector) before it reports a
  company without a peer group.

## Share-count check

If market cap is more than 20× the latest public float (`dei:EntityPublicFloat`
from the 10-K cover), the cover page is checked for an ADS ratio, and
`valuation_flag` stores a warning. It never blanks the market cap: most such
gaps are a float measured a year earlier before the stock rose, a company
mostly owned by insiders, or a misreported float.

## Stale data

- **Price:** stale when the quote is more than 2 trading days old (weekdays,
  excluding NYSE holidays).
- **Filing overdue:** the next period end is 3 months after the latest 10-K or
  10-Q period, or the fiscal year end when that comes within 120 days (a 16-week fourth
  quarter: Bridgford Foods). It's due 90 days later if that's the fiscal year end (10-K),
  otherwise 45 days later (10-Q): the SEC's longest deadlines. It's overdue
  5 days after that.
- **New companies** added by the weekly run (which otherwise reuses stored prices) are
  quoted in that run, so they don't wait for the next nightly run without a price. The
  health check lists companies without any price separately from old prices.

## Filings in another currency (`lib/market/currency.js`)

Enbridge, Canadian Pacific Kansas City, Imperial Oil, Canopy Growth, NexMetals Mining
and New Horizon Aircraft file their 10-K and 10-Q in Canadian dollars; Sono Group filed
some in euros. Before any other step their company facts are converted to dollars:

- Each periodic filing's **reporting currency** is the currency of most of its monetary
  facts (`CAD`, `CAD/shares` …). A filing in dollars is left alone.
- In a filing in another currency, every fact in that currency is converted and the
  filing's dollar facts for the same tag are dropped; dollar facts for tags it reports
  only in dollars stay.
- **Rate:** the exchange rate on each period's end date (the latest business day on or
  before it, at most 10 days back), for balance sheet items and the year's or quarter's
  flows alike. Each piece of a TTM keeps its own period-end rate.
- **Source**, quoted directly against the dollar where possible:
  - Canadian dollars: the Bank of Canada's daily exchange rates (Valet API): `FXUSDCAD`
    from 2017, its legacy noon rate `IEXE0101` before that.
  - Euros: the European Central Bank's euro reference rates, US dollars per euro
    (`EXR/D.USD.EUR.SP00.A`, `data-api.ecb.europa.eu`). Until 2026-12-21 euros went
    through the Canadian dollar (`FXEURCAD` ÷ `FXUSDCAD`); on Sono Group's (SSM) figures
    the two differ by at most 0.4%. The Federal Reserve's H.10 rates would also do, but
    neither the Board's download pages nor FRED answer automated requests.
  - Any other currency (none in the universe today): through the Canadian dollar, USD
    per unit = `FX{CCY}CAD` ÷ `FXUSDCAD`, and the page says "through the Canadian dollar".

  A fact whose date has no rate is left out, never estimated; a failed download fails
  the company for that run, so its stored figures stay. `traits.currency.source` names
  the source used for each currency.
- Each converted fact keeps the original value, rate and date (`fx`), and
  `company_metrics.traits.currency` records the currencies; the company page shows
  "Figures converted from Canadian dollars" with the rate rule.
- **Tagging mistakes:** a filing tagged in another currency whose figures a later
  filing repeats exactly in dollars is a mistake, not another currency (Coda Octopus's
  January 2026 10-K, tagged in euros and refiled as a 10-K/A in dollars). Only a later
  filing corrects it: New Horizon Aircraft's April 2024 10-Q was tagged in dollars and
  its later filings give the same figures in Canadian dollars, which are right.

## Predecessor companies

When a company reorganizes under a new holding company with a new CIK (e.g.
Exxon Mobil Corp → ExxonMobil Holdings Corp in 2026), the predecessor's XBRL
history is combined with the successor's (`successors.js`):

1. **Manual links** in `pipeline/predecessors.json` always apply (and can block
   a wrong automatic link with an empty list).
2. **Automatic detection**, for companies with fewer than 12 fiscal years of
   history: a successor filing since 2013 (8-K12B, 8-K12G3, 8-K15D5) cites
   Exchange Act file numbers other than the company's own; EDGAR maps each
   to a company (CIK). A cited company is linked only if its figures match
   the successor's comparatives: for revenue, net income, total assets and
   equity, at least 75% of the periods both report (ending before the
   successor filing) agree within 0.5%, with at least 2 matches. If no cited
   company matches, or more than one does, nothing is linked and the run logs
   it for a manual decision.
3. A detected predecessor only contributes periods ending before the
   successor filing date, so it can only add older history.

Combined facts follow the usual rule: for a period reported by both, the most
recently filed value wins (normally the successor's restated comparative).
Every value keeps the CIK of the company that filed it. `companies` records
`predecessor_ciks` and whether the link was manual or detected.

## Stock splits (`lib/market/splits.js`)

Every filing reports share counts and per-share figures on the basis of its own date. After a
split, later filings restate the periods they repeat, but older fiscal years and the 10-K cover
page stay on the old basis. Before extraction, every share count (unit `shares`) and per-share
figure (`USD/shares`: EPS, dividends per share) is put on the newest filing's basis:

1. **Found** from the weighted-average share counts (diluted, else basic): a period reported in
   two filings with counts a whole ratio apart (2, 3, 4, … or 1/2, 1/3, …, within 3%) is a split
   between them.
2. A filing that repeats no period of a newer one is compared with the next newer filing's
   latest count. A whole-ratio jump counts only if step 1 found a split with the same ratio, so
   a merger that doubled the share count isn't taken for a split.
3. Counts × factor, per-share figures ÷ factor. Predecessor companies' figures are left alone.

Market cap and the DCF use the latest cover-page count, so they were already on the new basis.
The fix is for history: EPS, dividends per share, diluted shares, the 10-K cover count
(`shares_10k`) and the twelve-month EPS summed across a split. Found among the 33 test
companies: Honeywell 1-for-2 (2026), Walmart 3-for-1 (2024), Nvidia 10-for-1 (2024) and
4-for-1 (2021), Apple 4-for-1 (2020) and 7-for-1 (2014), NextEra 4-for-1 (2020), Mastercard
10-for-1 (2014), Union Pacific 2-for-1 (2014), Coca-Cola 2-for-1 (2012), Duke 1-for-3 (2012).

## Spin-offs and recast figures (`lib/market/spinoffs.js`, `lib/market/recasts.js`)

After a company spins off or sells a large business, its next 10-Qs and 10-K report the
remaining business ("continuing operations") only for the periods they cover. Older periods keep
the old, larger company, so a mix would halve sales overnight and corrupt margins, growth and
the last twelve months.

**Detection** (every company, every run): in the last 3 years a filing restated an earlier
period's sales at least 20% below what was first reported (same period, on the company's main
revenue line: the first tag in `concepts.js` order reported for that period, as the model reads
it, never a sub-line), and the
company reported discontinued operations in that time. Stored in `company_metrics.traits.spinOff`
with the restating filing, the period and the sales before and after.

**Recast figures exist** when the company's latest 10-K was filed on or after the restating
filing (the fiscal years used are on the new basis), or `pipeline/recasts.json` lists the
company's recast figures from another filing, usually an 8-K with recast segment results or pro
forma statements. /admin/status lists every entry with the company's latest 10-K and says
"Remove the entry" once a 10-K was filed after the recast filing: that 10-K restates the
years on the new basis, and the hand-entered figures would otherwise hide it. A recast entry:

- drops every fact of the listed tags filed before `newBasisFrom` (the first periodic report
  on the new basis);
- maps tags to their continuing-operations versions for filings on the new basis
  (`replaceTags`: net income → income from continuing operations, operating cash flow →
  continuing operations' cash flow, EPS → EPS from continuing operations);
- adds the recast values with the 8-K as their source. A value worked out from cited figures
  (Honeywell's Q2 2026: the Q3 10-Q's nine months less Q1 and Q3) says how in its note.

A metric with no recast figure for a period is then missing for it, not mixed. Cash flow is the
usual gap: a recast 8-K rarely has one, so until the next 10-K the only cash flow figures for
the remaining business are the latest year-to-date (`traits.recast.ytd`). The DCF then takes
D&A and capital spending as shares of sales over those months (`lib/valuation/checks.js`
`recastShares`).

A sub-line can shrink far more than the company: Hartford's fee revenue from contracts with
customers fell 72% when it put Hartford Funds up for sale (2026), while its total revenues fell
4%; judged on total revenues it isn't caught. Hecla is (its only revenue line, −24% after
selling the Casa Berardi mine in March 2026).

**Without recast figures** every result gets "Check this result: this company recently split
off a large business, so its past figures may not compare." (flag `spin_off_not_recast`), and a
DCF Best fit becomes Use with caution (`lib/valuation/fitAdjust.js`).

**Industry after a spin-off.** The SEC industry code (SIC) can still describe the business that
left. `pipeline/sector-overrides.json` then sets what the company does now: Honeywell (SIC 3724,
aircraft engines) is "Industrial Automation" in Industrials since its Aerospace spin-off; no
other company is in that industry, so its peers are the Industrials sector.

**Honeywell** (`pipeline/recasts.json`): Aerospace spun off on 2026-06-29, the same day as a
1-for-2 reverse split. The 8-K that day (0000773840-26-000084) has recast net sales and segment
profit by quarter for 2024–Q1 2026 (Exhibit 99.2) and pro forma statements of operations for
2023–2025 and Q1 2026 (Exhibit 99.3; recast = "As Reported" + "Aerospace Discontinued
Operations", without the pro forma transaction adjustments). The Q3 2026 10-Q (2026-10-22) is
the first on the new basis. Twelve months to 2026-09-30: sales $20.25B (FY2025 recast $19.95B +
nine months 2026 $15.00B − nine months 2025 restated $14.70B), against $21.86B when old and new
quarters were mixed. Remove the entry once Honeywell's 2026 10-K restates 2024 and 2025.

## Daily filing index

Each nightly run records `processedThrough` (in `pipeline_runs.details`): every
SEC daily index up to that date has been handled. The next run checks every
day after it up to yesterday. A weekday whose index isn't published yet (the
SEC answers 403) stays pending and is retried; weekends, and days more than 4
days old, count as handled.

## Known limitations

- Figures tagged only with a dimension (a segment or a class) aren't in the SEC company
  facts. Debt is then read from the filing itself (below); Realty Income's revolver and
  per-class cover counts are other examples. The valuation checks flag what is still
  missing (`debt_missing`, `capex_missing`).

## Filings missing from company facts (`lib/market/lateFilings.js`)

In December 2026, 74 companies' stored figures stopped at least a quarter before their
latest 10-Q. Two causes:
- Joint filers (52): a parent and its subsidiaries file one combined report (NextEra with
  Florida Power & Light, Duke Energy with its utilities, Prologis with Prologis LP, most
  utilities and REITs with an operating partnership). Since 2026 the API files that
  report's figures under a subsidiary's CIK (NextEra's Q3 2026 10-Q is under FPL, CIK
  37634), so the parent's company facts stop although it keeps filing.
- Delay: Citigroup's 2026 10-Qs and reports filed in December weren't in the API weeks later.

The pipeline compares the company's own 10-K and 10-Q accession numbers (submissions) with
the accessions in its company facts. Each filing newer than the newest one there (at most
4) is read from its own XBRL instance (`…_htm.xml`, `lib/market/xbrlInstance.js`) and merged.
Only whole-company facts are kept, as in the API: checked on NextEra's Q3 2026 10-Q, the
instance gives the same 436 facts the API filed under FPL. A combined filing's
whole-company figures are the parent's (subsidiaries' carry a legal-entity dimension).
Nine more were only waiting for a refresh. `figures_out_of_date` still flags any company
whose latest filing couldn't be read.

## Debt read from the filing (`lib/market/filingDebt.js`)

167 companies had no debt on their latest balance sheet while their last 10-K had some
(Caterpillar, GM, T-Mobile, Con Edison, CoreWeave…): their 10-Q tags each debt line only
by business or counterparty, which company facts leaves out. When the latest balance sheet
has no debt and the last fiscal year has some, the pipeline reads the latest filing: for
each `DEBT_OPTIONS` line without a whole-company figure, the members of one dimension are
added up (single-dimension facts only; the dimension with the largest total, so a partial
one such as variable interest entities isn't taken for the whole), then the usual debt
rules apply. The result is used only if the same reading of the filing's year-end
comparison column matches the 10-K's year-end debt within 1%; otherwise debt stays missing
and the methods that need it are hidden. Caterpillar 2026-09-30: $10.6B machinery + $21.6B
Cat Financial long-term, $0.04B + $8.1B current, $4.9B Cat Financial short-term = $45.2B
(year-end check: exact). GM, Lennar and Baxter don't pass the check and stay missing.

`pipeline/extension-tags.json` lists companies that tag a figure only with their own
extension tags (never guessed): CoreWeave's recourse and non-recourse debt (added up as
total debt, with the same check) and NextEra's capex line
(`nee:CapitalExpendituresIndependentPowerInvestmentsAndNuclearFuelPurchases`, read from the
latest 10-K's three years and the latest 10-Q, `lib/market/extensionFacts.js`).

Two more figures are read from the filings' own XBRL rather than company facts, for one
industry each: a REIT's reported funds from operations and its gains on property sales
under its own tags (latest 10-K and 10-Q, `lib/market/ffo.js`)
and a business development company's split of dividends into regular and supplemental or
special (latest 10-K and the 10-Q after it, `lib/market/supplementalDividends.js`; two
extra SEC requests per BDC). Both are kept on `traits.profitInputs`; see "Which profit" in
`docs/valuation.md`.

**Reported FFO** (`lib/market/ffoTables.js`): almost no REIT tags it, so it's read from the
table in the 10-Q, the 10-Ks, then the earnings releases (8-K item 2.02). A column is used
only when its net income line equals a tagged net income for exactly one period at one
scale, which proves the period and the units; rows with different numbers of figures are
never lined up. The 12 months are the year + the year to date − the same part of last year,
or four quarters. The shares behind it come from the table's count, FFO per share, tagged
unit counts, or the split of net income with the partnership. Mortgage REITs aren't read.

**Zeros** (`lib/market/falseZeros.js`): when a filing gives $0 under one tag and a real
amount under another for the same period, the real amount is used only if other figures in
the filings support it (common dividends need a common dividend per share, equity needs a
profit or loss of the company's own, debt needs interest paid). Otherwise the $0 stays:
restricted cash isn't cash, and preferred dividends aren't common ones.

When a filing gives $0 of debt beside a real debt line, the real line is used if the interest
paid is at least 1% of it (`xbrl.js` `zeroDebt`). If a later filing left the zero, the
year's own 10-K is used.

**The parent under its own name** (`lib/market/legalEntity.js`): company facts leaves out
every figure with a dimension, so a combined report that tags the parent's figures under its
legal entity (Tanger, Cinemark's balance sheet, CBL, Mid-America and Regency in older years)
comes out empty. Filings without an income, assets, equity or cash flow figure are read
directly, and the parent is told from its partnership by the cover page's registrants. A
predecessor's figures before an IPO aren't used.

**Fiscal years come from annual reports only**: a 10-Q that repeats an old year is ignored
before the newest version is chosen (Elevance 2020).

**Partial revenue** (`lib/market/partialRevenue.js`): a `Revenues` figure under 25% of the same
filing's contract revenue is one line of a note, not the total, and is left out (General
Mills 2024). Not applied to banks or oil and gas producers.

**Secured debt** isn't added to notes payable that already hold it (notes = unsecured +
secured; Mid-America).

Finance leases are added to debt when the company keeps them outside its debt lines; see
"Debt and leases" in `docs/valuation.md`.

TTM flows (= FY + YTD − last year's YTD) take last year's YTD as reported up to the 10-K the
full year comes from, not a later restatement: Honeywell's Q3 2026 10-Q restated 9M 2025
without the spun-off Aerospace business while its 2025 10-K still included it, and
subtracting the restated figure left Aerospace's nine months inside the TTM.

`LongTermDebt` is noncurrent plus current: a short-term line equal to the difference is that
current part, not more debt (T-Mobile 2025: $86.28B = $81.15B + $5.14B tagged as short-term
borrowings; adding it again gave $91.42B).
- TTM after a spin-off can mix a restated prior-year YTD with an unrestated fiscal year
  (Honeywell 2026); the second-source check catches the result.

- Market cap for companies with several share classes multiplies one class's
  price by the total share count.
- Banks don't report gross profit or operating income, so those stay empty.

## Debt and cash added up from the balance sheet page (`lib/market/statedDebt.js`)

For every company that isn't a bank or insurer, the pipeline also reads the latest balance
sheet as the filing shows it and adds up its debt lines: borrowings, notes, bonds,
convertible notes, credit lines, mortgages, commercial paper, finance leases, and debt
backed by loans to customers (securitizations, warehouse lines). Tags alone miss lines:
Akamai's $7,567.7M of convertible notes had no tag FinModel read, and Adobe's $1,597M due
within a year was left out of its $6,363M.

- **The page must prove itself.** Its date is the latest balance sheet's and its total
  assets match company facts within 0.1%. Otherwise it isn't used.
- **Nothing twice.** A subtotal of the lines above it is dropped, and a "Total short-term
  debt" line stands for the rows it adds up. Finance leases tagged only in the notes are
  added when no line on the page holds them.
- **Not debt:** operating leases, supplier credit, accrued interest, deposits, preferred
  stock, royalty sales (unless the company tags them as debt), what a company may still borrow,
  loans owed by the funds an asset manager runs (Carlyle, Virtus).
- **Debt listed by business or lender below the total** (Ford, GM, Textron) counts only when
  it is exactly what total liabilities is missing once the other liabilities are added up.
- **The page replaces a figure from tags only when it is more than 0.5% higher.** A lower
  page total isn't an error: a current portion can sit in accrued liabilities.
- **No debt lines at all is $0** (Gentex, BK Technologies, Lisata), whatever an older
  balance sheet says. A line that mixes debt with something else, or a page that can't be
  read, leaves debt missing, and the methods that need it are hidden (`debt_missing`).
- **Cash** missing from the tags is read from the same page (Atlas Energy Solutions).

`traits.balanceSheet` keeps the lines, the status (`read`, `none`, `unread`) and the part
backed by loans to customers: securitized or warehouse debt, when the page also shows loans
to customers of at least half that amount.

## Splits after the latest filing (`lib/market/recentSplits.js`)

A split after the last 10-K or 10-Q leaves the stored share count on the old basis while the
price is on the new one. The company's own 8-K is found with the SEC's full-text search and
read for the ratio and the effective date; the price is never used. Applied only when the
split took effect after the latest filing and on or before the price's date, and when the
count the notice gives matches ours. Otherwise per-share results are hidden
(`split_unconfirmed`). The pipeline restates its figures before extraction; the checked list
in `lib/market/splitsAfterFiling.js` does the same at page load for rows stored earlier.

**When the SEC search fails.** The full-text search answers HTTP 500 on single pages at random.
The nightly run and `refresh` ask about each company by itself. The weekly run searches every 8-K
at once, reads failed pages again, and asks company by company when any is still missing. When a
company's own search fails too, the split stored for it earlier is kept, one error is logged for the
whole run, and the company is on `details.splitSkipped`, which the next nightly run reads again.

**Announced splits.** A split announced for a later day is kept in `traits.splitAnnounced`. From that
day results per share are hidden until the nightly run has read the company again.

**New shares as a dividend** (Meta's Class C). A dividend of one or more new shares, or a stock
dividend of 10% or more, moves the price like a split. It is kept in `traits.shareDividend`. Results
per share are hidden from the payment date until a cover page dated after it counts the new class.
The payment date comes from the company's 8-K, or from the form that lists the new class for trading
(8-A12B). While none is set nothing is hidden and the nightly run reads the company every night. The
count is never worked out from the dividend. As of 2026-11-23 Meta won't issue Class C shares while a
lawsuit about them is open (trial from 2027-04-19).

## Large purchases (`lib/market/deals.js`)

From the filings' XBRL business-combination notes: purchases closed in the last two years that
added more than 20% to sales. "Added" is pro forma sales ÷ reported sales for the latest period
before closing, else the sales the bought business brought in. Like-for-like growth compares
pro forma sales in the same months of two years; rates outside −30% to +60% aren't used.
Companies' written "organic growth" percentages aren't tagged, so they aren't read.

## Outside owners and partnerships (`lib/market/partnerships.js`)

The balance sheet page gives minority owners, preferred units and partners' capital. The
common units' share of profit is profit per unit × units ÷ net income for the latest fiscal
year (Cheniere Energy Partners: 83.8%).

## Cash and investments

Cash: when a company reports only cash *including* restricted cash
(`CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents`), the restricted part
(`RestrictedCashAndCashEquivalents`, or current + noncurrent restricted cash) is taken out,
stored as derived. Chevron 2025: $7,285M − $992M = $6,293M, the balance-sheet line.

Dividends payable: `DividendsPayableCurrentAndNoncurrent`, then `DividendsPayableCurrent`
(latest balance sheet, `financials.dividends_payable`, `company_metrics.dividends_payable`).
Cash already owed to shareholders; the valuation takes it out of cash.

10-K cover shares: `companies.shares_10k` (+ `_as_of`, `_accn`): the cover-page count of the
latest 10-K, for the share check. Empty when that 10-K tags its count only per class.

Refreshing a few companies without touching prices or sector statistics:
`node --env-file=.env.local pipeline/run.mjs refresh --tickers COST,KO`.

Short-term investments use, in order: ShortTermInvestments, MarketableSecuritiesCurrent,
AvailableForSaleSecuritiesDebtSecuritiesCurrent, OtherShortTermInvestments. When none is
reported but CashCashEquivalentsAndShortTermInvestments is, short-term investments =
that total − cash (stored as derived, with both inputs). Long-term marketable securities use
MarketableSecuritiesNoncurrent, then AvailableForSaleSecuritiesDebtSecuritiesNoncurrent.
The LongTermInvestments tag alone is not used, because it mixes in equity stakes that may not trade.

Securities the tags miss are read from the balance sheet page (`lib/market/statedSecurities.js`),
for every company that isn't a bank, insurer, broker, asset manager, lender or REIT:

- Lines worded or tagged as marketable or short-term debt securities are added up, current and
  noncurrent (NVIDIA: "Marketable debt securities", $24,423M). They replace a smaller figure only.
- "Long-term investments" counts only as far as the notes show debt securities (available for sale
  and held to maturity), less what is already short-term or due within a year, restricted
  investments, and stakes that don't trade. With no proof in the notes, it isn't counted.
- Shares of other companies are never added. Shares inside a marketable line come out when the
  notes prove the split: debt securities + shares = the line (Alphabet: $118,380M + $90,384M, of
  which $75.2B is SpaceX; Meta: $68,102M + $3,125M).
  So the figure can be lower than a company's own "cash, cash equivalents and marketable
  securities": Meta's Q3 2026 release says $82.45B ($11,222M of cash + $71,227M of marketable
  securities), and FinModel counts $79.32B, without the $3,125M of shares.
- Left out: restricted and segregated investments, equity method and strategic stakes, trusts, and
  bonds held against policies, annuities, bank deposits or repurchase agreements (GE, Cigna).
- A total stored as short-term isn't counted again through its long-term part (Ionis).
- Health insurers (Managed Health Care, and CVS): only bonds due within a year count. Long-term
  investments never do, because they partly back medical claims (`insurerSecurities`, and
  `insurerCash` at page load).
- Shares of other companies are kept in `traits.ownedStock`, for the "Not counted" line.

Each value keeps its source filing and tag, like every other figure.

## Dividends

- Dividends declared per share: CommonStockDividendsPerShareDeclared, then
  CommonStockDividendsPerShareCashPaid. Quarterly values come from 10-Qs; Q4 = full year −
  9-month YTD when not reported (marked derived).
- Total dividends paid: PaymentsOfDividendsCommonStock, PaymentsOfDividends,
  PaymentsOfOrdinaryDividends. They are the same cash-flow line, so when no single tag
  has both the full year and the year-to-date (Costco: the year as
  PaymentsOfDividendsCommonStock, quarters as PaymentsOfDividends), the TTM takes the
  year from one tag and both year-to-date figures from another — only when nothing is
  negative, the year is at least last year's year-to-date, and the year's tag, where it
  also reports last year's year-to-date, agrees within 2% (BNY and Venture Global's
  PaymentsOfDividends include preferred dividends; they aren't combined). A negative
  dividends-paid TTM (a sign error: Crown Castle's 2025 10-K) isn't used. When the
  latest TTM doesn't end on the TTM row's date, the preferred TTM that does is used.
  DividendsCash and PaymentsOfCapitalDistribution aren't read: the first is dividends
  declared (Costco's quarter with its $30 special declared shows $13.97B), the second
  includes preferred dividends (Public Storage). Without a dividends-paid TTM, the app
  uses dividends per share × shares.
- Both are stored in `financials` with source filing and tag. 10 years of annual and
  quarterly dividends per share, each with its filing, are kept in
  `company_metrics.dividend_history` (financials keeps 8 quarters for every field).
- Share repurchases: PaymentsForRepurchaseOfCommonStock, then PaymentsForRepurchaseOfEquity.
  Stock issued: ProceedsFromIssuanceOfCommonStock, then ProceedsFromStockOptionsExercised.
  Both are stored in `financials` (10 years, with source filing and tag) and as `_ttm` in
  `company_metrics`. Net buybacks = repurchases − stock issued.
- Dividend yield = dividends paid (last 12 months) ÷ market cap. Payout ratio = dividends
  paid ÷ net income. Dividend growth is per share, split-adjusted (see docs/valuation.md).

## Check against the 10-K and 10-Q (December 2026)

Every S&P 500 company's sales, net income, operating cash flow, capital spending, debt, cash,
shares, dividends and buybacks were compared with the lines printed in its latest 10-K and 10-Q
(SEC financial statement data sets). The rules that came out of it apply to every company; amounts
are in `lib/market/filingFigures.test.js`.

- **Last 12 months** (`xbrl.js`): the year-to-date can be any length (PepsiCo counts 36 weeks); a new
  company's or changed year is put together from reported periods (`stitchedTtm`); a company can use
  one tag in the 10-K and another in the 10-Q when both agree where they overlap (`switchTags`);
  last year's part is the restated one only when the 10-K restated its own prior year (`yearMovedToo`);
  a line with nothing in the last full year counts as zero for it (`zeroYear`).
- **Capital spending** (`spendingLines.js`): software, equipment leased to customers, wells and a
  utility's construction count when they are lines of their own.
- **Sales** (`revenueTotals.js`): net of interest, a bank's interest and other income together,
  a utility's regulated total, and a landlord's rent beside its fees.
- **Dividends and buybacks** (`shareholderCash.js`): common shareholders only, minus signs dropped,
  rounded text figures and partial figures left out, wrongly tagged lines by company.
- **Note figures** (`noteOnly.js`) and **own tags** (`pipeline/extension-tags.json`): by company.
- **Debt and cash** (`statedDebt.js`): the balance sheet page replaces tags that count a line twice,
  and the cash flow statement's total that includes restricted cash.
- **Finance leases** (`yearEndLeases.js`): a company that states them only in its 10-K (Costco,
  McDonald's, Meta) has the latest year-end figure added to its latest debt, and the debt line says
  which date it is from (`traits.financeLeases.asOf`). When a debt tag is named "and capital leases"
  but the 10-K puts the leases in other lines (L3Harris, Occidental, GE Vernova), they are added.
