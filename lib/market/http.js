// Rate-limited HTTP with retries. Used for the SEC (under 10 requests per
// second, per its fair access rules) and Finnhub (60 calls per minute on the
// free tier). `fetchImpl`, `now` and `sleep` are injectable so tests never
// touch the network or wait in real time.

export const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Spaces requests at least `minIntervalMs` apart, across all callers.
export class RateLimiter {
  constructor(minIntervalMs, { now = () => Date.now(), sleep = realSleep } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.now = now;
    this.sleep = sleep;
    this.next = 0;
  }

  async wait() {
    const t = this.now();
    const at = Math.max(t, this.next);
    this.next = at + this.minIntervalMs;
    if (at > t) await this.sleep(at - t);
  }

  // Pushes every later request back, e.g. after a 429.
  pause(ms) {
    this.next = Math.max(this.next, this.now() + ms);
  }
}

export class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
  }
}

// GET with the limiter, retrying 429 and 5xx responses with backoff.
// timeoutMs: gives up on one try after that long (the SEC's search can hang).
// Never includes headers (which may carry API keys) in errors or logs.
export async function limitedGet(url, {
  limiter, headers = {}, fetchImpl = fetch, retries = 4, backoffMs = 1000, as = "json", sleep = realSleep, timeoutMs = null,
} = {}) {
  for (let attempt = 0; ; attempt++) {
    await limiter.wait();
    let res;
    try {
      res = await fetchImpl(url, timeoutMs ? { headers, signal: AbortSignal.timeout(timeoutMs) } : { headers });
    } catch (err) {
      if (attempt >= retries) throw err;
      await sleep(backoffMs * 2 ** attempt);
      continue;
    }
    if (res.ok) {
      if (as === "json") return res.json();
      if (as === "text") return res.text();
      return res;
    }
    if (res.status === 404) return null;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= retries) throw new HttpError(res.status, url);
    const retryAfter = Number(res.headers?.get?.("retry-after"));
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoffMs * 2 ** attempt;
    limiter.pause(wait);
  }
}
