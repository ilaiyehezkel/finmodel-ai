# IEX HIST (TOPS) test: could free IEX prices replace Finnhub closes?

Test only. Nothing here is shown to users, Finnhub stays the price source, and no job runs it.

## Status: paused

IEX's market data page now says HIST data isn't available for direct download. We've asked IEX by email how to get it. Until they answer, the test is paused: the script stays in the repository but isn't run.

(Before that notice, the download list behind the page, `iextrading.com/api/1.0/hist`, already answered automated requests with 403 Forbidden.)

The script is built and checked:

- `node scripts/iex-hist-test.mjs --self-test` decodes a small pcap and pcapng file end to end (gzip, pcap or pcapng, Ethernet, IPv4, UDP, IEX-TP, TOPS trade reports), skips extended-hours trades, and maps our tickers to IEX symbols (BRK-B → BRK.B).
- A run against a one-day sample file loaded all 4,075 companies, ranked them by market value, and wrote the full report.

## How to run it (once IEX makes the files available)

1. Download the TOPS files (`*TOPS*.pcap.gz`) for the last 10 trading days from IEX's market data page into one folder. Or save their download links in a text file, one per line.
2. Run, from the project folder:

```
node --env-file=.env.local scripts/iex-hist-test.mjs --dir=<folder> --report=docs/iex-hist-test.md
node --env-file=.env.local scripts/iex-hist-test.mjs --list=<links.txt> --report=docs/iex-hist-test.md
```

The files are streamed and decoded as they are read; nothing is unzipped to disk. The report replaces this page.

## What the report will show

For the top 100, 500, 1,000 and all companies by market value:

- Coverage: the share with an IEX trade every day, and the share missing at least one day.
- Staleness, for companies that miss days: how old the latest IEX trade is on the last day (1 day, 2 to 5, more than 5, never).
- Accuracy: median, 95th percentile and worst difference between the last IEX trade and the Finnhub close. We store only the latest Finnhub close, not a history, so accuracy is measured on that one day.
- Pass or fail against the bar: at least 99% with an IEX trade no older than 1 trading day, median difference under 0.1%, 95th percentile under 0.5%.
- The 20 largest differences, and every company with no IEX trade at all, with a likely reason (OTC, ADR, share class, BDC, new listing).
- Spot checks: BRK-B, GOOGL, ADRs and BDCs. BRK-A and GOOG aren't in our company list.
- Running cost: gigabytes read per day and the time to stream and decode them.

## Choices made

- IEX price: the last regular-hours trade on IEX that day. Extended-hours trades are skipped. IEX's own official closing price is only published for IEX-listed stocks, so it isn't used.
- Finnhub price: the close stored in the `prices` table.
