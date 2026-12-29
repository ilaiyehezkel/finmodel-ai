# Later

Work decided against for now, kept so it isn't lost.

- **BDC supplemental dividends from the filing text** (decided 2026-12-21). Today only
  filings whose XBRL separates supplemental or special dividends are split
  (`lib/market/supplementalDividends.js`). 26 BDCs describe them only in the text of their
  10-K or 10-Q, and the dividend rules judge those on the whole dividend. Reading the
  amounts from the text would change at least FDUS ($85.1M of dividends against $84.1M of
  net investment income over the 12 months to September 2026); also worth checking
  CSWC, CCAP, BCSF and OBDC. List: `exports/audit-2026-12-21-followup3/1-bdc-supplemental-dividends.csv`.
- **Industry assignments that don't match the business** (found 2026-12-21, companies over
  $10B). They change which companies a company is compared with, not a figure of its own:
  BALL, CCK, WMB, KMI, TRGP, OKE, LNG, VG, DTM, DINO, COP, BKR, FTI, RGLD, TPL,
  LEN, DPZ, RCL, CCL, EXPE, FLUT, GD, HII, MMM, ROP, KLAC, TER, FDX and FDXF. AESI (oilfield
  sand, below $10B) is stored as an oil producer. Fix: `pipeline/sector-overrides.json`.
- **Finance arms below 10% of debt** (2026-12-21). No caution label: TXT ($339M of $3,804M),
  TOL ($150M of $2,855M), TMUS (3%). CSCO finances customers but gives no separate debt.
  CPAY and WEX fund card balances with securitized debt; WEX's filing wasn't checked.
- **Amounts in `lib/valuation/financeArms.js` are dated** (2026-12-21). Balance sheet lines
  replace them where the filing shows them; the others need a check once a year.
- **Lennar's debt** (2026-12-21). Its 10-Q shows only the homebuilding debt on the balance
  sheet, so total debt stays unread between 10-Ks and its DCF hidden.
- **Debt under a wording that isn't borrowing** (2026-12-21). Royalty sales count only when
  the company tags them as debt (Alnylam's $1.7B isn't counted, ImmunityBio's $426M is).
- **Names shown surname first** (2026-12-21): "Schwab Charles", "Horton D R", "Price T Rowe
  Group". `lib/valuation/companyName.js` needs a name list for these.
- **Years without a debt figure on the Moat page** (2026-12-21). 1,538 companies have at
  least one; those years show no return. Reading older balance sheet pages would fill them.
- CYRX (Cryoport): $95M of its short-term investments is tagged as equity securities and may be mutual funds that hold bonds. The rule for shares of other companies takes it out of cash.
- MELI (MercadoLibre): long-term debt securities count at $690M; its notes show about $1,320M by type, but part of the total can't be separated from short-term.
- Long-term investments whose notes don't show how much is debt securities stay out of cash (LLY $4.0B, S $0.3B, KRYS $0.3B). For KRYS the parts suggest they are debt securities.
- **DCFs hidden at more than 5 times the price** (2026-12-21). Each needs its figures checked, then an entry in `lib/valuation/checkedDcf.js` or a fix: PR (over $10B), MGM, OSCR, CLF, NXST, MTDR, SNEX, CRK, CSTM, CXW, DEC, WLKP, LSTA, XRX. For PR, CRK and MTDR the likely cause is purchases older than two years inside the 10-year sales trend.
- **Purchases older than two years** still sit inside 5-year growth and 10-year trends.
- **Minority owners at book value** (2026-12-21). Their share can be worth much more than the balance sheet says (LNG's partnership CQP, THC's surgery centers), which leaves those DCFs too high.
- CQP: operating profit includes gains and losses on derivatives that aren't cash.
- KTOS: Orbit's date (2025-11-04) may be the signing date, not the closing.
- **Drilling spend not read for oil and gas producers** (2026-12-24). The pipeline misses it for EOG, AR and MNR (hidden by `capex_without_drilling`), and finds no capital spending at all for FANG, RRC, GPOR, CHRD, KOS, MTDR, MGY, TALO and CRGY (hidden by `capex_missing`). Reading it from the cash flow statement would bring those DCFs back.
- **S&P 500 companies missing from the database** (2026-12-24): CBOE (listed on Cboe's own exchange) and SYY (the ticker moved to Sysco Holdings Corp, CIK 2134688).
- **From here on** (decided 2026-12-24): only wrong numbers that a user reports, or that affect an S&P 500 company, are fixed now. Everything else goes in this file.
- **Refresh the one-time list every quarter.** `oneTimeItems.json` and `checkedInputs.json` are tied to one set of 12 months. When a listed company files again, its DCF is hidden until its entry is updated.
- **Return on capital in the terminal value** (method choice, not decided). It is worked out on capital that includes goodwill and after amortization of bought businesses, so companies that grew by buying others (MLM, RVTY, WAT, BDX) seem to earn 3% to 5% on new investment and most of their late cash flow is reinvested. Below 2.5% the code uses the discount rate instead, so a small change can jump the result.
- **Pipeline fixes behind the checked inputs**: net interest tags (`InterestIncomeExpenseNonoperatingNet`, `InterestExpenseOperating`) aren't read; `OtherDepreciationAndAmortization` is the whole figure at Okta but depreciation only at AMD and Marvell; an optional amortization tag missing in one period adds nothing (COHR, MRK: `AdjustmentForAmortization`); a note's D&A comes before the cash flow line's (DDOG, P); a figure tagged 1,000 times too large gets through (COHR 2023); a four-month transition period is dropped (FDXF); the 10-K's recast prior year isn't used for the 12 months (`ttmValue`: DD, GPN).
- **Profit before tax** is worked out as net income plus tax, which is off after a sale of a business or with outside owners. Corrected for the companies in `checkedInputs.json`.
- **Property trusts**: buying buildings counts as capital spending, and selling them isn't taken off (ESS: 49% of sales).
- **53-week years** aren't adjusted in growth, except TSN.
- **UHS** counts on Medicaid payments (about $1.5B in 2026) that a law already passed will cut by about $500M by 2032. The DCF doesn't model it.
- **FSLR**: the three-year capital spending average holds factory building; its low tax depends on credits that may end.
- **ORCL**: $13.3B of customer prepayments can be refunded and isn't counted as debt.
- **The same spin-off problem outside the S&P 500** hasn't been checked company by company.
- **Acquired research at drug makers** (GILD, MRK): all of it is taken out as one-time, but they spend about $1B or more on smaller deals every year, so the DCF is on the high side.
- **IFF**: its older years still hold the food ingredients business being sold.
- **Banks' and insurers' debt** (2026-12-27) is incomplete for WRB, KEY, ACGL, AIZ, AFL, BAC, STT, NTRS, CINF, CB, EG, BNY, AMP and RKT. No method uses it.
- **12-month buybacks left empty** (2026-12-27) for PANW, PLTR, SPG, LYV, AMCR, GLW, OKE, PNR, BG and ROIV. No method uses them; total payout uses fiscal years.
- **Spending on equipment leased to customers** (CAT, DE, PCAR, URI) is before what later sales of that equipment bring in, so those DCFs are on the low side.
- **Older fiscal years' debt** can still count a line twice (AMD 2025, ORLY, AZO, HPE, ADI, AMAT, PH), and 13 companies outside the S&P 500 may have it now (STWD, CPRI, MATX).
- **Lennar's cash** still includes $73M of restricted cash. The methods that use it are hidden.
- **Small banks whose sales are only their fees** (2026-12-27): MNSB, ASRV, FVCB. No bank method uses sales.
- **L3Harris 12-month sales** (2026-12-28) are missing: its quarter ending January 2, 2026 holds the whole year's sales. DCF, reverse DCF, forward P/E, EV/Sales and cycle P/E are hidden.
- **Closing prices don't refresh on the live site** (2026-12-28): the requests come back without a price, and the page keeps the older close without saying so.

## Asked for on 2026-12-28, not started

- **Total Payout Model:** it starts from a 3-year average that's out of date (Mastercard uses $12.8B). Compare that with the last 12 months, limited to free cash flow.
- **Drug companies:** treat acquired research as a normal cost, using the 5-year average.
- **UHS:** add a line about the Medicaid cuts expected by 2032.
- **Moat, Apple:** its Moat page finds no clear advantage. Look into why the method misses it, and whether other well-known companies have the same problem.

## Noted on the approved demo (2026-12-29), not started

- **Moat, Costco:** the page shows no clear sign of a cost advantage, and its low gross margin is graded "Weak", although low markups are its strategy.
- **Management, Mastercard:** its score of 80 leans on small promises like dividends and tax rates.
- **DCF, Mastercard:** its comparison group includes poor matches like Dolby and Royal Gold.
