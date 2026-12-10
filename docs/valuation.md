# Valuation feature

"A tool to help you estimate what a company may be worth using several common methods."
Results say only whether the current price is below, within, or above an estimated range.
Every result shows the disclaimer, its data sources, and as-of dates.

Code: `lib/valuation/` (calculations, wording, assumptions, data loading, saving, Excel) and
`app/valuation/` (pages). Explanation text for each method is in `lib/valuation/content.js`.

## Data

- Company, metrics, peer statistics and prices come from the Phase 2 tables (`companies`,
  `company_metrics`, `financials`, `prices`, `sector_stats`), read as the signed-in user.
- **Price** is the price market cap was calculated with (`company_metrics.price`), so
  price × shares stays consistent.
- **Price-equivalent shares** = market cap ÷ price. For multi-class companies and ADSs this
  converts every class into units of the listed share.

## Comparison methods (no AI, free)

Peer group: the company's industry when at least 8 companies have a valid value for the
multiple, otherwise its sector (`resolveBenchmark`). Percentiles use linear interpolation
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
- net debt = total debt − cash (latest balance sheet)
- shares = price-equivalent shares

Forward rates: Claude proposes revenue growth (5 years), EBITDA margin, WACC and terminal
growth, from the company's historical ratios and its peer medians (no dollar figures are sent
or accepted). Bounds: growth −30% to 60%, margin −50% to 80%, WACC 5% to 16%, terminal growth
0% to 4% and at least 2 points below WACC. Anything outside the bounds, and any reason with a
dollar amount or banned wording, falls back to the history default.

History defaults (no AI; also used when the daily limit is reached):
- growth starts at the 5-year revenue CAGR (clamped −10% to 30%) and moves linearly to 3% by year 5
- EBITDA margin, D&A % and CapEx % from the last 12 months; when CapEx is above D&A, the
  default is halfway between the two
- tax = income tax ÷ (net income + income tax), 0–35%, else 21%
- working capital 1% of revenue, WACC 9%, terminal growth 2.5%

Low / high = the lowest / highest price in the inner 3×3 of the sensitivity grid
(WACC ±1 point, terminal growth ±0.5 point); base = the base-case price. If the base price
isn't positive, the result is skipped with an explanation.

## Reverse DCF

Bisection on a constant 5-year growth rate g in [−50%, 100%] until the DCF price equals the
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

- operating income after tax = operating income × (1 − effective tax rate)
- net income > 1.5× that → large gains outside the main business (P/E may look lower)
- net income < 0.5× that → large one-time costs (P/E may look higher)
- company P/E more than 3× above or below the peer median → outlier warning

When a warning applies, P/E and Model Forward P/E also show the range recalculated with
operating income after tax in place of net income.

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

Low / high = lowest / highest value in the inner 3×3 of a 5×5 grid (cost of equity ±1 and
±2 points × long-term growth ±0.5 and ±1 point). Claude proposes g1, g2 and r from the
dividend history and payout ratio (bounds: g1 −10% to 25%, g2 0–4% and at least 2 points
below r, r 5–16%). History defaults: g1 = 5-year dividend growth clamped 0–12%, g2 = 2.5%,
r = 8.5%. Shown with each result: dividend yield, payout ratio, and 5- and 10-year
dividend growth. Used for banks and insurers too.

## Cycle-average P/E

- average net margin = mean of net income ÷ revenue over the last 10 fiscal years (at least 7)
- profit at the average margin = average net margin × revenue (last 12 months)
- cycle-average EPS = that ÷ price-equivalent shares; cycle-average P/E = price ÷ that EPS

The range applies the peer P/E percentiles to profit at the average margin.

## Method fit

Every method gets **Best fit**, **Use with caution** or **Doesn't fit**, with a one-sentence
reason, from fixed rules over measured traits. No AI. Computed in the pipeline
(`company_metrics.traits`, `company_metrics.method_fit`) and, for companies not yet
refreshed, in the app with the same code (`lib/valuation/traits.js`, `lib/valuation/fit.js`).

### Traits (fiscal years with revenue, up to the last 10)

| Trait | Formula |
|---|---|
| History | number of fiscal years with revenue |
| Profitable | operating income > 0 (net income where no operating income is reported, e.g. most banks and insurers) over the last 12 months, and in how many of the last 5 fiscal years. Non-operating gains and losses don't count. |
| Margins | operating and net margin, last 12 months; average net margin over 10 years |
| Margin swing | standard deviation of yearly operating margin (at least 5 years) |
| Revenue declines | years with revenue down more than 10%; worst yearly change |
| Capital intensity | capital spending ÷ revenue, average of the last 3 fiscal years |
| Growth | revenue growth per year over 3 and 5 years |
| Dividends | fiscal years with a dividend (last 3, last 10); cuts of more than 10% per share; payout ratio = dividends paid ÷ net income (last 12 months); 5- and 10-year growth of dividends per share |

Dividends per share are adjusted for stock splits: a drop of more than 40% per share while
total dividends paid fell less than 20% is treated as a split, and earlier years are
divided by the implied ratio (AAPL and NEE 4-for-1, PGR).

### Flags

| Flag | Rule |
|---|---|
| Short history | fewer than 5 fiscal years |
| Cyclical | not short history, average 10-year net margin > 0, and either (margin swing ≥ 4 points and a year with revenue down ≥ 15%) or 3+ years with revenue down more than 10% |
| Unsteady margins | not cyclical, margin swing ≥ 6 points |
| Unprofitable | operating loss over the last 12 months |
| High growth | 3-year revenue growth ≥ 20% a year |
| Early growth | unprofitable, or high growth with operating margin (net margin for banks and insurers) under 5% |
| Consistent profit | profitable in each of the last 5 fiscal years and the last 12 months |
| Dividend payer | dividends in each of the last 3 fiscal years and payout under 100% |
| Mature dividend payer | dividend payer, consistent profit, not cyclical, not high growth, dividends in 8+ of 10 years, payout ≥ 30% |
| Capital heavy | capital spending ≥ 15% of revenue |

### Rules (checked in this order for each method)

- **Price-to-book** (banks and insurers only): Best fit.
- **Trailing P/E**: unprofitable → Doesn't fit; net loss (even with operating profit) → Doesn't fit; cyclical → caution; profitable in fewer than
  4 of 5 years → caution; unsteady margins → caution; high growth → caution; else Best fit.
- **Model Forward P/E**: bank/insurer → Doesn't fit; unprofitable with no operating profit →
  Doesn't fit; cyclical, early or high growth, uneven profits or unsteady margins → caution;
  else Best fit.
- **Cycle-average P/E**: fewer than 7 years → Doesn't fit; average margin ≤ 0 → Doesn't fit;
  cyclical → Best fit; otherwise caution.
- **EV/EBITDA**: bank/insurer → Doesn't fit; EBITDA ≤ 0 → Doesn't fit; operating loss →
  caution; capital heavy → caution; otherwise Best fit.
- **EV/Sales**: bank/insurer → Doesn't fit; early growth → Best fit; otherwise caution.
- **DCF**: bank/insurer → Doesn't fit; unprofitable, cyclical, high growth, unsteady margins
  or short history → caution; consistent profit → Best fit; otherwise caution.
- **Reverse DCF**: bank/insurer → Doesn't fit; early growth → Best fit; cyclical → caution;
  otherwise Best fit.
- **DDM**: not paid in each of the last 3 years, dividends ≥ profit, or payout under 25% (most value reaches shareholders through buybacks) → Doesn't fit;
  bank/insurer or mature dividend payer → Best fit; otherwise caution (cyclical, payout
  25–30%, or a short or uneven record).
- **Short history** turns any Best fit into caution for DCF, reverse DCF, Model Forward P/E,
  DDM and cycle-average P/E.
