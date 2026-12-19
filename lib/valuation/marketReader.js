// The Supabase client server routes use to read the market tables. The
// stored Finnhub data (prices, company_metrics, sector_stats) is
// server-only (migration 20261225000000): users can't read it through the
// database API, so the routes read with the secret key, after checking
// sign-in and the allowlist, and send only what a page needs. Falls back
// to the user's client when the secret key isn't set (local setups without
// it; those tables then can't be read).

import { adminClient } from "./promiseStore";

export function marketReader(userClient, env = process.env) {
  return adminClient(env) || userClient;
}
