# AI costs, data health and the status page

## Models and tasks

Every AI call goes through `aiCall(task, …)` in `lib/ai/index.js`. Model
names, tasks, output caps and the daily budget live only in
`lib/ai/config.js` (a test fails if a model name appears anywhere else, or
if Opus is configured).

| Task | Model | Used for |
|---|---|---|
| safety | Haiku | the safety screen on every chat message |
| promise-filter | Haiku | dropping filing passages that aren't promises |
| promise-proxy | Haiku | reading incentive pay goals and results from proxy statements |
| moat-filter | Haiku | keeping 10-K sentences with concrete evidence for the Moat page |
| moat-verify | Haiku | checking each moat quote shows its type is present or weakening |
| chat-simple | Haiku | short definitional questions in Build mode |
| learn-short | Haiku | short Learn questions, gentle feedback on a wrong practice answer |
| engine-extract | Haiku → Sonnet | DCF/LBO/unit economics/cap table assumptions (JSON) |
| assumptions | Haiku → Sonnet | valuation assumption proposals |
| promise-extract | Haiku → Sonnet | listing promises from filing passages |
| promise-match | Haiku → Sonnet | checking promises against later filings |
| build-model | Sonnet | full Build-mode models |
| engine-interpret | Sonnet | interpretation of computed engine outputs |
| model-question | Sonnet | typed questions about a model or lesson |
| learn-lesson, learn-explain | Sonnet | Learn lessons and "Explain that differently" |
| promise-explain | Sonnet | one-time-item explanations for missed promises |
| moat-extract | Sonnet | sorting that evidence by moat type, for or against, with word-for-word quotes |

**Escalation.** Haiku → Sonnet tasks retry once on Sonnet when Haiku's answer
fails the existing checks: JSON the engine accepts (engine-extract), a
proposal `parse` accepts (assumptions), more than a fifth of quotes failing
word-for-word validation (promise-extract, promise-match). Every call is
logged with `escalatable` (a first Haiku attempt) and `escalated` (the
Sonnet retry), so the status page shows the escalation rate per task.

**Caching.** System prompts of 2,000+ characters, conversation history, and
long single messages (filing passages) get prompt-cache breakpoints.
Results are reused: extraction per filing (`guidance_excerpts`), tracker
results per company until a new filing, and match, explanation, proposal and
engine results by exact input (`ai_cache`).

## Budget

`DAILY_BUDGET_USD` (UTC day) in `lib/ai/config.js`. At 80% and again at 100%,
a GitHub issue is opened once (you get the email). At 100% the promise
tracker and assumption proposals pause with a friendly message; the safety
check, modeling chat and Learn mode keep working.

`HARD_CEILING_USD` ($30, three times the budget) is the hard stop: at that
spend every AI call is refused before it's made, including the AI safety
screen, modeling chat and Learn mode, until midnight UTC. Users see "AI
features are temporarily unavailable" and no daily message is used; the
keyword safety check (no AI) keeps running. A GitHub issue opens once that
day (stored as alert level 300). Scripts also stop at their own per-run cap
(`AI_RUN_CAP_USD`, `--max-spend=N`).

**Limits hold for calls made at the same time.** Before a call, its highest
possible cost is written to `ai_calls` (`reserveSpend` in `lib/ai/index.js`),
then the day's total is read; the call is refused when that total would pass
the budget or the ceiling. Afterwards the row gets the real cost. Because the
highest cost is counted while calls are running, features can pause a little
before the exact figure. If the ledger can't be written or read, no call is
made. A timed-out call may have been billed, so its reserved cost stays
counted.

## Monthly cap

One cap for everything together: all users, all features, the nightly
pre-read, scripts and the health check. It is **$50** a month to start. Change
it on `/admin/status` (a number from 0 to 1,000; raising it asks first). 0 means
no new AI calls. A month is a UTC calendar month, like the UTC day the daily
limits use. The daily limits stay as they are, and whichever is reached first
applies.

- **At the cap** no new AI call is made, including the AI safety screen (the
  keyword safety check keeps running). Users see "AI features have reached this
  month's limit. Saved results still work. New AI requests start again on
  January 1." with the right date, and no daily message is used.
- **Before each call** its highest possible cost is written first and the
  month's total is read after it, the same way as for the daily limits, so
  calls made at the same time can't pass the cap together. A call that might
  not fit is refused, so AI can stop slightly under the cap.
- **If the spend or the cap can't be read**, no call is made.
- **Where it's kept:** `public.ai_settings` (one row, service role only), from
  migration `20261229000000_ai_monthly_cap.sql`. The database adds up the month
  (`public.ai_month_spend`), so the API's 1,000-row limit doesn't matter.
  Until the migration is applied the cap is $50, can't be changed, and the app
  adds up the rows itself.
- No GitHub issue is opened for the monthly cap. Check `/admin/status`.

Scripts that name a model themselves (`scripts/health-check.mjs`,
`scripts/eval-promise-filter.mjs`) use `aiDirect` in `lib/ai/index.js`, which
counts toward the same limits. The health check skips its model test when a
limit is reached. Only `scripts/estimate-ai-costs.mjs` calls the AI service
directly: it counts tokens, which is free.

**Saved results never stop.** An answer in `ai_cache` is used whatever has been
spent, stored moat and tracker results are read without AI, and assumption
suggestions use an earlier answer to the same request, else the company's own
history, when a limit is reached. In chat, a DCF, LBO, unit economics or cap
table request that was answered before in exactly the same words comes back
from its saved answers. Other chat and Learn replies aren't reused, but saved
conversations still open, and Learn steps written from templates still work.

The issue needs two environment variables on the server (Vercel):
`GITHUB_REPOSITORY` (`owner/repo`) and `GITHUB_ISSUES_TOKEN` (a fine-grained
token with Issues: read and write on this repository only). Without them
the alert is recorded but no issue is opened.

The token expires on 2027-12-13 (default in `lib/health/checks.js`). Set
`GITHUB_ISSUES_TOKEN_EXPIRES` (YYYY-MM-DD) in Vercel when you replace it; the
health workflow reads the optional repository variable `ISSUES_TOKEN_EXPIRES`
(GitHub doesn't allow names starting with `GITHUB_`). From 30 days before,
the Monday health check opens an issue, and /admin/status shows the days left.

## AI unavailable

When Anthropic answers with a spending-limit or credit error, AI features
show "AI features are temporarily unavailable" for 30 minutes (then try
again), the request doesn't use a daily message (refunded if it was already
counted), and `ai_status` records it for the status page and health check.

## Workflows

- `damodaran.yml`: January 15 and February 3. Downloads Damodaran's tables;
  if they carry a new date, writes the new snapshot, updates every reference,
  runs the tests, and commits only if they pass. Otherwise opens an issue.
- `health.yml`: Mondays 12:00 UTC. Checks pipeline runs, price age, overdue
  filings, missing industries and peer groups, Damodaran age, the configured
  models (one 1-token message each) and billing errors. Results go to
  `health_checks`; anything not ok opens an issue. Needs the
  `ANTHROPIC_API_KEY` repository secret.

## Status page

`/admin/status`, for emails in `public.admin_allowlist` only (others get a
404 from the API): latest run of each job, the latest health checks, spend by
day, feature and model, escalation rate, today's budget use, and the month's
spend against the monthly cap, with a field to change the cap.

## Cost estimate

`node --env-file=.env.local scripts/estimate-ai-costs.mjs` prints before and
after estimates for a Build-mode DCF, a Learn lesson, an assumptions proposal
and a META tracker run.

## Nightly pre-read (off until approved)

`.github/workflows/preread.yml` runs `scripts/preread.mjs` daily at 10:30 UTC
for the 100 largest companies by market cap: the management promise tracker
and moat evidence, largest first. Once a company is covered it is refreshed
only after a new 10-K or 10-Q (moat evidence: a new 10-K). Every other
company is read the first time someone opens it, then saved. It is off until the repository variable `PREREAD_ENABLED` is set to
`true`; the manual run defaults to a dry run (estimate only, no AI).

- Hard cap: `--max-spend=1` sets `AI_RUN_CAP_USD`, so no call is made that
  would take the night over $1. New reads and refreshes share it; the night
  stops as soon as the next company's estimate would go over.
- Its calls are logged as `preread:<feature>` and run with `AI_BACKGROUND=1`.
  They count toward the monthly cap and the $30 hard ceiling but not the $10 daily budget, so
  pre-reading never pauses features for users (lib/ai/index.js
  `userSpentToday`; the admin status page's budget line leaves them out too).
- One company at a time, with a pause, and an SEC check before each company
  (the SEC briefly refuses requests after sustained volume; a run never reads
  filings while refused).
