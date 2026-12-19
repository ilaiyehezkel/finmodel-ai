# Price source test: financials.dev and Narwhal API vs Finnhub

Test only. Nothing here is shown to users, nothing is saved, Finnhub stays the price source, and no AI was called.

Run on 2026-12-19. Finnhub close compared: the one stored in `prices` (2026-12-18). A difference is only measured when the source's price is from the same trading day.

Sample: 200 companies by market value, 50 per group, with fixed picks BRK-B (share class), GOOGL (share class), GOOG (share class, not in our database), ONC (ADR), ARCC (BDC).

## financials.dev

Daily bars (`/v2/companies/{ticker}/prices`): the last bar's close and date.

| Group | Covered | Same day | 1 day older | Older | Compared | Median diff | Worst diff |
|---|---|---|---|---|---|---|---|
| Top 100 | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 1.39% |
| Ranked 101-500 | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 0.00% |
| Ranked 501-1,500 | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 0.04% |
| Smaller (1,501+) | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 1.08% |
| All | 100% (200/200) | 200 | 0 | 0 | 200 | 0.000% | 1.39% |

10 largest differences:

| Ticker | Group | Source | Date | Finnhub | Diff |
|---|---|---|---|---|---|
| GOOG | Top 100 | 282.49 | 2026-12-18 | 278.61 | 1.39% |
| GYGY | Smaller (1,501+) | 0.23 | 2026-12-18 | 0.2325 | 1.08% |
| TNYA | Smaller (1,501+) | 0.231 | 2026-12-18 | 0.2314 | 0.17% |
| DBGI | Smaller (1,501+) | 0.117 | 2026-12-18 | 0.1171 | 0.09% |
| ABOS | Smaller (1,501+) | 0.205 | 2026-12-18 | 0.2051 | 0.05% |
| ABCL | Ranked 501-1,500 | 11.71 | 2026-12-18 | 11.705 | 0.04% |
| LOCL | Smaller (1,501+) | 0.572 | 2026-12-18 | 0.5721 | 0.02% |
| BRK-B | Top 100 | 576.17 | 2026-12-18 | 576.17 | 0.00% |
| GOOGL | Top 100 | 282.49 | 2026-12-18 | 282.49 | 0.00% |
| HD | Top 100 | 332.2 | 2026-12-18 | 332.2 | 0.00% |

Not covered (0): none.

Fixed picks:

- BRK-B (share class): 576.17 on 2026-12-18, same day, diff 0.00%
- GOOGL (share class): 282.49 on 2026-12-18, same day, diff 0.00%
- GOOG (share class, not in our database): 282.49 on 2026-12-18, same day, diff 1.39%
- ONC (ADR): 447.92 on 2026-12-18, same day, diff 0.00%
- ARCC (BDC): 17.92 on 2026-12-18, same day, diff 0.00%

## Narwhal API

Batch latest price (`/v1/equities/prices`, 50 per request): the latest price and its time.

| Group | Covered | Same day | 1 day older | Older | Compared | Median diff | Worst diff |
|---|---|---|---|---|---|---|---|
| Top 100 | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 0.00% |
| Ranked 101-500 | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 0.00% |
| Ranked 501-1,500 | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 0.04% |
| Smaller (1,501+) | 100% (50/50) | 50 | 0 | 0 | 50 | 0.000% | 1.08% |
| All | 100% (200/200) | 200 | 0 | 0 | 200 | 0.000% | 1.08% |

Market session reported with the price: closed 200.

10 largest differences:

| Ticker | Group | Source | Date | Finnhub | Diff |
|---|---|---|---|---|---|
| GYGY | Smaller (1,501+) | 0.23 | 2026-12-18 | 0.2325 | 1.08% |
| TNYA | Smaller (1,501+) | 0.231 | 2026-12-18 | 0.2314 | 0.17% |
| DBGI | Smaller (1,501+) | 0.117 | 2026-12-18 | 0.1171 | 0.09% |
| ABOS | Smaller (1,501+) | 0.205 | 2026-12-18 | 0.2051 | 0.05% |
| ABCL | Ranked 501-1,500 | 11.71 | 2026-12-18 | 11.705 | 0.04% |
| LOCL | Smaller (1,501+) | 0.572 | 2026-12-18 | 0.5721 | 0.02% |
| BRK-B | Top 100 | 576.17 | 2026-12-18 | 576.17 | 0.00% |
| GOOGL | Top 100 | 282.49 | 2026-12-18 | 282.49 | 0.00% |
| GOOG | Top 100 | 278.61 | 2026-12-18 | 278.61 | 0.00% |
| HD | Top 100 | 332.2 | 2026-12-18 | 332.2 | 0.00% |

Not covered (0): none.

Fixed picks:

- BRK-B (share class): 576.17 on 2026-12-18, same day, diff 0.00%
- GOOGL (share class): 282.49 on 2026-12-18, same day, diff 0.00%
- GOOG (share class, not in our database): 278.61 on 2026-12-18, same day, diff 0.00%
- ONC (ADR): 447.92 on 2026-12-18, same day, diff 0.00%
- ARCC (BDC): 17.92 on 2026-12-18, same day, diff 0.00%

## Calls used

- financials.dev: 200 counted calls of the 250 free a day.
- Narwhal: 4 batch requests, 200 prices billed, about $0.40 of the $10 free a month.

## Share classes: financials.dev can't price GOOG

financials.dev looks a ticker up as a company and returns that company's main listing. Asked for GOOG (Alphabet Class C), it returned the GOOGL bar (`listing.id: XNAS:GOOGL`, close 282.49) without any error; the GOOG close was 278.61. An exchange-prefixed id (`XNAS:GOOG`) is refused with 400. So for any company with two listed classes, only the main one can be priced, and asking for the other gives a wrong price silently. Narwhal takes listing ids (`XNAS:GOOG`, `XNYS:BRK.B`) and priced GOOG correctly. Our database stores one ticker per company, and the other 199 sample companies matched exactly, but the risk stays for any company where our ticker isn't the main class.

The other differences above 0.02% are penny stocks where the source rounds to 3 decimals and Finnhub to 4 (GYGY 0.23 vs 0.2325). They aren't real disagreements.

## How many companies a day each free plan could cover

Model: fetch a price the first time someone opens a company that day, save it, and reuse it for the rest of the day. Each newly opened company costs one call; repeat views cost nothing.

| | financials.dev Free | Narwhal free credit |
|---|---|---|
| Allowance | 250 calls a day, 10 a minute | $10 a month = 5,000 prices, 50 requests a minute |
| Distinct companies a day | up to 250 | about 160 (5,000 ÷ 31), more on some days if others are quiet |
| Bursts | an 11th new company in one minute has to wait; free capacity is shared, so calls can get 503 at busy times | 50 a minute |
| Refreshing all 4,075 every night | not possible (16 days of quota) | not possible ($8.15 a night, about $180 a month) |

This test used 200 financials.dev calls (plus 3 to check the GOOG result) and 200 Narwhal prices ($0.40).

## What we'd have to do to show their prices publicly

**financials.dev** (terms effective 2026-12-10):
- Showing prices on our site is allowed on every plan, Free included, commercial use included.
- No attribution is required. We may not present the data as coming officially from an exchange or as licensed from a particular provider.
- We may store copies to run the site. No time limit is stated.
- We may not resell it or pass it on through our own API, feed, bulk export or dataset. A user's own report (PDF, CSV) is fine.
- Their terms say they hold no exchange licence and the original sources keep their rights; some uses (they name investment products) may need our own licences.

**Narwhal API** (terms updated 2026-11-30):
- Showing prices on our site is allowed, commercial use included.
- On any day the account holds no paid credit (free credit only), every page that shows their data needs a visible link reading "Data by Narwhal API" to https://narwhalapi.com. With paid credit, no attribution is needed.
- We may store a copy to run the site. No time limit is stated.
- We may not resell it, run our own feed, API, export or dataset from it, or build a competing data product. Our backend may serve only our own site and must not let others fetch the data from it.
- Their terms say source conditions apply on top and are listed on /methodology; that page sets none for stock prices and doesn't name the price provider. The stocks docs say prices are live for every account.

## Recommendation

Neither as a replacement for the nightly Finnhub refresh: neither free plan covers 4,075 companies a day.

If we add a price fetched when a company is opened, **Narwhal**:
- It matched Finnhub exactly on every one of the 200 companies apart from penny-stock rounding, including GOOG, BRK.B, an ADR and a BDC.
- It names listings exactly, so share classes are right; financials.dev silently returns the wrong class for GOOG.
- Its batch endpoint (50 per request) suits a nightly refresh if we ever pay: about $180 a month at $2 per 1,000 prices. financials.dev Starter ($19 a month, 100,000 calls) would be cheaper for that, but only with a fix for share classes.
- The cost on the free credit: the "Data by Narwhal API" link on every page that shows a price, and about 160 new companies a day.
