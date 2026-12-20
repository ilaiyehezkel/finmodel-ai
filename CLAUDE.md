# Standing rules

These apply in every session.

## Secrets
- Never read, print, or modify `.env.local`.
- Never log, print, or echo any API key or secret, in code, terminal output, commits, or reports. (Running npm scripts that load `.env.local` via `--env-file` is fine; just don't open or show the file.)

## Real database
- Never create, change or delete users, allowlist entries or other rows in the real database without asking first.

## AI spend
- Before any AI run estimated to cost more than $1, stop and show the cost estimate (for the pipeline: `npm run pipeline:estimate`). Wait for approval before running it.

## Finishing a task
- When a task is done: run the tests (`npm test`), then commit and push.
- If tests fail, don't push; report the failure.

## User-facing text
- Never use the word "Claude" in any user-facing text (UI copy, pages, exports, emails, error messages). Exception: the Terms of Service and Privacy Policy pages (`app/terms/`, `app/privacy/`) may name Claude and Anthropic, because they must say who processes user data.
- Never use "undervalued", "overvalued", "buy", "sell", ratings, or price targets as recommendations. Describe what the model shows (for example, a model value compared with the market price) without telling anyone what to do.
