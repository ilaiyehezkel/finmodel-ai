# Valuation feature

"A tool to help you estimate what a company may be worth using several common methods."
Results say only whether the current price is below, within, or above an estimated range.
Every result shows the disclaimer, its data sources, and as-of dates.

Code: `lib/valuation/` (calculations, wording, assumptions, data loading, saving, Excel) and
`app/valuation/` (pages). Explanation text for each method is in `lib/valuation/content.js`.

## Access (allowlist)

The list of emails that may use Valuation lives in one place: the database table
`public.valuation_allowlist` (migration `20261214000000_valuation_allowlist.sql`). The function
`public.can_use_valuation()` returns true when the signed-in user's confirmed email is on it, and
both the database and the app use it:

- Database: the market tables (`companies`, `financials`, `filings`, `xbrl_tags`, `prices`,
  `company_metrics`, `sector_stats`, `pipeline_runs`) are readable only when it returns true.
  The pipeline writes with the service role, which bypasses RLS.
- App: `lib/valuationAccess.js` calls it. `app/valuation/layout.js` shows a "Valuation is coming
  soon" page to everyone else, and every `/api/valuation` route returns 403
  (`code: "valuation_unavailable"`). Any error counts as no access. While the public beta is on
  (below), signed-in users get in too, for S&P 500 companies only.

To give someone access, run in the Supabase SQL editor:
`insert into public.valuation_allowlist (email) values ('name@example.com');`

Modeling is open to everyone. The public home page shows only methods built from SEC figures
alone (DCF, DDM, Total Payout), with per-share values on the SEC cover-page share count and
tickers ranked by SEC revenue, so nothing on it is derived from market prices
(`npm run showcase` rebuilds it).

### Public beta switch

Migration `20261228000000_valuation_beta.sql`. **Ships off.** One row,
`public.valuation_settings.beta_open`, opens valuation to every signed-in user for S&P 500
companies only. The switch is on `/admin/status`, or in the SQL editor:

```sql
update public.valuation_settings set beta_open = true, updated_at = now() where id = 1;   -- on
update public.valuation_settings set beta_open = false, updated_at = now() where id = 1;  -- off
```

- **How access is decided** (`lib/valuationAccess.js`), on every request: `can_use_valuation()`
  says yes → `full` (every company, switch on or off). Otherwise `valuation_beta_access()`
  (switch on, signed in, confirmed email) → `beta`. Otherwise, or on any error, or before the
  migration is applied → `none`, as before.
- **Off is immediate.** The row is the only copy. Nothing in the server, Next's fetch cache or
  the browser remembers "on"; a refused request also deletes the browser's saved company data.
  A page already open keeps what it shows until its next request, and an AI read that had
  already started finishes.
- **S&P 500 only.** `lib/sp500.js` lists the index by CIK and ticker, with its sources and date.
  Every route that takes a company calls `companyBlocked()` with the ticker before loading and
  with the stored CIK after. A route that names no company is refused for beta users. Pages do
  the same in `ValuationShell` and show "Coming soon to the beta". Search lists other companies
  by ticker and name only, and doesn't open them.
- **Keep the list current** when S&P changes the index (every quarter, and after mergers).
- **Database policies.** `can_use_valuation()` still guards the market tables and is unchanged,
  so beta users can't read them with the public key. The routes read with the secret key
  (`marketReader`). Only a user's own notes (`management_views`, `moat_views`) are opened to
  beta users, own rows only, while the switch is on. `saved_valuations` was always own rows.
- **Page text** follows the switch and the visitor: `lib/valuationBeta.js`.
- **Tests:** `lib/valuationBeta.test.js` runs the real route files with the switch off, on, before
  the migration and with the database down. A new route needs a row there.

### Beta notice and problem reports

`ValuationShell` shows the beta notice and "Report a problem" on every valuation, moat and
management page. Reports go through `/api/valuation/report` to `public.problem_reports` (page,
company, method, message, user, time; service role only) and are listed on `/admin/status`.
Limits: 2,000 characters, 5 in ten minutes and 20 a day per user. They are deleted with the
account. There is no automatic deletion by age.

## Data

- Company, metrics and peer statistics come from the Phase 2 tables (`companies`,
  `company_metrics`, `financials`, `sector_stats`), read as the signed-in user.
- **Price** is the previous trading day's close from Narwhal API, fetched when the company is
  opened ("Closing price on [date]", with the "Data by Narwhal API" link). Market cap, the
  multiples and the P/E, EV/EBITDA and EV/Sales peer statistics are rebuilt from Narwhal
  closes, so price × shares stays consistent. Peer groups for those statistics are at most the
  20 largest peers by SEC revenue. The stored Finnhub price and everything built on
  it are for admin use only and never reach a page. See `docs/market-data.md`, "Public prices".
- **Company names** are shown as people write them (`lib/valuation/companyName.js`):
  "COSTCO WHOLESALE CORP /NEW" → "Costco Wholesale". State and "/NEW" markers and trailing
  legal forms (Inc, Corp, Co, Ltd, PLC…) go; an all-capitals name is put in title case, with
  short vowel-less words (AT&T, CSX) and a few known spellings (JPMorgan, NextEra) kept.
  The SEC's legal name stays in `legalName`; AI prompts keep using it, so cached answers
  still match.
- **"Data by Narwhal API"** link: underlined, in the surface's price colour (7.2:1 on the
  dark product surface, 6.9:1 on the light one), never the browser's default blue.
- **Price-equivalent shares** = market cap ÷ price. For multi-class companies and ADSs this
  converts every class into units of the listed share.

## Comparison methods (no AI, free)

Peer group: the 20 largest companies by SEC revenue in the company's industry when at least 8
of its companies have a valid value for the multiple, otherwise the 20 largest in its sector
(`resolveBenchmark`), the company itself left out. Price-to-book (banks and insurers) is built
the same way on the server. Percentiles use linear interpolation
(Excel `PERCENTILE.INC`). Only positive multiples are included.

| Method | Multiple | Applied to | Equity value |
|---|---|---|---|
| Trailing P/E | P/E | net income, last 12 months | multiple × net income |
| EV/EBITDA | EV/EBITDA | EBITDA, last 12 months | multiple × EBITDA − total debt + cash |
| EV/Sales | EV/Sales | revenue, last 12 months | multiple × revenue − total debt + cash |
| Price-to-book (banks and insurers only) | market cap ÷ total equity, from the peer list | total equity | multiple × equity |

Low / base / high = the peer 25th percentile / median / 75th percentile.
Share price = max(equity value, 0) ÷ price-equivalent shares.

Skipped, with the reason shown: P/E when net income ≤ 0; EV/EBITDA when EBITDA ≤ 0;
DCF, reverse DCF, Model Forward P/E, EV/EBITDA and EV/Sales for banks and insurers
(`is_financial`); price-to-book for everyone else.

## DCF

`lib/dcf.js`, with the real latest figures as the base year:
- base revenue = revenue, last 12 months
- net debt = total debt − (cash and investments − cash owed to shareholders) on the latest
  balance sheet. Cash owed = dividends declared but not yet paid (`dividends_payable`), plus
  dividends that went ex-dividend after the balance sheet date and on or before the price
  date (from the financials.dev dividend list; only those declared after the balance sheet
  date when the company reports dividends payable, so nothing is counted twice). Costco's
  $13.3B special dividend: declared 2026-11-10, owed on the 2026-11-22 balance sheet,
  ex-dividend 2026-11-24, so the closing price no longer includes it but the cash still
  did. The same cash figure is used by the EV/EBITDA and EV/Sales bridges
  (`cashForValuation`, `lib/valuation/basics.js`).
- shares = price-equivalent shares

Forward rates: Claude proposes revenue growth (one rate per projection year), EBITDA margin, WACC and terminal
growth, from the company's historical ratios and its peer medians (no dollar figures are sent
or accepted). Bounds: growth −30% to 60%, margin −50% to 80%, WACC 5% to 16%, terminal growth
0% to 4% and at least 2 points below WACC. Anything outside the bounds, and any reason with a
dollar amount or banned wording, falls back to the history default.

History defaults (no AI; also used when the daily limit is reached):
- projection length: 5 years, or 10 when the 5-year revenue CAGR is above 8% and the company
  isn't a cycle company (below): fast 5-year growth may only be a rebound from a trough
- starting growth (December 2026, every company): the company's own recent growth, never the
  industry's. Sales over the last 12 months against the 12 months before, from the last 8
  quarters in `financials` (each about 3 months apart, the last ending where the TTM row
  ends; `recentGrowth`, `compute.js`, loaded as `c.recentGrowth`); else the latest fiscal
  year against the one before (10-K); 5% only when neither exists. Kept between −10% and
  30%. Growth then moves in equal steps to the industry's median revenue growth by year 5
  (latest year, `sector_stats`, sector when the industry is small; halfway to terminal
  growth when no median exists). The median only pulls growth down, never above the
  company's own start (`target = min(median, start)`, December 2026): when the median is
  higher, growth stays at the start through year 5. Honeywell (3.9%) and UnitedHealth
  (3.3%) stay at their own rate instead of rising toward 15.4% (Aerospace & Defense) and
  12.2% (Managed Health Care). The industry medians are latest-fiscal-year growth across
  every listed company in the industry, small ones included. A 10-year
  projection then eases to terminal growth by year 10; a 5-year one hands over to terminal
  growth after year 5. The old rule started from the 5-year CAGR, so UnitedHealth was
  modelled at 11.7% while its last 12 months grew 3.3%. The Assumptions tab shows the
  starting point and its source ("Starting growth (year 1)"; `extra.growthStart`). Guidance
  in filings isn't read as a number (it is free text, used only as context for AI-proposed
  rates), so it doesn't set the start.
- cycle companies (`isCycleCompany`): the Energy sector (oil, gas, coal, oil services; not
  pipelines, below), memory chip makers (`lib/valuation/memoryMakers.js`: Micron, Sandisk),
  Chemicals, Metals & Mining, and any company flagged cyclical by its own history (`flags`,
  `lib/valuation/traits.js`). With at least 7 fiscal years (`CYCLE_MIN_YEARS`, up to the
  last 10; `cycleAverages`):
  - growth: the trend through the yearly sales (least squares through the logarithm of
    sales), held for all 5 years, so neither a low year such as 2020 nor a high latest year
    sets it
  - starting sales: that trend line's sales at the end of the last 12 months, not the last
    12 months' actual sales (shown next to it), so the projection starts from neither a
    peak nor a low
  - EBITDA margin: the average of each year's (operating income + D&A) ÷ sales over the
    same years
  With fewer than 7 years, the ordinary rule with 5 years. Memory chip makers with fewer
  than 7 years get no DCF, reverse DCF or Forward P/E: today's profit may be a peak.
- pipelines and other midstream companies: sales mostly follow the price of the oil and gas
  they pass on, so growth comes from profit. Year 1 is the lower of the 5-year yearly growth
  of EBITDA (per share when lower) and what spending supports (terminal growth + capital
  spending beyond D&A ÷ the capital in the business; `fundedGrowth`), easing to terminal
  growth by year 5.
- a purchase that added more than 20% to sales in the last two years (`traits.deal`,
  `lib/valuation/deals.js`; `docs/market-data.md`, "Large purchases"): growth is the like-for-like
  rate worked out from the filing's pro forma sales; without it, growth before the deal, held
  to the industry median. When the last 12 months hold only part of a year of the bought sales,
  base sales are the filing's combined (pro forma) sales; when it gives none, the DCF, reverse
  DCF and Forward P/E aren't shown. Averages and trends use the years before the deal.
- outside owners (`traits.owners`): minority owners of subsidiaries (book value) are taken out
  of the value with net debt, for every company. In partnerships preferred units are too, and
  the value is divided by units ÷ the common units' share of profit, so the general partner's
  part isn't given to them. A partnership whose owners pay the tax, and that reports none, is modelled at 0%, so its
  value is before the tax its owners pay themselves.
- stock in other companies (`traits.ownedStock`) stays out. When it is worth at least 0.5% of
  the price, one line says so: "Not counted: about $X per share of stock it owns in other
  companies."
- EBITDA margin (except cycle companies) and D&A % from the last 12 months
- capex (`capexRate`): the average of capex ÷ revenue over the last 3 years up to the latest
  filing: the last 12 months and the two fiscal years before the latest one's (the last 3
  fiscal years when the 12 months end at the fiscal year end; fewer when that's all there
  is; D&A when nothing has it), for years 1–5. Fiscal years alone lag by up to a year:
  Alphabet spent 33.9% of sales in the 12 months to 2026-09-30, 16.1% averaged over its
  2023–2025 fiscal years. In a 10-year projection it then eases in a straight line toward D&A by
  year 10 (`capexFade` in `lib/dcf.js`), but never below D&A plus what that year's growth
  needs (`growthCapexPct`: after-tax operating profit × growth ÷ return on capital, less the
  working capital already charged), so spending can't fall to upkeep while sales still grow. This replaced (December 2026) the rule that set
  capex halfway between the last 12 months and D&A for every year, which understated
  heavy spenders (Alphabet's year-1 cash flow came out at more than twice its actual).
- After a spin-off with recast figures but no twelve months of cash flow for the remaining
  business yet (`docs/market-data.md`, "Spin-offs and recast figures"): D&A % and capex % are
  the shares of sales over the latest year-to-date on the new basis, and the EBITDA margin is
  the last 12 months' operating margin plus that D&A %. Honeywell, 9 months to 2026-09-30:
  D&A 4.7%, capex 2.5%, operating margin 19.4%.
- tax = income tax ÷ (net income + income tax), 0–35%, else 21%
- working capital (`workingCapitalRate`): the company's own history. Non-cash working
  capital at each 10-K year end = current assets − cash − short-term investments −
  (current liabilities − debt due within a year − dividends payable)
  (`workingCapitalHistory`, `lib/market/xbrl.js`, stored by the pipeline in
  `company_metrics.traits.workingCapital`, no column of its own). Rate = its change over
  the last 3 to 5 years ÷ the change in revenue over the same years (the yearly ratios
  averaged with each year weighted by how much revenue moved, so a flat year can't swing
  it), kept between −10% and +20% of each year's extra revenue (`nwcBasis: "growth"`); up to
  40% when sales at least doubled over those years, because the measure is then a solid one
  (Super Micro: 34.7%).
  10% when there are fewer than 4 year ends with current assets and liabilities (banks,
  insurers, most REITs) or revenue moved less than 5% over the window. Negative for
  businesses paid before they pay suppliers (Costco). Shown and editable on the
  Assumptions tab with the years it came from. Modeling keeps 1% of total revenue
  (`nwcBasis: "revenue"`, the default in `lib/dcf.js`).
- WACC from Damodaran's industry data adjusted for the company's debt (see "Discount rates");
  9% only when that isn't available
- terminal growth 2.5%, never above WACC − 2 points
- terminal reinvestment (`terminalRoic`): the terminal value is
  NOPAT(year N) × (1 + g) × (1 − g ÷ ROIC) ÷ (WACC − g): growing g a year takes reinvesting
  g ÷ ROIC of after-tax operating profit, instead of carrying the last year's capex and
  working capital forever. ROIC = FinModel's (`company_metrics.roic`: after-tax operating
  income ÷ (debt + equity − cash beyond operating cash; see "Return on invested capital"
  below)), capped at 25%; the WACC when it isn't
  available or isn't above g (new investment then earns what it costs, so growth adds no
  value). Shown and editable on the Assumptions tab.
- stock-based compensation is a real cost: it is inside the EBITDA margin (an operating
  expense) and is not added back. The DCF explanation page says so.
- the growth rule is the same for every company; nothing is tuned for one company.

`lib/dcf.js` projects as many years as there are growth rates (5 or 10; anything else is
treated as 5, so Modeling is unchanged). With `terminalRoic` the terminal value starts from
the last year's after-tax operating profit as above; without it (Modeling), from the last
year's cash flow. It is discounted from the last year. The Excel export has one column per
year, a capex % row with the easing formula, and the return-on-capital input in the
terminal value formula.

When the DCF base is under half the closing price (`DCF_GAP_RATIO`) or more than double it
(`DCF_GAP_HIGH_RATIO`), the result carries `extra.priceGap` (with `direction` "below" or
"above"), and the page shows right under the range: "This DCF base is X% of the closing
price" (or "N times the closing price"). "The current price assumes about Y% yearly sales
growth for 10 years, with the margins, spending and discount rate shown here. Sales grew Z%
a year over the last five years." Y is the reverse DCF with the DCF's own assumptions
(`priceGap`, `compute.js`). The line never says which number is right.

When more than 75% of the DCF's value is the present value of the terminal value
(`FAR_FUTURE_SHARE`; `farFuture`, `compute.js`), the result carries `extra.terminalShare`
and `extra.rateSensitivity`, and the page shows under the range: "Most of this value (N%)
comes from years far in the future, so small changes in the discount rate move it a lot.
With the discount rate 1 point lower the base would be $A at X%; 1 point higher, $B at Y%."

### Return on invested capital

One definition everywhere (`lib/market/investedCapital.js`): the Management page tile, the
DCF's terminal reinvestment, sector statistics, and the Moat page (which also adds operating
leases and averages the start and end of each fiscal year). Invested capital = equity + debt
− cash and investments beyond what the business needs: dividends declared but unpaid are
not spare cash, and operating cash, 2% of the year's sales (McKinsey's *Valuation*
convention), stays in. Subtracting all cash gave Costco 136% at 2026-11-22: $23.2B of cash,
$13.3B of it a declared special dividend, left $6.8B of capital. With the rule it is 35%
(latest balance sheet) and 29.6% for fiscal 2026 on the Moat page. Capital of zero or less
→ no return (not meaningful), on every page. Every figure names its period: "last 12
months" (12 months of profit ÷ the latest balance sheet: the Management tile, the Moat strip
before its numbers are in, the DCF's terminal reinvestment reason) or "fiscal 2026" (that
year's profit ÷ the average of its start and end: the Moat page), with the difference
explained in the tile's rule (`returnTile`, `PERIOD_RULE`, `grades.js`). The loader recomputes `roic` with the current
rule, so a stored figure from an older rule isn't shown before the next refresh.

### Comparison strip

Every result page has "How this compares with the other methods" (`lib/valuation/compare.js`,
`MethodCompare.js`): each method's base on its default assumptions (the page's own result
with the assumptions shown), its fit, and the closing price. Methods that don't apply
(no fit label, or Doesn't fit with no number) are left out. When the highest base is at
least twice the lowest (`DISAGREE_RATIO`), one sentence says methods answer different
questions and can give very different numbers. It never says which is right.

### Debt and leases

Total debt is borrowings plus finance leases. Operating lease liabilities are never debt:
their rent is an operating expense, so it is already inside EBITDA, operating cash flow and
the DCF's free cash flow; counting the lease liability as debt too would subtract it twice.
Finance leases are debt because their cost sits below EBITDA (depreciation and interest) and
their repayments are financing cash flows, so free cash flow never pays for them.

No `DEBT_OPTIONS` tag includes operating leases, and none of the 33 test companies had them
in debt (December 2026). Finance leases were mixed: counted for the companies whose debt
lines include them (`LongTermDebtAndCapitalLeaseObligations…`: Home Depot, Honeywell,
Caterpillar, Chevron, Coca-Cola, Union Pacific, Verizon, ExxonMobil, JPMorgan; Duke inside
its long-term debt lines) and left out for those that keep them under other liabilities:
Microsoft $71.0B (data-center leases, against $35.5B of borrowings), Oracle $10.5B, Walmart
$6.8B, Alphabet $3.7B, Apple $1.5B, McDonald's $2.4B (10-K), Costco $1.4B (10-K), NextEra
$1.1B (10-K), CoreWeave $0.65B, Realty Income $0.17B, Rivian $0.10B. `withFinanceLeases`
(`lib/market/xbrl.js`) now adds the reported finance lease liability when the chosen debt
lines have no lease tag and no lease-inclusive debt line is reported; the pipeline then
reads the latest 10-K's own statement of where the liability sits
(`FinanceLeaseLiability…StatementOfFinancialPositionExtensibleList`) and takes it back out
when that names a debt line (Duke). The second-source check compares borrowings alone when
financials.dev leaves the leases out (`traits.financeLeases`).

Low / high = the 25th / 75th percentile of all 25 prices in the 5×5 sensitivity grid
(WACC ±2 points, terminal growth ±1 point; `gridRange`); the lowest and highest cells are
`fullLow` / `fullHigh`, drawn as a faint "Full range of scenarios" band behind the range.
Base = the base-case price. If the base price
isn't positive, the result is skipped with an explanation.

## Discount rates (Damodaran)

`lib/valuation/discountRates.js`, attached to each company as `c.discount` when it loads.
No Finnhub data is used: no prices, market caps or market multiples of the company.

Source: Aswath Damodaran, *Cost of Equity and Capital (US)*, January 2026
(https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/wacc.html), with his
EV/EBITDA by industry and his list of companies in each industry. Stored in
`lib/valuation/damodaran/` (`us-2026-01.json`: the table, his risk-free rate 3.95% and equity
risk premium 4.46%, source and date; `us-tickers-2026-01.json`: US NYSE/Nasdaq tickers →
industry). To refresh each January: download `wacc.xls`, `vebitda.xls` and `indname.xls`
from his data page into an empty folder and run `node scripts/fetch-damodaran.mjs <folder>`.

Usage terms: his "Usage rules"
(https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datahistory.html#rules) put no
restrictions on use. Acknowledgement is welcome but optional ("If not, I will not lose any
sleep"); he asks to be left out personally when his data is used in legal disputes, and notes
it wasn't meant for public policy debates. FinModel credits him on the About page,
in each method's explanation, and with a source link next to every default rate.

1. Group: the industry he lists the ticker under; else our industry mapped to his
   (`INDUSTRY_MAP`; pipelines, `isMidstream`, use his oil and gas distribution group whatever
   their SIC code); a group with fewer than 10 companies is replaced by his US market
   average ("Total Market (without financials)", or "Total Market" for banks and insurers).
2. Debt share D ÷ (D + E), without prices: business value ≈ his industry EV/EBITDA × the
   company's EBITDA (last 12 months, SEC); E ≈ that − debt + cash and investments; capped
   0–80%. No positive EBITDA → the industry's own debt share (no adjustment).
3. Cost of equity: his industry beta unlevered at the industry D/E and relevered at the
   company's (β_L = β_U × (1 + 0.75 × D/E), his 25% marginal tax), then 3.95% + β_L × 4.46%.
   For lending and insurance groups (banks, insurers, brokers, asset managers and
   "Financial Svcs. (Non-bank & Insurance)") debt is part of the business, so his cost of
   equity is used as is.
4. WACC = (1 − D/V) × cost of equity + D/V × his industry pre-tax cost of debt × 0.75. Banks
   and insurers keep the industry's own WACC (DCF doesn't apply to them).
5. Both rates are kept between 5% and 16%; the explanation says when that applied.

At the industry's own debt share, steps 3–4 give exactly his published numbers (tested).
Each rate comes with a sentence such as "6.3%, based on the Beverage (Soft) industry average
cost of capital (Damodaran, January 2026), adjusted for KO's debt: about 14% of its
estimated value, against 17% for the industry." When Claude proposes rates, it receives this
rate and its explanation and is asked to start from it.

## Reverse DCF

Bisection on a constant growth rate g held for 10 years (`REVERSE_YEARS`; 5 until December
2026) in [−50%, 100%] until the DCF price equals the
current price (100 iterations, tolerance 1e-6 × price). If the price is outside what the
limits can reach, the result says "more than" / "less than" the limit. Skipped when the
steady-state free cash flow margin is not positive, because then growth doesn't raise value.
Shown next to the 5-year and 10-year revenue CAGR (fiscal years) and the peer median
revenue growth.

## Model Forward P/E

FinModel's projection, not an analyst forecast:
- year-1 EBIT = base revenue × (1 + g₁) × (EBITDA margin − D&A %)
- net income = (EBIT − interest expense, last 12 months) × (1 − tax), when positive
- EPS = net income ÷ price-equivalent shares

The range applies the peer P/E percentiles to that EPS.

## One-time items

Earnings for P/E (`lib/market/coreEarnings.js`, December 2026), the same rule for the
company and every peer behind the peer P/E (custom groups too, so it also feeds Model
Forward P/E and cycle-average P/E peer multiples):
- operating earnings = (operating income − interest expense) × (1 − tax rate); tax rate =
  income tax ÷ (net income + income tax), 0–35%, else 21% (dividing by operating income
  would count the tax on a one-time gain as tax on the business: Alphabet 34% vs 18%)
- net income more than 50% away from operating earnings (`ONE_TIME_SHARE`) → one-time items;
  operating earnings replace net income (`withCoreEarnings` clears EPS, so P/E = market cap
  ÷ operating earnings). Otherwise net income is kept.
- not checked: no operating income line (banks, insurers); operating earnings under 2% of
  sales (`MIN_OPERATING_MARGIN`; interest on cash can't be told from a gain: Marqeta). With
  no interest expense figure, operating earnings are an upper bound, so only net income
  far above them is caught (Honeywell).
- found among the 33 test companies and MA's peers: FIS (net income $3.46B, operating
  earnings $1.28B: a gain on its Worldpay stake; P/E 3.6 → 9.7), Alphabet ($235.7B vs
  $126.1B: gains on equity investments), Honeywell ($7.05B vs $3.45B). Every place that
  shows the adjusted figure says so in plain words with the source (`oneTimeHeadline`,
  `oneTimeNote`, `wording.js`): "Earnings exclude a one-time gain of $2.18B", on the P/E
  method's earnings row and "This company's P/E" row, the Valuation page's P/E tile, the
  cycle-average P/E's trailing P/E row, and the peer list ("1 of these companies' P/E
  uses earnings without a one-time item: FIS (…)"; `oneTime` on each peer member). Peers' income tax and interest expense come from their TTM
  `financials` rows (`coreRows`, `data.js`), read only for the 20 peers that are priced.

The warnings below (on the result page) still compare net income with operating income
after tax:

- operating income after tax = operating income × (1 − effective tax rate)
- net income > 1.5× that → large gains outside the main business (P/E may look lower)
- net income < 0.5× that → large one-time costs (P/E may look higher)
- company P/E more than 3× above or below the peer median → outlier warning

When a warning applies, P/E and Model Forward P/E also show the range recalculated with
operating income after tax in place of net income.

### In the DCF (December 2026)

- `lib/valuation/oneTimeItems.json`: costs and gains read from filings (acquired research,
  deal and integration costs, restructuring, write-downs, legal settlements, gains on
  selling a business), per company and period, each with its filing. They leave the operating
  margin for the last 12 months and each year of a cycle average. The result page lists
  every item with a link. Normal research, stock pay and amortization of bought
  intangibles stay in.
- Tax: the rate the company states without the items; else its own 12-month rate, unless
  that is below 0%, above 35%, or below 5% with one-time items, when the middle rate of the
  last five normal fiscal years is used, then 21%. Below 0% in three of five years (utilities
  with wind credits) is kept. Property trusts pay none.
- The list is tied to one set of 12 months. When a newer quarter arrives, the DCF shows
  "We're still checking this company's number." until the filing has been read and the entry
  updated (`staleItems`). **This happens every quarter for every company on the list.**

## Checked inputs, company by company (December 2026)

`lib/valuation/checkedInputs.json` replaces figures the SEC data has wrong or leaves out
(DuPont's 12 months after its split-off, preferred stock, operating profit that isn't
reported as a line). Each has the filing and the figure it replaced, and stops applying when
newer figures arrive. It is applied in `loadCompany`; the database isn't changed.

Related lists, all with the reason next to each entry:
- `companyClass.js`: brokers and firms with an insurer (no DCF), Tesla's unearned award shares.
- `marketPower.js`: power sold at market prices uses the whole-market discount rate, not the
  regulated utilities'.
- `memoryMakers.js`: `NOT_A_CYCLE` and `COMPARABLE_SINCE` (years before a split-off).
- `checkedDcf.js`: `STILL_CHECKING` hides a number nobody could explain.

A DCF is also hidden when debt is 90% or more of the business's value, and is never "Best fit"
at more than 3 times the price. That label changes, the number doesn't.

## Summary

The latest run of each method per company is kept in the browser. The football field shows
each method's low–high bar, a base tick, and the current price. Agreement: if the highest low
is at or below the lowest high, all ranges overlap; otherwise the note gives the ratio of the
highest to the lowest base estimate.

## AI usage

Only the assumption proposal calls Claude, and it counts as one AI message toward the daily
limit. Comparison methods, editing assumptions, saving, the summary and Excel are free.
Assumptions are shared across DCF, reverse DCF and Model Forward P/E for the same company
within a browser session, so one AI message covers all three.

## Dividend discount model (two-stage)

- D0 = dividends declared per share over the last 12 months (× ADS ratio for ADSs; for
  several share classes, total dividends paid ÷ price-equivalent shares)
- D_t = D0 × (1 + g1)^t for years 1–5
- terminal value at year 5 = D5 × (1 + g2) ÷ (r − g2)
- value = Σ D_t ÷ (1 + r)^t + terminal value ÷ (1 + r)^5
- r = cost of equity. If r ≤ g2 the result is an error, not a number.

Low / high = 25th / 75th percentile of all valid cells of a 5×5 grid (cost of equity ±1 and
±2 points × long-term growth ±0.5 and ±1 point); lowest / highest = full range of scenarios. Claude proposes g1, g2 and r from the
dividend history and payout ratio (bounds: g1 −10% to 25%, g2 0–4% and at least 2 points
below r, r 5–16%). History defaults: g1 = 5-year dividend growth clamped 0–12%,
r = Damodaran cost of equity (see "Discount rates"; 8.5% when unavailable), g2 = 2.5% but
never above r − 2 points. Shown with each result: dividend yield, payout ratio, and 5- and 10-year
dividend growth. Used for banks and insurers too.

## Total Payout Model (two-stage)

Same structure, grid and bounds as the DDM, but the starting payment is everything returned
to shareholders:

- payout per year = dividends paid + share repurchases − stock issued, last 3 fiscal years
- starting payout = their plain average, or, when buybacks changed a lot, a weighted average
  with weights 1/6, 2/6, 3/6 (oldest to newest). "A lot": the newest year's buybacks are at
  least 2× or at most ½ the oldest year's, and buybacks were at least 25% of the cash returned
  over the 3 years (`payoutWeighting` in `lib/valuation/traits.js`). The result shows the
  weighting, both buyback figures and the plain average.
- payout per share = starting payout ÷ price-equivalent shares
- Shown with each result: payout per share, share of cash returned as dividends, payout
  ratio (cash returned ÷ net income) and payout yield.
- Claude's bounds: g1 −10% to 20%, g2 0–4%, r 5–16%. History defaults: g1 = 5-year revenue
  growth clamped 0–8% (4% without history), r = Damodaran cost of equity (8.5% when
  unavailable), g2 = 2.5% but never above r − 2 points.

## Justified price-to-book (banks and insurers): residual income

`residualIncome` in `lib/valuation/compute.js`:

- ROE₀ = 5-year average of net income ÷ average(opening, closing) equity, from SEC figures
  (needs at least 3 years and ROE > 0). B₀ = book value per share = total equity ÷ shares.
- Long-run ROE L = the industry's median 5-year ROE (`roe_5y` in `sector_stats`, built by the
  pipeline from each company's `traits.roeAvg5`; the sector when the industry has fewer than 8
  companies), but at least r. With no median, L = r.
- ROE_t = ROE₀ + (L − ROE₀) × t ÷ 10 for t = 1…10; B_t = B_{t−1} × (1 + g);
  residual income_t = (ROE_t − r) × B_{t−1}.
- After year 10 the industry-level excess return continues, growing at g:
  terminal value at year 10 = (L − r) × B₁₀ ÷ (r − g) (zero when L = r).
- value = B₀ + Σ residual income_t ÷ (1 + r)^t + terminal value ÷ (1 + r)^10.
  Fair P/B = value ÷ B₀. Error if r ≤ g with L > r; skipped if the value isn't positive.
- Defaults: r = Damodaran cost of equity (10% when unavailable); g = 2.5%, never above
  r − 2 points. Claude may propose g (0–5%) and r (6–16%) with reasons; never ROE or book value.
- Low / high = 25th / 75th percentile of a 3×3 grid (lowest / highest = full range of
  scenarios): L ± 2 points (around r when there is no
  median; each cell still floored at its r) × r ± 1 point.
- The result shows the industry median used, each year's ROE, the present value of each
  year's excess return, the value after year 10, and book + both sums. The Excel sheet has every
  year and the terminal value as live formulas.
- Preferred stock is included in equity where the filing does not split it out.

## Guidance, news and citations (AI assumptions)

When Claude proposes rates for the DCF, DDM, Total Payout or Justified P/B, it also reads short
excerpts (`lib/valuation/guidance.js`, cached by `lib/valuation/guidanceStore.js`):

- the latest earnings release (EX-99.1 of the latest 8-K with Item 2.02),
- outlook and guidance passages from the MD&A of the latest 10-K or 10-Q,
- Finnhub headlines only when asked for (`{ news: true }`), which no public page does:
  Finnhub is for admin use only. When asked: up to 6 headlines from the last 30 days that
  name the company (ticker, or the company name in the first four words), excluding
  analyst calls.

Only sentences about outlook, guidance, growth, margins, capital spending, dividends,
buybacks and major events are kept (at most 5 per filing, 1,200 characters). Excerpts are
cached per company per filing (and news per day) in memory and, when the server has
`SUPABASE_SECRET_KEY`, in the `guidance_excerpts` table (service role only).

Every proposed rate cites a source: an excerpt (S1, S2… with its link), the SEC history
(EDGAR filing index), peers, or the FinModel default. A company guidance quote is shown
next to the rate only if it appears word for word in the cited excerpt. Excerpts only
inform rates: every financial figure still comes from SEC XBRL data.

## Cycle-average P/E

- average net margin = mean of net income ÷ revenue over the last 10 fiscal years (at least 7)
- profit at the average margin = average net margin × revenue (last 12 months)
- cycle-average EPS = that ÷ price-equivalent shares; cycle-average P/E = price ÷ that EPS

The range applies the peer P/E percentiles to profit at the average margin.

## Method fit

Every method gets **Best fit**, **Use with caution** or **Doesn't fit**, with a one-sentence
reason, from fixed rules over measured traits. No AI. Computed in the pipeline
(`company_metrics.traits`, `company_metrics.method_fit`) and again in the app with the same
code (`lib/valuation/traits.js`, `lib/valuation/fit.js`) from the stored yearly rows, so a
rule change applies before the next refresh (`lib/valuation/data.js`; the stored traits that
need the filings themselves, such as the spin-off and recast, are kept).

### Traits (fiscal years with figures, up to the last 10)

The fiscal years used: rows with revenue, operating income or net income. A year without
any of them (for example the years before a spin-off that the recast doesn't cover) is
**unknown**: never a loss, a year without a dividend, or a year without cash returned. A
"fiscal year" ending less than 300 days after the previous one is a transition period
(a change of fiscal year end, e.g. BRT's three months to December 2018) and isn't counted.
"Last 5 years" means the last 5 fiscal years counted back from the newest one with figures,
so a missing year shortens the list instead of reaching further back.

| Trait | Formula |
|---|---|
| History | number of fiscal years with figures in the last 10, and how many years in that span have none |
| Profitable | operating income > 0 (net income where no operating income is reported, e.g. most banks and insurers) over the last 12 months; and, of the last 5 fiscal years, how many have a profit figure, how many a profit and how many a loss. Non-operating gains and losses don't count. |
| Margins | operating and net margin, last 12 months; average net margin over 10 years |
| Margin swing | standard deviation of yearly operating margin (at least 5 years) |
| Revenue declines | years with revenue down more than 10%, and years with revenue up; worst yearly change (only between consecutive fiscal years, so a gap isn't read as one year's change) |
| Capital intensity | capital spending ÷ revenue, average of the last 3 fiscal years |
| Growth | revenue growth per year over 3 and 5 fiscal years (unknown when the starting year is missing) |
| Dividends | fiscal years with a dividend and fiscal years with figures (last 3, last 10); cuts of more than 10% per share; payout ratio = dividends paid ÷ net income (last 12 months; when only dividends per share are reported, dividends per share × shares); 5- and 10-year growth of dividends per share. Special dividends: a fiscal year's dividend per share more than twice both neighbouring years' (the latest year: more than three times each of the two before) is a special year; cuts and growth use its regular estimate (between its neighbours, or the year before grown at the rate before that). The last 12 months count as special when the latest year is special and the 12 months are still over twice its regular estimate, or, before the 10-K, when dividends paid are more than twice each of the last two years' and twice dividends per share × shares (Costco's $13.3B special, December 2026). The payout ratio and the DDM's starting dividend then use the regular part |

Dividends per share are adjusted for stock splits: a drop of more than 40% per share while
total dividends paid fell less than 20% is treated as a split, and earlier years are
divided by the implied ratio (AAPL and NEE 4-for-1, PGR).

### Flags

| Flag | Rule |
|---|---|
| Short history | fewer than 5 fiscal years |
| Cyclical | not short history, average 10-year net margin > 0, and either (margin swing ≥ 4 points and a year with revenue down ≥ 15%) or 3+ years with revenue down more than 10% and at least one year with revenue up (declines alone are a shrinking business, not a cycle) |
| Unsteady margins | not cyclical, margin swing ≥ 6 points |
| Unprofitable | operating loss over the last 12 months |
| High growth | 3-year revenue growth ≥ 20% a year |
| Early growth | unprofitable, or high growth with operating margin (net margin for banks and insurers) under 5% |
| Consistent profit | profit figures for each of the last 5 fiscal years, a profit in each, and in the last 12 months |
| Dividend payer | dividends in each of the last 3 fiscal years and payout under 100% |
| Mature dividend payer | dividend payer, consistent profit, not cyclical, not high growth, dividends in 8+ of 10 years, payout ≥ 30% |
| Capital heavy | capital spending ≥ 15% of revenue |

### Rules (checked in this order for each method)

- **Price-to-book** (banks and insurers only): Best fit.
- **Trailing P/E**: unprofitable → Doesn't fit; net loss (even with operating profit) → Doesn't fit; cyclical → caution; a loss in 2+ of the last 5 years → caution;
  profit figures for fewer than 4 of the last 5 years → caution, saying so ("There are yearly
  profit figures for only three of the last five years ... too few years to tell"); unsteady
  margins → caution; high growth → caution; else Best fit.
- **Model Forward P/E**: bank/insurer → Doesn't fit; unprofitable with no operating profit →
  Doesn't fit; cyclical, early or high growth, a loss in 2+ of the last 5 years, profit
  figures for fewer than 4 of them, or unsteady margins → caution; else Best fit.
- **Cycle-average P/E**: fewer than 7 years → Doesn't fit; average margin ≤ 0 → Doesn't fit;
  cyclical → Best fit; otherwise caution.
- **EV/EBITDA**: bank/insurer → Doesn't fit; EBITDA ≤ 0 → Doesn't fit; operating loss →
  caution; capital heavy → caution; otherwise Best fit.
- **EV/Sales**: bank/insurer → Doesn't fit; early growth → Best fit; otherwise caution.
- **DCF**: bank/insurer → Doesn't fit; unprofitable, cyclical, high growth, unsteady margins
  or short history → caution; consistent profit → Best fit; otherwise caution, with the reason:
  a loss year, years without profit figures, or no profit figure for the last 12 months.
- **Reverse DCF**: bank/insurer → Doesn't fit; early growth → Best fit; cyclical → caution;
  otherwise Best fit.
- **DDM**: not paid in each of the last 3 years (years without figures are said to be
  missing, not counted as years without a dividend), dividends ≥ profit, or payout under 25% (most value reaches shareholders through buybacks) → Doesn't fit;
  bank/insurer (business development companies say so in their own words) or mature dividend payer → Best fit; otherwise caution (cyclical, payout
  25–30%, or a short or uneven record). A Best fit becomes caution when dividends were
  under 60% of cash returned (dividends + buybacks) over the last 3 years: "Returns most of
  its cash through buybacks, which a dividend model misses."
  A Best fit also becomes caution when, over the last 3 fiscal years, dividends exceeded
  net income (each year's cash actually paid; dividends per share × shares only for a
  year without that figure, since it overstates companies whose large holders waive
  their dividends), or when dividends are **waived**: the dividend per share × all shares
  is more than net income over the last 12 months but the cash paid is less, per share ×
  shares is 1.3 to 20 times the cash paid in the 12 months and in each of the last fiscal
  years with both figures, and the 10-K cover's public float is at most 60% of the market
  value with the share paid no more than 25 points above it (TFS Financial: $1.17 a share
  against $0.36 of profit per share; $61.7M paid against $100.7M of profit; 18% public).
  The reason gives the figures.
  **Which profit**, for this check and for the payout ratio above (dividends ÷ profit over
  the last 12 months, "paying out more than it earns", the 25% and 30% payout limits)
  alike (`traits.js` `profitMeasureFor`, `dividendsVsProfit3`, `ttmProfit`):
  - **REITs** (industry REITs: SIC 6798, plus REITs with another SIC code listed in
    `pipeline/sector-overrides.json`) → **funds from operations** as Nareit defines it.
    **The company's own reported figure comes first**, attributable to common shareholders,
    never core, adjusted or AFFO (`lib/market/ffoTables.js`, `ffo.js` `reportedFfo`: read
    from the 10-Q, 10-Ks and earnings releases; see `docs/market-data.md`). When it covers
    partnership units too and the dividends paid don't, the units' part comes off, one
    answer per company from its last three years (`traits.js` `dividendsIncludeUnits`;
    Prologis: 1.02 shares and units per share). Only when no figure can be read is it
    worked out, and the page and the reason call it **our estimate**:
    net income + real estate depreciation and amortization + impairment write-downs of
    real estate − gains (losses) on property sales, year by year and for the 12 months.
    A REIT's net income is cut by depreciation on buildings that usually hold their value.
    D&A is the usual figure, else the one hotel REITs tag as an operating cost
    (`CostOfGoodsAndServicesSoldDepreciationAndAmortization`). Gains: the first of
    `GainsLossesOnSalesOfInvestmentRealEstate`, `GainLossOnSaleOfProperties`, … reported
    (`concepts.js` `PROPERTY_SALE_GAINS`), else the REIT's own tag read from its latest 10-K
    and 10-Q (`ffo.js` `reitOwnFacts`; Prologis, whose standard tag stops in 2017). One line
    for gains less impairments replaces both (`GAINS_NET_OF_IMPAIRMENTS`); gains on a change
    of control are added (`CONTROL_GAINS`). Over 12 months a missing piece counts as zero.
    Development gains stay in, as Nareit has it. Impairments: `ImpairmentOfRealEstate`, else
    long-lived asset impairments, else the Schedule III write-downs, else
    `AssetImpairmentCharges` less any goodwill impairment (`REAL_ESTATE_IMPAIRMENTS`).
    A filing whose comparatives are the exact negatives of earlier filings' figures for
    gains or impairments is flipped back (`xbrl.js` `alignSigns`; Camden's 2026 10-Qs).
    A REIT whose 3-year D&A is under 5% of its dividends owns little property (mortgage
    REITs, VICI's leases): its FFO is its net income, and it's described as net income.
    **Backstop, for our estimate only** (a figure the company reports is kept): when FFO is more than 1.5 times operating cash flow over the last 12
    months or over the last three fiscal years (or FFO is positive and operating cash
    flow isn't), FFO isn't trusted: the checks that rest on the estimate use **operating
    cash flow** instead (`traits.js` `ffoAboveCashFlow`, `FFO_MAX_CASH_MULTIPLE`). A gain
    tagged only with the company's own tags stays in FFO (Americold's $683M in the third
    quarter of 2026: $1.08B of FFO against $354.5M of cash flow); income booked before
    the cash arrives does too (Safehold, Medical Properties Trust), and cash flow is the
    conservative figure for those. The reason says "Its dividends are compared with
    operating cash flow (the cash its business brought in), used instead of funds from
    operations because its funds from operations is more than 1.5 times that cash, which
    can mean a one-time gain is included", and every result gets the note
    `ffo_above_cash_flow` (below).
    **Mortgage REITs and mortgage originators** are judged on net income, like everyone
    else, and never get the cash flow check (`traits.mortgageLender`): their operating
    cash flow carries loans they make or buy to pass on, and FFO describes property they
    don't own. An originator: in one of its last three fiscal years, loans held for sale
    made, bought or disposed of (`concepts.js` `LOANS_FOR_SALE_TAGS`, the largest of them)
    of at least 5% of total assets (`ORIGINATOR_MIN_SHARE`; Rithm $63B on $53B of assets,
    Redwood Trust 8%, also Arbor, Chimera, PennyMac Mortgage, Franklin BSP, Lument). A
    lender that holds its loans: listed in `lib/valuation/mortgageReits.js` with the
    reason (ACRE, ADAM, BRSP, BXMT, CMTG, LADR, NREF, STWD, SUNS, TPTS, TRTX).
    **When FFO doesn't cover the dividends** over 12 months but operating cash flow does
    (after preferred dividends and distributions to partnership units and minority owners,
    `traits.js` `reitCashCover`), the DDM is **Use with caution**, with both figures; when
    neither does, Doesn't fit. Dividends under 10% of the most paid in the last three years
    count as all but stopped (`STOPPED_SHARE`).
    **Dividends are on common shares only** (`lib/market/commonDividends.js`): FFO is after
    preferred dividends, so where the filings' line holds both kinds they come off. If the
    filings don't separate them, the payout can't be measured.
  - **Business development companies** → **net investment income** (`NetInvestmentIncome`,
    else `InvestmentIncomeOperatingAfterExpenseAndTax`), which they pay dividends from.
    **Supplemental and special dividends** (paid from gains or income above the regular
    rate, on top of the regular dividend: Main Street Capital's $0.30 a quarter) are
    treated like special dividends: only the regular dividend is compared with net
    investment income, in the 12-month and the 3-year check, and the DDM starts from the
    regular dividend per share. The split comes from the latest 10-K's and 10-Q's own
    XBRL (`lib/market/supplementalDividends.js`): dividend facts on a member named
    supplemental, special or spillover (`DividendsAxis`, the distribution-type axis), or
    on a company tag with that in its name, for a period of at least 80 days, not declared
    after the period. A year's share is its supplemental ÷ total; the 12 months are the
    latest fiscal year + the year to date − the same part of the year before, all three
    split. A period the filings don't split is judged whole (nothing is assumed), and
    companies that describe supplementals only in the text aren't split (on
    `docs/later.md`). The reason
    says what was left out: "Over the last 12 months it also paid $110.9M in supplemental
    or special dividends on top of its regular $286.3M. They come from gains on its
    investments or income above the regular rate and change from year to year, so they're
    treated like special dividends: only the regular dividend is compared with net
    investment income and used as the starting dividend."
  - Everyone else → net income.
  - **Pipelines and midstream** (`lib/valuation/midstream.js`: SIC 4600-4699 and 4922, less
    HF Sinclair, plus a short list filed under other codes, such as ONEOK and Cheniere) →
    net income **and operating cash flow minus capital spending** (`traits.js`
    `midstreamCash`), because depreciation on long-lived pipelines makes net income
    understate the cash available. Over the last 12 months, when net income doesn't cover the
    dividends: operating cash flow doesn't either → DDM Doesn't fit; operating cash flow
    does → **Use with caution, never higher**, because all capital spending includes new
    pipelines. When the cash after capital spending falls short, the reason says: "Its
    operations bring in enough cash to cover the dividend, but not the dividend and its new
    building projects together, so it relies on borrowing or selling shares for the rest."
    A Best fit (DDM or Total Payout) needs both to cover them, over the 12 months
    and the three years; otherwise caution. The reason gives operating cash flow, what's left after capital spending, and profit. Where cash
    flow or capital spending isn't reported (Antero Midstream), net income alone is used.

  The REIT and BDC figures come from the pipeline (`traits.profitInputs`, with a `ttm`
  row for the 12 months); until a company is refreshed with them neither check is made
  (its payout ratio "can't be measured"). Reasons name the measure in plain words: "Its
  dividends are compared with funds from operations (our estimate: net income plus real estate
  depreciation, amortization and write-downs, minus gains on property sales), the usual
  profit measure for property companies." A REIT's or BDC's Best fit (DDM, Total Payout)
  adds the same sentence with the 3-year figures; the DDM's payout line reads "Payout
  ratio (dividends ÷ funds from operations)", with ", our estimate" added when it is one.
- **Total Payout Model**: buybacks not reported, 3-year payout ≤ 0, or unprofitable → Doesn't
  fit; payout over 150% of profit, cyclical, a payout missing in any of the last 5 years, or a
  year in them without figures → caution; steady payouts (variation under 0.35) with consistent profit → Best fit,
  unless dividends paid exceeded profit (by the measure above) over the last 3 fiscal years (then caution); otherwise
  caution.
- **Justified P/B** (banks and insurers only): fewer than 3 years of ROE or ROE ≤ 0 → Doesn't
  fit; otherwise Best fit.
- **Short history** turns any Best fit into caution for DCF, reverse DCF, Model Forward P/E,
  DDM and cycle-average P/E. The reason names the cause it knows: figures only since a
  spin-off's recast, years missing from the last ten, or simply few years of results.

Then, when the company is loaded (`lib/valuation/fitAdjust.js`, over the labels above):

- **Utilities, REITs and pipelines putting most of their cash into building**: industry
  Utilities or REITs, or a pipeline company (`isMidstream`), and capital spending over the
  last 12 months above 80% of positive operating cash flow (`buildingCashDrain`,
  `BUILDER_CAPEX_SHARE`, `compute.js`) → DCF and reverse DCF Doesn't fit, with no number, and
  the reason in plain words (a utility earns a return regulators set on what it builds; a
  REIT is valued from rents and property values; a pipeline earns fees for decades; a
  sales-based cash flow forecast captures none of them). The reason says free cash flow is
  negative only above 100%; from 80% to 100% it says little is left. Before: Duke $118 and
  NextEra $7 from the same kind of figures, and Enbridge $9.91 at 97%. Operating cash flow of
  zero or less has no such share, so the negative free cash flow rule below applies instead.
- **Negative free cash flow over the last 12 months** (operating cash flow minus capital
  spending, `negativeCashReason`) → the DCF is at most caution, with the amounts. A caution
  for another reason says both, unless that reason already gives the spending or the
  operating loss. Capital spending is the amount paid. Amazon's own figure to 2026-09-30 is
  −$42.4B because it takes off $4.5B of property sales and incentives; ours is
  $168.30B − $215.19B = −$46.89B. Capital spending that isn't reported counts as none.
- **DCF with no positive value** on the default assumptions → caution (never Best fit), with
  why: an operating loss, capital spending above operating cash, or debt the cash flow
  doesn't cover.
- **Spin-off without recast figures** (`traits.spinOff`, `docs/market-data.md`, "Spin-offs
  and recast figures"): a DCF Best fit → caution: "Check this result: this company recently
  split off a large business, so its past figures may not compare. The DCF projects from those
  figures."
- **Peer multiples** (P/E, Model Forward P/E, cycle-average P/E, EV/EBITDA, EV/Sales, P/B):
  Best fit → caution when the company's operating margin or latest sales growth is above the
  90th percentile of the peers the multiple comes from, or below the 10th, and at least 5
  points from their median (`PEER_OUTLIER_MIN_GAP`; in a group of 6 the 10th percentile is
  almost the lowest peer). The peers are the same priced companies the multiple uses
  (`profile` on each peer statistic). Reason, for example: "It keeps 59% of its revenue as
  operating profit, compared with an operating margin of 13% for the typical similar
  company, so a typical peer's P/E likely understates it."
- **A large purchase in the last two years**: DCF, reverse DCF and Forward P/E are at most
  caution, with a reason naming the deal; P/E and EV methods too while the last 12 months
  hold only part of a year of the bought sales.
- **Partnerships whose owners pay the tax** (`lib/valuation/partnershipTax.js`): the DCF is at
  most caution: "This partnership doesn't pay income tax itself. Its owners pay it, so this
  value is before their tax." Known by L.P. in the name, except those taxed as corporations
  (PAGP, HESM, KRP, SGU, XIFR).
- **Flagged results**: a result with any "Check this result" flag is never Best fit
  (`cautionFlagged`, `flaggedFit`). The value doesn't change.
- **Debt that pays for loans to customers** (`lib/valuation/financeArms.js`): DCF, reverse
  DCF, EV/EBITDA and EV/Sales go from Best fit to caution, never to Doesn't fit. This debt
  counts as debt like any other, but what customers owe isn't added back. It applies when
  the balance sheet's own customer-loan lines (`traits.balanceSheet.debtLines`) are 10% or
  more of total debt, or the company is on the documented list (CIK, amount, date,
  evidence). Floor plan loans, trade receivable sales, utility bonds and project loans
  don't count. A method already at caution keeps its own reason and adds this one.

## Peer groups for small, unusual industries

Comparison methods normally use the company's industry when it has at least 8 companies
with valid data, and otherwise its sector. That fallback misleads when the industry is very
different from its sector, so (`lib/valuation/peers.js`):

- **Very different** means the company's own SIC code maps to another sector, which
  happens when it was regrouped by hand in `pipeline/sector-overrides.json` (payment
  processors such as V, MA and PYPL in Financials; WMT, COST and TGT in Consumer Staples).
- Peers then come from the first of these with at least **5** valid companies, excluding
  the company itself:
  1. a hand-picked group in `lib/valuation/peerGroups.js` that lists the company or its
     industry (payment networks and processors; warehouse clubs and discount
     stores; software companies; financial data, credit research and exchanges for S&P Global
     and Moody's, whose other peers (MSCI, FactSet, ICE, CME …) keep their own groups;
     freight railroads). Valuation multiples use
     a group only when it has at least 5 valid peers; the Moat page's lower
     minimum (3, for industry margin medians) doesn't apply here;
  2. companies with the same 4-digit SIC code;
  3. companies in the same 3-digit SIC group.
- Percentiles are computed on the fly from the latest nightly values. The result page shows
  the group's name, why it was used, and every peer.
- If no group has 5 valid companies, P/E, Model Forward P/E and cycle-average P/E (for
  the P/E statistic), EV/EBITDA and EV/Sales can't be calculated and are labelled Doesn't
  fit, with that reason.

MA before → after: EV/Sales range $57 / $145 / $251 (Financials, 49 companies, 1.8x / 3.9x /
6.4x) → $46 / $82 / $129 (14 payment companies, 1.5x / 2.3x / 3.5x); P/E $185 / $220 / $309
(Financials, 495, 9.5x / 11.3x / 15.9x) → $220 / $398 / $569 (17 payment companies, 11.3x /
20.5x / 29.3x).

## Management promise tracker

`/valuation/management?ticker=X` lists what a company's management said it would
do in its SEC filings and whether it happened. Behind the same allowlist as the
rest of Valuation. Code: `lib/valuation/promises.js` (pure rules, tested),
`lib/valuation/promiseStore.js` (SEC, Claude, caches), `app/api/valuation/promises`,
explanation page `/valuation/management/how-it-works` (text in
`lib/valuation/promiseContent.js`).

**Sources (SEC only).** The last 5 years of 10-K and 10-Q MD&A and the earnings
release exhibit of 8-K filings with Item 2.02 (EX-99.1, else the largest HTML
document that isn't the 8-K cover). Older submission pages are read when
`filings.recent` doesn't reach back 5 years. From each filing we keep up to 40
forward-looking passages (12,000 characters) and 70 results passages (16,000
characters). Outlook tables are kept row by row as
`<heading>: <column labels> | <row>`, so each figure says which period and which
column (GAAP or non-GAAP) it belongs to. Passages are cached per filing in
`guidance_excerpts` (`ppv2:<accession>`).

Also read: investor day presentations and shareholder letters furnished on
8-K under Item 7.01 or 8.01 (the exhibit must match `INVESTOR_DOC`, e.g.
"Investor Day", "Dear Fellow Shareholders"; other 7.01/8.01 8-Ks are skipped
and don't make a saved result stale), and proxy statements (DEF 14A): rows
of the compensation section that state an incentive goal and a result
(`proxyPassages`), read by Haiku (task promise-proxy, cached `pgq1:`), with
target and result both taken from the quote and judged in code (beating the
goal is kept). These are "incentive pay goals".

**Groups.** Financial guidance (company-wide figures for a quarter or year)
and growth and strategy goals (store_count, customers, expansion, segment,
deal, launch, strategy, production, cost_savings, debt_reduction, other,
any multi-year target, proxy and investor day items), each with kept and
missed counts on the page; one score covers both. Growth words become ranges
(`wordTarget`: high-teens 17–19%, mid-single-digit 4–6%, double-digit ≥10%).

**Ten years.** With fewer than 8 measurable promises (a target, or an event
with a deadline) in five years, steps 1–3 run again over ten years; promises
made before the five-year cutoff are `older` and weigh half in the score.
8-K Item 5.02 filings are read in code (`ceoChange`, cached `ceo5:`). The
change is dated when the new CEO takes over ("effective January 1, 2021"),
not when it was announced; 8-Ks repeating the same start date count once. A
promise made before the latest CEO who has already taken over is marked
`previousCeo`. When
there's not enough to score, `dataReason` says why (e.g. few earnings
releases with any checkable target: "gives most of its outlook on earnings
calls, which FinModel can't read").

**Extraction.** `claude-haiku-5-5` filters passages (the cheapest model;
`scripts/eval-promise-filter.mjs` checks it keeps every labeled promise and
drops at least 80% of boilerplate). Outlook-table rows skip the filter.
`claude-sonnet-5-5` lists promises in batches of about 6,000 characters (larger
batches skipped promises). Filter and extraction results are cached per filing
(`pxv2:<accession>`), so a new filing only costs itself. Both calls use
structured outputs (JSON schema).

**Validation in code (a promise failing any rule is dropped).**
- The quote must appear word for word in the cited passage (case, curly quotes,
  dash style and spacing ignored; at least 20 characters; no ellipses).
- The target is parsed only from `target_text`, which must appear inside the
  quote. The AI never supplies a number. Units must match (`%` for percent, `$`
  or a scale for dollars); a scale can come from a table label such as
  "Revenue ($B)". Dollar targets under $1,000 that aren't per share are dropped
  (lost scale). Free cash flow quotes tagged "other" become `free_cash_flow`
  (higher is better).
- The deadline is the month the period ends (`YYYY-MM`); a bare month gets its
  year from the quote or the filing's period. It must fall after the period the
  filing covers and within 7 years, or the promise has no deadline.
- Adjusted words in the quote (non-GAAP, adjusted, organic, comparable, constant
  currency, excluding, net capital spending, "including principal payments"…)
  mark it adjusted, unless the quote also names plain GAAP figures (an outlook
  table with both columns), when the reply's basis decides.
- **Guidance chains** (`buildChains`): promises with a target and a deadline are
  grouped by metric, period kind and period end. GAAP and adjusted figures given
  side by side in one filing are separate chains; a figure whose wording changes
  between filings (META capex "including principal payments on finance leases")
  stays one chain. Steps are ordered by filing date; repeats of the same target
  are folded in ("repeated once"); each change is labeled raised, lowered,
  narrowed, widened or changed. The chain is judged against the **last guidance
  given on or before the period end**; statements made after the period ended
  are dropped. Other promises are deduplicated by quote.
- Buyback quotes whose passage says "net of" proceeds / issuances / employee
  stock, "net repurchases" or "net buybacks" get `net: true`.
- A target with "approximately", "about", "around", "roughly" or "~" right
  before it (or inside it) gets `approx: true`.
- Estimates of amounts owed are not goals: tax payments or liabilities,
  litigation, settlements, fines, milestone or contingent payments (KO's
  "approximately $5.9 billion" tax payment). Tax rate guidance stays, and so
  does a figure that only excludes such an item ("free cash flow excluding the
  fairlife contingent consideration payment").
- Units: a dollar figure with no scale word of its own is in the units the
  filing states where the passage sits (`scaleStated`): the last "dollars in
  millions" / "amounts in thousands" / "…, except per share" statement before
  it, or a bare "(in thousands)" table header within 2,500 characters. Only
  when a filing states none does the size rule apply (`scaleAssumed`: under
  $1,000 is dropped, $1,000 to $1 million of a company-level figure is in
  millions). Per-share figures are never scaled.
- An amount added to a total ("increase revenues approximately $370") isn't
  a target for the total, and a reported figure more than 20 times off a
  dollar target is never judged against it.
- A quote that starts mid-sentence ("which we expect to begin launching…") is
  widened to the start of its sentence in the passage (`widenQuote`), so it
  says what was promised.
- Launches and other events keep `updates`: later passages that name them
  and say they were delayed, cancelled, not done yet or now expected in a
  later year (`eventUpdates`, code only), for the point-in-time scores.
- "Will complete the previous $210 billion authorization": finishing a buyback
  program, so it has no dollar target.
- **One promise per item** (`splitRespectively`): "HomePod and AirPower …
  expected to be available in December 2017 and calendar year 2018,
  respectively" becomes two promises, each with its own `item` and deadline,
  when the names and dates pair up. Evidence passages must name the item.
- **One promise per multi-year program** (`mergePrograms`): statements about a
  program (capital return, buyback, savings…) running a year or more, with
  the same deadline month and either the same program name ("capital return
  program") or the same dollar target, are one promise; the earliest with a
  target stays and the others are its repeats. AAPL's "$300 billion by the end
  of March 2019" and "execute its capital return program by the end of March
  2019" are one. Such a program is Kept only when a filing says it was
  completed (or gives a total at or above the target); Missed or Partly kept
  need a filing from after the deadline. Progress partway is Can't verify
  (`programOutcome`).

**Checking.** Measurable promises on stored metrics (revenue, revenue growth,
gross and operating margin, operating and net income, diluted EPS, EPS growth,
capex, buybacks, total debt, debt reduction) with a quarter or fiscal-year
deadline and a reported basis are scored in code against the `financials` row
whose period ends within ±12 days of that month. If there is no row (our
quarterly rows cover about two years), and for everything else, Sonnet gets up
to 12 candidate passages from filings made after the promise (and within 15
months of its deadline), ranked by shared words, and must quote its evidence
word for word; invalid quotes are dropped. A numeric actual must come from
`actual_text` inside a valid evidence quote, and is then scored with the same
numeric rules (the AI's verdict is ignored for numbers). Qualitative promises
need valid evidence for Kept, Partly kept or Missed; silence is Can't verify,
with one exception: a product split out of a sentence that promised several,
more than a year past its date, that no filing in the next two years mentions
again while at least two of them report other launches, is Missed
(`silentLaunch`; AAPL's AirPower). A result whose only evidence repeats the
goal ("as we maintain our target of reaching a net cash neutral position") is
Can't verify (`restatedOnly`).

The AI's answer is cached per promise (`pmm1:<hash>`), keyed on the
instructions, the promise and its candidate passages, so other promises
coming, going or moving between batches never change it. Only promises
without a cached answer are sent, in batches; one left out of a reply isn't
cached and is asked again next run.

**Status rules** (`RULES` in `promises.js`):

| | Kept | Partly kept | Missed |
|---|---|---|---|
| Range | inside the range | within 5% of the nearer end | further off |
| Point target | within 2% | within 5% | further off |
| At least / at most | on the right side | short by up to 5% | further off |
| Percentages (margins, growth) | inside, or within 0.5 point of a point | within 1.5 points | further off |
| Per share | inside, or within max(2%, $0.01) | within max(5%, $0.03) | further off |
| Point said "approximately" / "about" | within 5% (1 point for percentages; per share max(5%, $0.01)) | within 10% (2 points; per share max(10%, $0.03)) | further off |

Ranges keep the normal rules even when said "approximately". Buybacks: net
guidance is compared with `share_repurchases − stock_issued` (no stock-issued
figure: checked against later filings instead); other buyback guidance with
gross `share_repurchases`. The evidence label and `basisUsed` say which.

Beating guidance in the good direction counts as Kept: higher for revenue,
margins, income, EPS, buybacks and debt reduction; lower for total debt and
expenses. Capex has no good direction. **Too early**: the deadline is after the
latest period reported (newest `financials` period or 10-K/10-Q period of
report). **Can't verify**: no figure and no clear evidence.

**Results passages** (`resultPassages`, cached per filing as `prr2:<accession>`):
from the whole earnings release, 10-Q or 10-K (not just the MD&A), up to 160
passages / 40,000 characters: sentences about results and launches ("released",
"became available", "announced"…), and table rows written as
`<period labels> | <row>` so each figure carries its period and column. They are
merged with the older MD&A results passages. `scripts/run-promise-tracker.mjs
--compare` re-checks with the old passages only and prints the change in
"can't verify".

**One-time items.** For Missed and Partly kept results, passages with one-time
words (valuation allowance, impairment, restructuring, charge, divestiture,
"absent the", "would have been"…) from the filing whose figure was used, or
filed in the 125 days after the period ended, go to Sonnet, which quotes the
explanation word for word or returns null. The quote is validated, must
contain a one-time word, and a full-year explanation never explains a
quarterly result. It is shown as a note (`oneTime`); the status is unchanged
and the summary counts "missed (n due to a one-time item)".

**Repeats.** Promises without a chain that say the same thing in other
filings (same metric and deadline month, 60% word overlap or the same quote)
keep the earliest quote; later ones are listed under `repeats`.

**Page.** The main view shows results only: the track record score beside a
headline ("Kept 26 of the 31 promises that can be measured"), one line on
guidance accuracy and one on revisions, then "Biggest promises kept" and
"Biggest promises missed" (Missed and Partly kept), up to 5 each, ranked by
importance then most recent (`mainLists`, `rankPromises`). Each item is one
line (`oneLiner`: what was promised → what happened, with the status); tapping
it expands the quote, guidance chain, evidence, sources and any one-time note.
Too early and Can't verify promises are only in "See all promises"
(`?all=1`), the full timeline with filters, where Can't verify is collapsed
into one group with a one-line reason count (`cantVerifyNote`). The user's
view of management and notes are at the bottom of both.

**Outlook rows without a scale** (`mergeScaleless`): a table row such as
"Projected GAAP Purchases of Property, Plant and Equipment (2.2)" is listed as
a repeat of the same metric and period's sentence giving $2.2 billion.
**Exclusions** (`excludesMore`): a result "excluding" an item the guidance
didn't exclude is not used as the actual; the reported figure is, and a
deposit, payment or charge the filing excludes can become the one-time note.

**Track record score** (`trackScore`, constants in `SCORE`), 0-100, never
described as trust:
- Each resolved promise: Kept 1, Partly kept 0.5, Missed 0; Missed with a
  one-time explanation 0.5.
- Importance (`IMPORTANCE`): revenue, revenue growth, operating and net income,
  EPS, EPS growth, gross and operating margin ×3; capex, buybacks, total debt,
  debt reduction and launches ×2; everything else ×1. Recency: period ended in
  the last 2 years (before `asOf`) ×2.
- Guidance that changed before the period ended (`originalJudgement`): the
  promise's value is 0.7 × value against the final guidance + 0.3 × value
  against the original.
- Base = 100 × Σ(weight × value) ÷ Σ weight.
- Accuracy (`guidanceDistance`): distance outside the guided range in units of
  the Partly kept tolerance (5% for amounts, 1.5 points, 3 cents or 5% per
  share; wider for "approximately"); closeness = 1 − min(distance, 2), blended
  70/30 for changed guidance; accuracy = 8 × average closeness. Above and
  below count the same, on every metric.
- Revisions: −12 × cuts ÷ (raises + cuts) × min(1, (raises + cuts) ÷ 5).
  Only cuts subtract; raises add nothing. A cut is lowering guidance on a
  higher-is-better figure, or raising it on an expense.
- Adjustment = accuracy + revisions, capped at ±15; score rounded, 0-100.
- Bands: 75+ Strong record, 50-74 Mixed record, below 50 Weak record. Fewer
  than 8 resolved promises: Not enough data.
- The page shows the breakdown (`lines`) under "How the score is calculated";
  the explanation page has the formula (`#score`).

**Summary.** Counts by status (one per chain), and per metric the average gap between actual and
guidance (relative to the range midpoint or target for amounts, percentage points
for percentages, dollars per share for EPS) against the final guidance, with
how many came in above and below, and a revision line: how many guided figures
were revised before the period ended, the revisions by kind, and the average
move of the guided midpoint from first to final guidance. Launches, strategy, "other" and tax rates are left out of the averages.
Facts only, never a label on management. The DCF editor shows the revenue,
margin and capex gaps next to revenue growth, EBITDA margin and CapEx
(`dcfGuidanceNotes`).

**Cost and caching.** A run counts as one AI message (`POST`; `GET` reads the
stored result and never uses AI). Results are stored in `management_promises`
(service role only) with the newest filing's accession number; a newer filing
marks the result stale and the next run re-reads only new filings. Each run
records its tokens and dollar cost per step (`result.cost`, not sent to the
browser); `scripts/run-promise-tracker.mjs TICKER…` prints it. If any AI
call fails (outage, no API credit), the run throws `TrackerIncomplete` and
saves nothing, so a broken run never shows up as a page of "can't verify".

**User notes.** `management_views` (migration
`20261215000000_management_promises.sql`): one row per user per company with
their view (strong, mixed or weak), notes and per-promise notes. RLS: own rows
only, and only while on the allowlist or in the open beta.

**Limits.** Filings only (no earnings calls, investor days or presentations);
some companies give little guidance in filings; the AI can miss promises and
chooses the period and metric; adjusted measures are only checked when a later
filing states the result; no adjustment for restatements, definition changes or
acquisitions.

## Pages

- `/`: choose Valuation or Modeling (then Build or Learn).
- `/model?mode=build|learn`: the modeling workspace (`?history=1` opens history).
- `/valuation`: company search (⌘K anywhere on valuation pages), methods, and fit groups
  once a company is chosen (`?ticker=`).
- `/valuation/use/[method]`, `/valuation/learn/[method]`, `/valuation/summary`, `/valuation/saved`,
  `/valuation/management` (promise tracker) and `/valuation/management/how-it-works`.
- `/about`: what FinModel is and how the data works. The optional "Who built this" section lives in
  `app/about/builtBy.js` and stays hidden while its `body` is empty.

## Public demo (`/demo`)

Apple, Costco and Microsoft: the DCF, Moat and Management pages, open to everyone. The page (`app/demo/`) shows only the files in `app/demo/snapshot/`, built ahead of time, so it makes no request and any other address is a 404. It reuses the signed-in pages' own components (`MoatSections.js`, `ManagementSections.js`, `CapitalBody.js`, `ResultView.js`), without notes, editing or saving.

`npm run demo:snapshot` writes the files and prints each company's figures (`-- --print` only prints, `-- --placeholder` puts back "being prepared"). It only reads the database, uses closes already saved from Narwhal, and makes no AI call. Run it after a data update, then commit the files. The second data source isn't used, so dividends that went ex-dividend after the balance sheet date aren't taken off the cash, and the DCF can differ a little from the signed-in page. `lib/valuation/demo.test.js` checks all of this.

## Terms and Privacy agreement

Anyone can browse every page. Users must agree to the current Terms of Service and Privacy Policy
the first time they press Use on a valuation method or send their first Modeling message (a modal).
The versions are `TERMS_VERSION` and `PRIVACY_VERSION` in `lib/legal.js`; each document shows its
version at the top. Agreement is stored on `profiles` (`terms_version_accepted`,
`privacy_version_accepted`, `legal_accepted_at`) through the `accept_legal_terms` database function,
which stamps the time itself; users can't write those columns directly.

- To make everyone agree again, raise the version number in `lib/legal.js` (and the matching
  `*_UPDATED` date). Users with a lower stored version see the modal at their next Use or message.
- Until they agree, the chat, lesson, valuation assumptions and peers API routes return 403
  (`code: "agreement_required"`); company search and company data stay open to signed-in users.

## Capital allocation and insiders (Management page)

SEC data only, no AI (`lib/valuation/capital.js`, server side in
`capitalStore.js`, route `GET /api/valuation/capital?ticker=`; same sign-in
and allowlist gate as every valuation route, no daily message used).

- **Share count** (`capitalYears`, `shareSummary`): diluted weighted-average
  shares, cash paid for buybacks (`PaymentsForRepurchaseOfCommonStock`) and
  stock-based compensation (`ShareBasedCompensation`) per fiscal year from the
  XBRL company facts (10-K, full-year durations; the newest filing for each
  year). Stock splits are found where a later 10-K restates a year by a whole
  ratio (`splitFactors`) and counts are put on today's basis. The five-year
  change is described as shrank (−2% or more), about the same (within ±2%,
  "the buybacks mostly offset the shares issued") or grew.
- **Buyback prices**: dollars ÷ shares, both from the same note
  (`StockRepurchasedAndRetiredDuringPeriodShares`/`Value`,
  `StockRepurchasedDuringPeriodShares`/`Value`, `TreasuryStockSharesAcquired`
  / `TreasuryStockValueAcquiredCostMethod`). Cash paid isn't used for the
  average (it can include taxes paid on employees' vested shares: Microsoft
  reports 31M shares and $18.4B cash in FY2025). Compared with the signed-in
  user's latest saved FinModel estimate made during that fiscal year
  (`savedRangeFor`, read with the user's client under RLS): below, within or
  above.
- **Insiders** (`parseForm4`, `insiderSummary`): Form 4 filings from the last
  12 months (up to 400), officers and directors only; codes P (purchase), S
  (sale) and F (shares withheld for taxes or an exercise price). 10b5-1: the
  form's checkbox, the sale's footnote, or a plan footnote when the sale has
  none. Taxes: code F, or a sale whose footnote mentions tax withholding.
  Net = purchases − sales; F is listed but not netted.
- **Caching** (guidance_excerpts, service role only): fiscal-year figures per
  latest 10-K (`cap<CAPITAL_VERSION>:<accession>`), each parsed Form 4 by
  accession (`f4v<FORM4_VERSION>:<accession>`).
- **Wording**: facts and a "why it matters" note, never good or bad labels.
  `hasForbiddenWords` allows factual phrases (`ALLOWED_PHRASES`: insider sales,
  share sales, insider purchases, sales to cover, the "to cover" industry term)
  and still blocks recommendations.
- Print for tickers: `node --env-file=.env.local scripts/run-capital.mjs AAPL META`.

## Moat page

`/valuation/moat` collects evidence for and against a durable competitive
advantage. FinModel never says whether a company has one: "wide moat",
"narrow moat" and "no moat" are banned everywhere except the user's own view
(`lib/valuation/moatViews.js`; enforced by `lib/valuation/moat.test.js`).

**Numbers** (`lib/valuation/moat.js`, code only). Fiscal years from the
financials table; pretax income, R&D, operating lease liabilities,
acquisitions and goodwill from the SEC company facts, cached per 10-K in
guidance_excerpts (`mx1:<accession>`).
- ROIC = NOPAT ÷ average invested capital. NOPAT = operating income × (1 −
  tax rate); the effective rate is clamped to 0–35%, or 21% when missing or
  distorted (pretax loss, or a raw rate below −10% or above 60%). Invested
  capital = equity + debt + operating lease liabilities − cash and investments
  beyond operating cash (2% of sales) and dividends declared but unpaid
  (lib/market/investedCapital.js), averaged over the start and end of the year. With leases in
  invested capital, the interest part of lease cost is added back to
  operating income before tax: start-of-year lease liabilities × the
  company's pre-tax cost of debt (`debtCostPreTax` from `discountRates`).
- Compared with today's cost of capital (`discountRates`, Damodaran) for every
  year. Banks and insurers: return on equity against the cost of equity.
- A year whose debt couldn't be read shows no return. Years without a debt
  figure count as debt-free only when the latest balance sheet was read with no
  debt and no year shows any.
- A year is left out, with the reason, only when operating income or a
  balance sheet figure is missing, debt couldn't be read at either end of the
  year, or invested capital is zero or negative. Years with acquisitions
  (cash paid or the rise in goodwill) above 25% of starting invested capital
  are shown with a note ("includes about $51.3B of acquisitions"), and the
  headline counts every year shown. Negative equity is explained.
- Gross margin uses one definition every year: revenue − the cost-of-sales
  tag (CostOfRevenue, CostOfGoodsAndServicesSold, …) that covers the most
  years. Years whose stored gross profit differed by more than half a point
  of revenue are listed (COST fiscal 2019: 10.8% tagged, 13.0% on the same
  definition).
- Margins: average, range, standard deviation, trend (least-squares slope)
  and the peer median (latest twelve months) over the valuation peer group:
  the hand-picked group in `peerGroups.js`, else the industry, else the
  sector when the industry has fewer than 3 companies. Only peers with over
  $1B of revenue count; the page lists them. No peer gross margin is shown
  when the company itself doesn't report gross profit.
- Pricing power: gross margin (operating margin when gross profit isn't
  reported) in the fiscal years ending 2021, 2022 and 2023. Steady: within
  1.5 points and 15% of the 2021 level; fell: more than 4 points or 40%.
- Three headline facts: years return beat its hurdle, the operating margin
  range, and pricing power.

**Evidence** (`lib/valuation/moatEvidence.js`, `moatStore.js`). The latest
three 10-Ks. Business, Risk Factors and MD&A of each (headings on their own
line; the whole document when those come to under 80,000 characters), split
into sentences and screened by keyword. Haiku (moat-filter) keeps concrete
evidence; Sonnet (moat-extract, effort low) sorts it by type and side with a
quote, checked word for word in code (at least 8 words). Table rows are
dropped in code before any AI. Haiku (moat-verify) then checks each quote
on its own: does it show this type is present or weakening? Revenue growth
alone, unrelated tax or legal matters and quotes that fit another type are
dropped, and the counts are logged. In code, reported growth in subscribers,
users, customers, volume or sales (a figure or "grew", "increased") is
dropped unless the quote also mentions retention, renewal, contracts or
switching (`growthOnly`), including in evidence saved before this rule. When a 10-K files its annual report as
Exhibit 13 (found by document type in the filing's index headers), that
exhibit is read too. Older 10-Ks read
only sentences the latest one no longer has. Latest evidence is marked new
or "also in" an earlier 10-K, ignoring changed numbers. Per filing results are
cached (`mev3:<accession>`); the combined result is in moat_results
(service role only). The first read uses one daily AI message; a refresh
after a new 10-K doesn't.

**Updates.** The nightly pipeline recomputes the numbers for companies that
filed a 10-K and sets `evidence_stale`; the page reads the new filing the
next time someone opens it. **Views**: moat_views (own rows, allowlist or open beta),
with the 10-K filing date at save time so the page can say when a newer
10-K is out.

`scripts/run-moat.mjs TICKERS [--json=dir] [--numbers-only] [--yes]` prints
everything and stops before reading filings if the estimated AI cost is
over $1.

The tracker's history, point-in-time scores, accuracy check and export are described in `docs/dataset.md`.

## Checks and red flags

Every company is checked when its valuation page loads (`lib/valuation/checks.js`, run by
`attachChecks` in `lib/valuation/data.js` and `makeResult` in `compute.js`). Each flag has a
code, a severity and the methods it applies to:

- **note**: the result is shown with a "Check this result" box saying what looks unusual
  and why.
- **hide**: the method isn't shown; its card says why. Used only when an input is clearly
  broken, never for a judgment call.

| Code | When | Severity |
|---|---|---|
| `far_from_price` | A method's base value is under 25% or over 400% of the closing price; not for a method labelled Doesn't fit (its reason already explains the gap) | note |
| `dcf_far_above_price` | DCF base more than 5 times the closing price (`DCF_HIDE_RATIO`, `lib/valuation/checkedDcf.js`). Shown again once the company is added to `CHECKED_DCF` there with what was checked. Low results stay visible | hide |
| `split_unconfirmed` | A split since the latest filing whose ratio, date or share count couldn't be confirmed from the notice | hide (per-share methods) |
| `dcf_cash_flow_gap` | DCF year-1 free cash flow under half or over double the last 12 months' actual | note |
| `second_source_fcf` / `_cash` / `_debt` / `_shares` | FinModel's SEC figure and financials.dev differ by more than 1%, same period only. A blank there isn't compared. Free cash flow isn't compared when the two sources' sales for the same 12 months are more than 10% apart (one still includes a business spun off or sold, e.g. Honeywell's recast figures). Debt is compared without finance leases when that is closer (Microsoft). A share count a whole split ratio apart is put on the new basis first. | note; hide over 25% |
| `shares_vs_cover` | Price-equivalent shares more than 2% from the latest cover page (single class) | note; hide over 25% |
| `shares_vs_10k` | Latest cover page more than 10% from the 10-K cover page (`SHARE_CHANGE_MAX`) and nothing explains it. Explained, so not flagged: a split; a merger (`traits.deal`); shares issued or bought back covering at least half the change; or the balance sheet showing today's count, or moving the same way (`traits.shareChange`, `lib/market/shareChange.js`) | note |
| `figures_out_of_date` | The company's latest 10-K/10-Q period is more than 45 days after our figures (SEC company facts lag for some joint filers) | note |
| `debt_missing` | Debt on the latest balance sheet couldn't be read (stored as null; a balance sheet without debt is stored as 0 and isn't flagged). An older year's debt and the second source don't change this | hide |
| `cash_negative`, `debt_negative`, `capex_negative`, `da_negative`, `dividend_negative`, `shares_not_positive`, `revenue_missing`, `cash_missing`, `shares_missing` | Impossible or missing inputs | hide |
| `capex_missing` | No capital spending for the last 12 months (DCF and reverse DCF), unless a spin-off's recast figures give it for the latest year-to-date | hide |
| `capex_without_drilling` | An oil and gas producer whose capital spending is under a quarter of its depreciation (`DRILLING_MIN_SHARE`): the figure leaves out drilling (EOG, AR, MNR). DCF and reverse DCF | hide |
| `ffo_above_cash_flow` | Our estimate of a REIT's funds from operations (never a figure it reports) more than 1.5 times its operating cash flow over the last 12 months or three years (`traits.ffoAboveCashFlow`): "Check this result: this company's reported profits are far above the cash its business brought in, which can mean a one-time gain is included.", with both figures; the dividend checks use operating cash flow | note (every method) |
| `spin_off_not_recast` | A large business spun off or sold in the last 3 years (sales restated 20%+ lower, discontinued operations reported) and no recast figures for the years before: "Check this result: this company recently split off a large business, so its past figures may not compare.", with the restating filing and the sales before and after | note (every method) |
| (EV/EBITDA, EV/Sales) | The middle peer multiple values the business below its net debt: the method is unavailable with that reason, never a $0 value | — |
| `equity_not_positive` | Book value zero or negative (price-to-book methods) | hide |

**Second source.** financials.dev (`lib/market/financialsDev.js`), free plan: the TTM row
and the dividend list, fetched at most once per filing (key: TTM period end and balance
sheet date) and saved in `second_source_snapshots`; dividends refresh every 3 days. At most
200 calls a day (the plan allows 250) and 10 a minute. A 404 is saved and not retried for
that filing; "too many requests" is retried later. With no key, no table or the cap
reached, the comparison is skipped.

**Logging.** Every flag raised on a page load is upserted into `valuation_flags`
(`lib/valuation/flagStore.js`) and shown on /admin/status under "Valuation red flags"; a
flag no longer raised gets `cleared_at`. Run `scripts/check-valuations.mjs` to check a list
of companies from the command line (default: the test set plus KO, MSFT, MA; `--log` writes
the flags, `--fetch-prices` buys missing closes from Narwhal).

**Verified test set.** `lib/valuation/goldenSet.json`: 30 companies (retail, technology,
banks, insurers, utilities, REITs, energy, industrials, healthcare, a money-losing company,
negative equity, a recent IPO, share classes, a large special dividend), each with its
latest 10-K's revenue, operating income, net income, operating cash flow, capex, cash,
short-term investments, total debt, cover-page shares and dividends, read from the filing
and checked line by line against the balance sheet where sources disagreed.
`goldenSet.test.js` runs with every `npm test` (it reads the database when `.env.local` is
present) and fails when a stored figure is more than 0.5% off. Documented exceptions:
`knownGaps` (Realty Income's revolver, tagged only with a dimension) and
`acceptedRestatements` (Honeywell's cash, restated after the spin-off).

### Figures checked against the filings (`factChecks.js`, `factChecks.json`)

Code `fact_not_confirmed`. An entry with `stored` hides the methods that use a figure while the
database still holds the wrong one; they come back by themselves after a data update. An entry with
`end` hides them for as long as the stored 12 months end on that date, because the figure can't be
confirmed (a recent split-off or merger, a restatement, a total the filing doesn't give). Remove an
`end` entry after the company's next 10-K. `dividends_missing` hides total payout for any company
that paid a dividend per share but whose total isn't in the data.

Justified P/B takes off preferred stock per share. The cycle-average margin counts a year with
negative EBITDA but positive operating cash flow at its operating cash flow: such a year holds a
write-down, not a cash loss (`yearEbitdaMargin`). GE counts from 2022 and RTX from 2018, after their
split-offs (`COMPARABLE_SINCE`).
