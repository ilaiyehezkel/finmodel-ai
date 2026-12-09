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
