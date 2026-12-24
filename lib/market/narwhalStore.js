// Database store for Narwhal prices and credit use (migration
// 20261224000000_narwhal_prices.sql). Uses the secret key (service role):
// users can't read these tables. Server only.
//
// Fails closed: if the tables aren't there or a call errors, reserve()
// returns null (not false, which means over budget), so nothing is fetched
// and saved prices are used.

import { createClient } from "@supabase/supabase-js";
import { createNarwhalClient, createPriceService, MONTHLY_CAP_MICRO, BALANCE_FLOOR_MICRO } from "./narwhal.js";

export function createNarwhalDbStore(db) {
  return {
    async readPrices(symbols) {
      const out = new Map();
      for (let i = 0; i < symbols.length; i += 500) {
        const read = () => db.from("narwhal_prices").select("symbol, listing_id, close, close_date, fetched_at").in("symbol", symbols.slice(i, i + 500));
        let { data, error } = await read();
        if (error) ({ data, error } = await read());
        // Not "no saved prices": the caller would buy them all again.
        if (error) throw new Error("saved prices couldn't be read");
        for (const r of data || []) out.set(r.symbol, r);
      }
      return out;
    },
    async savePrices(rows) {
      await db.from("narwhal_prices").upsert(rows, { onConflict: "symbol" });
    },
    async reserve(month, costMicro, { capMicro = MONTHLY_CAP_MICRO, floorMicro = BALANCE_FLOOR_MICRO } = {}) {
      try {
        const { data, error } = await db.rpc("narwhal_reserve", { p_month: month, p_cost: costMicro, p_cap: capMicro, p_floor: floorMicro });
        if (error) return null;
        return data === true;
      } catch {
        return null;
      }
    },
    async settle(month, { refundMicro = 0, prices = 0, balanceMicro = null, stop = false }) {
      try {
        await db.rpc("narwhal_settle", { p_month: month, p_refund: refundMicro, p_prices: prices, p_balance: balanceMicro, p_stop: stop });
      } catch { /* the reservation stays counted: errs on the side of spending less */ }
    },
    async usage(month) {
      const { data, error } = await db.from("narwhal_usage").select("*").eq("month", month).maybeSingle();
      return error ? null : data;
    },
  };
}

let service = null;

// The shared price service for server routes, or null when the keys aren't
// set (then no Narwhal prices are shown).
export function narwhalPriceService(env = process.env) {
  if (service) return service;
  if (!env.NARWHAL_API_KEY || !env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return null;
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  service = createPriceService({ client: createNarwhalClient({ apiKey: env.NARWHAL_API_KEY }), store: createNarwhalDbStore(db) });
  return service;
}
