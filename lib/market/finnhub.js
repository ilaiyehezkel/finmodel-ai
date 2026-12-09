// Finnhub quotes. The free tier allows 60 calls a minute; requests are
// spaced to stay under that. The API key goes in a header, never the URL,
// so it can't appear in logs or error messages.

import { RateLimiter, limitedGet } from "./http.js";

export const FINNHUB_CALLS_PER_MINUTE = 55; // under the free tier's 60

// SEC tickers use "-" for share classes (BRK-B); Finnhub uses "." (BRK.B).
export function toFinnhubSymbol(ticker) {
  return ticker.replace(/-/g, ".");
}

export function createFinnhubClient({ apiKey, fetchImpl = fetch, now, sleep } = {}) {
  if (!apiKey) throw new Error("FINNHUB_API_KEY is not set.");
  const limiter = new RateLimiter(60000 / FINNHUB_CALLS_PER_MINUTE, { now, sleep });
  const headers = { "X-Finnhub-Token": apiKey };

  return {
    limiter,
    // { price, time } or null when Finnhub has no price for the symbol.
    async quote(ticker) {
      const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(toFinnhubSymbol(ticker))}`;
      const q = await limitedGet(url, { limiter, headers, fetchImpl, retries: 3, backoffMs: 20000, sleep });
      if (!q || !(q.c > 0) || !(q.t > 0)) return null;
      return { price: q.c, time: new Date(q.t * 1000).toISOString() };
    },
  };
}
