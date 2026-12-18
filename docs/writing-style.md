# Writing style

How FinModel talks to people. It applies to every word a user can see: pages, buttons, tooltips, error messages, empty states, the glossary, Learn mode, Build mode suggestions, the About page and the notes in Excel exports.

It doesn't apply to the Terms and Privacy pages, which stay as they are, or to quotes from SEC filings, which are always shown word for word.

## Who we write for

A smart 15-year-old who has never invested. They're curious and quick, but they don't know finance words. If they would need to Google a word, change it or explain it in the same sentence.

## The rules

**Lead with the answer.** Say what a number means before showing it.

- Before: "Return on capital vs cost of capital: −0.0 pts"
- After: "Earns about what its money costs: 8.0% vs 8.0%."

**Plain words over finance words.** When a finance term can't be avoided (free cash flow, P/E), explain it in a short clause the first time it appears on each page, and link it to its glossary tooltip (`<Term>` in `app/valuation/components/report`).

- Before: "Net debt ÷ EBITDA 3.1"
- After: "Debt equals about 3 years of profit (net debt ÷ EBITDA: 3.1)."

**Short sentences.** One idea per sentence. Don't pack several numbers into one sentence.

- Before: "Results came close to guidance in 14 of 20 numeric forecasts; 6 were further off (4 above, 2 below)"
- After: "They hit their own forecast 14 out of 20 times. When they missed, it was more often on the good side (4 times) than the bad side (2 times)."

**Say who.** "Similar companies: 20.3%", not "Peer median 20.3%".

**Labels and buttons are short and literal.** Say what happens when you click. "See all promises", not "Explore the track record". "Read the annual reports", not "Unlock insights".

**Keep jargon off the default view.** These words never appear on a page's first view: NOPAT, invested capital, WACC, basis points, GAAP / non-GAAP, terminal value, percentile. They can appear in a Details tab, always with a plain explanation next to them.

## Banned

- The long dash (em dash). Use a full stop, a comma, a colon or brackets instead. A lone dash standing in for a missing number in a table is fine.
- Filler words: additionally, crucial, robust, leverage (as a verb, or meaning debt), delve, landscape, comprehensive, seamless. "Leveraged buyout" is the name of a deal type and stays, explained the first time.
- "Not X but Y" constructions. Say what it is.
- One-line dramatic closers ("And that changes everything.").
- Hype: "powerful", "cutting-edge", "unlock", "supercharge".

## Never change

- Numbers, dates and company names.
- Quotes from SEC filings. They stay word for word.
- The meaning of the disclaimer.
- The no-recommendation rules: no "undervalued", "overvalued", "buy", "sell", ratings or price targets, and no verdicts on whether a company has a moat ("wide", "narrow" or "no moat"). The only verdict is the one the user records.

## How it's checked

`lib/writing.test.js` scans the text in `app/` and the content files in `lib/` and fails on a long dash or a filler word. It skips comments, AI instructions (which users never see), filing quotes and the legal pages. The rules for AI-written text shown on the Moat page (`lib/valuation/moatSummary.js`) drop any sentence that breaks them before it's saved.
