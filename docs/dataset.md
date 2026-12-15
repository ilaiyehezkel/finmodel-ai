# Promise tracker dataset

What management said it would do, quoted word for word from SEC filings, and
whether it happened. Built by the promise tracker (`lib/valuation/promises.js`,
rules in `docs/valuation.md`). This file explains every exported column.

## How the data is kept

- **Nothing is overwritten.** Every tracker run adds a row to `tracker_runs`
  and its promises, judgments, guidance chain steps and as-of scores to the
  other tables. A new tracker version adds new rows; old rows stay. The
  database grants only SELECT and INSERT on these tables, even to the server.
- **Every row carries `tracker_version` and `computed_at`**: which version of
  the rules produced it and when.
- **Point in time.** `asof_scores` gives, for each quarter end, the score using
  only filings that were public on that date (see below), so the data can be
  back-tested without looking into the future.
- **Server only.** All tables have row-level security on and no policies;
  only the service role can read them. The export script needs the service-
  role key.

## Files

`scripts/export-dataset.mjs` writes five tables to `exports/<date>/`, each as
CSV and Parquet, plus a README with the schema version
(`DATASET_SCHEMA_VERSION`, now 1):

| File | One row per |
|---|---|
| `scores` | tracker run (company, version, time) |
| `asof_scores` | run and quarter end |
| `promises` | promise and run |
| `results` | promise and run (the judgment) |
| `guidance_chains` | step of a guidance chain, per run |

Join `promises` and `results` on `run_id` + `promise_id`;
`guidance_chains` to `promises` on `run_id` + `chain_id`. Before the dataset
migration is applied the export builds rows from each company's latest
result only, and `run_id` is empty.

Dates are `YYYY-MM-DD`; `computed_at` is an ISO timestamp (UTC). Empty means
not known or not applicable. In the CSV, text starting with `=`, `+`, `-` or
`@` gets a leading apostrophe so spreadsheets don't run it as a formula.

## Identifiers

- **`promise_id`**: `<accession of the filing it was made in>:<hash>`. The hash
  covers the quote, metric, target and basis (and the item, when one sentence
  promised several things, e.g. `…:airpower`). It stays the same across runs as
  long as the filing and the extracted promise are the same, so the same
  promise can be followed across runs and tracker versions.
- **`chain_id`**: `<cik>:<metric>:<period kind>:<period end>:<reported|adjusted>`,
  e.g. `21344:tax_rate:year:2026-12:reported`: all guidance given for one
  figure for one period. Empty when the promise isn't part of a chain.
- **`run_id`**: the tracker run (`tracker_runs.id`).
- **`cik`**: the SEC's company number. **`ticker`**: the ticker when computed.
- **`accession`**: the SEC filing number (`0000320193-17-000070`).

## `scores`

| Column | Meaning |
|---|---|
| run_id | The run. |
| cik, ticker | The company. |
| tracker_version | Version of the tracker rules (`TRACKER_VERSION`). |
| computed_at | When the run happened. |
| latest_accession | Newest filing the run read. |
| coverage_start, coverage_end | Filing dates of the oldest and newest filings read. |
| years | How far back it read: 5, or 10 when five years gave fewer than 8 measurable promises. |
| filings_read | Number of filings read. |
| score | Track record score, 0–100, as shown on the site on that day. Empty when fewer than the minimum number of promises had a result. |
| band | Strong record, Mixed record or Weak record. |
| resolved | Promises with a result (kept, partly kept or missed). |
| kept, partly, missed | Those results by status. |
| promises | All promises found, with or without a result. |
| cost_usd | AI cost of that run (cached answers cost nothing). |

## `asof_scores`

The score each quarter end would have shown using only what was public then.

| Column | Meaning |
|---|---|
| run_id, cik, ticker, tracker_version, computed_at | The run it was computed from. |
| coverage_start | Oldest filing the run read. Quarters soon after it rest on few promises. |
| as_of | The quarter end. |
| score, band | The score and band on that date (empty: not enough results yet). |
| resolved, kept, partly, missed | Results as of that date: reported by then, plus overdue launches and other events a filing had already said were late (below). |
| missed_overdue | Of the missed, launches and other events past their deadline plus one quarter, without their result public yet, that a filing public by then said were delayed, pushed to a later date, cancelled or not done yet. The reported result replaces this from its date on. |
| overdue_unconfirmed | Launches and other events past their deadline plus one quarter with nothing public either way. Not in the score: silence is never a miss. Events the tracker judged can't verify are always here once overdue, never missed. |
| promises_known | Promises made in filings public by that date (within the run's 5 or 10 year look-back from that date). |
| awaiting_result | Of those, promises whose deadline had passed but whose result wasn't public yet. |

Rules: a promise counts from the filing date of the filing that made it. Its
result counts from `result_public_date` (below). A launch or other event
whose deadline plus one quarter has passed without its result public counts
as missed only if a filing public by then said it was delayed, pushed to a
later date, cancelled or not done yet (`updates`, found in code when the
tracker runs: a later passage that names the event and says so, or gives a
later year than promised). Otherwise it is overdue, unconfirmed and stays out
of the score. If the tracker's final judgment is can't verify, it is
unconfirmed at every date. Financial figures wait for the filing reporting
the period. Guidance given after the
date is left out of a chain. "More than five years old" (half weight) is
measured from the date. The judgments themselves come from the run (its
rules and cached AI answers); only what was public decides what's included.
On the day a run was computed, its as-of score equals the live score (apart
from late events a filing had already flagged whose result came out after
the run's latest reported period).

## `promises`

| Column | Meaning |
|---|---|
| run_id, promise_id, chain_id, cik, ticker, tracker_version, computed_at | See above. |
| category | `financial` (financial guidance) or `goals` (growth and strategy goals, incentive pay goals, investor day targets). |
| metric | What it's about, as a code: `revenue`, `eps`, `capex`, `launch`, `customers`… |
| metric_label | The same in words ("Revenue growth"). |
| item | When one sentence promised several things, the one this row is about (e.g. "AirPower"). |
| source_form | SEC form of the filing it was made in (10-K, 10-Q, 8-K, DEF 14A). |
| source_label | The kind of document in words ("Earnings release", "Proxy statement"). |
| accession, filing_url | That filing and a link to it on sec.gov. |
| date_made | The day that filing became public. |
| quote | The promise, word for word from the filing. |
| target_text | The target as written ("approximately 19.9%"). |
| target_low, target_high | The target as numbers (equal for a single figure). Percentages are fractions: 19.9% is 0.199. |
| unit | `usd`, `usd_per_share`, `percent` or `count`. |
| comparison | `point` (one figure), `range`, `min` (at least) or `max` (at most). |
| adjusted | True for non-GAAP or adjusted measures. |
| deadline_kind | `quarter`, `year`, `multi_year` or `date`; empty when the promise has no deadline. |
| deadline_period_end | Month the promised period ends (`YYYY-MM`). |
| deadline_date | Last day of that period. |
| times_said | How many filings made it (later ones are folded in and scored once). |
| older_than_5y | Made more than five years before the run (counts half in the score). |
| previous_ceo | Made before the current CEO took over. |

## `results`

| Column | Meaning |
|---|---|
| run_id, promise_id, cik, ticker, tracker_version, computed_at | See above. |
| status | `kept`, `partly` (partly kept), `missed`, `too-early` (deadline not passed) or `cant-verify` (no clear result in later filings). |
| confidence | **`checked in code`** or **`AI judged`** (filter on this). |
| confidence_basis | Why: `sec-data` (compared in code with the SEC's financial data), `sec-data-missing` (code-checkable but no SEC figure), `number-in-exact-quote` (a number read from an exact quote in a later filing and compared in code), `deadline-not-passed`, `rule-never-mentioned-again` (a product never mentioned again while other launches were reported), `ai-read-later-filings` (the AI read later filings and decided). |
| actual_value | The result as a number (same units as the target). |
| actual_text | The result as written in the filing. |
| actual_source | `sec-data` or `filing`. |
| result_public_date | When the result became public: for a figure, the filing whose quote holds it (or the filing behind the SEC figure); otherwise the earliest piece of evidence. Empty when there's no result. |
| result_date_estimated | True when the filing date of an SEC figure wasn't recorded and the deadline plus 90 days was used instead (the longest 10-K deadline, so never too early). |
| evidence_quote, evidence_url, evidence_filed | The first piece of evidence: the quote (or the SEC figure's description), a link, its filing date. |
| evidence_count | Pieces of evidence. |
| one_time_item | A miss the company explained by a one-time item (counts half a miss). |
| note | The tracker's explanation when it couldn't decide or applied a rule. |

## `guidance_chains`

Guidance for one figure and period, step by step, as it was raised, lowered
or reaffirmed. The promise is judged against the last step given before the
period ended.

| Column | Meaning |
|---|---|
| run_id, chain_id, promise_id, cik, ticker, tracker_version, computed_at | See above. |
| metric, deadline_period_end | The figure and period. |
| step | 1 is the original guidance. |
| date_given | Filing date of that step. |
| accession, filing_url | The filing. |
| change | `original`, `raised`, `lowered`, `narrowed`, `widened` or `changed`. |
| times_reaffirmed | Later filings that repeated the same figure. |
| target_text, target_low, target_high, unit | The guidance at that step. |
| adjusted | Non-GAAP or adjusted. |
| quote | The guidance, word for word. |

## Accuracy check

`scripts/sample-accuracy.mjs --save` picks a random sample (default 200, seed
1) of judged promises (kept, partly kept, missed) from each company's latest
run at the current tracker version, taking one company at a time and rotating
through category × status groups so no company or group swamps it. Reviews
are made on `/admin/accuracy` (admin allowlist only): Correct, Wrong status,
Wrong number, Not a real promise, and a note. A new sample keeps verdicts
already given in earlier samples (or `--carry-from=<sample>`), matched by
promise ID, when the promise's status and actual are unchanged; those count
in the error rates and aren't shown for review again (the page hides reviewed
promises unless asked). The page shows the error rate
(any verdict but Correct) overall and by category, confidence label and
status, with a 95% Wilson range.

## Coverage estimate (not run)

Based on real runs (AI calls are logged in `ai_calls`):

- A fresh run read 72 TSLA filings (five years, including proxies and 8-Ks)
  for **$0.065** in 103 seconds; a fresh ten-year AAPL extraction cost $0.045
  plus about $0.02 for explanations. The tracker's built-in estimate
  (`TRACKER_ESTIMATE`) now uses these measured rates.
- Fresh five-year runs since then: AMZN $0.064 (103 s), DIS $0.086 (122 s),
  JPM $0.065 (111 s).
- All tracker AI spend since logging began (Dec 13–15, 7 companies, with many
  reruns while the rules changed) was about $2.3, or $0.33 a company: a
  ceiling, not a typical cost.
- The S&P 500 and Russell 1000 lists aren't in the database; the tiers below
  are the largest 500 and 1,000 companies by market cap (above about $17.3B
  and $5.6B), out of 4,075 companies (4,064 with a market cap).

| Tier | Companies | AI cost (typical, about $0.08 each) | Ceiling ($0.33 each) | Time (4 companies at once) |
|---|---|---|---|---|
| S&P 500 (top 500) | 500 | about $40 | about $165 | about 4 hours |
| Russell 1000 (top 1,000) | 1,000 | about $80 | about $330 | about 8 hours |
| Whole database | 4,075 | about $325 | about $1,350 | about 30 hours |

Time is limited by the SEC's 10 requests a second (about 150–250 requests a
company), not the AI. Later runs only read new filings and cost a fraction.
