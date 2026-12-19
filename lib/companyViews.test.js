import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { memoryAllow, companyViewAllowed, normalizeTicker, _resetCompanyViews, COMPANY_VIEWS_PER_HOUR } from "./companyViews.js";
import { PEER_TTL_MS, OWN_TTL_MS } from "./market/narwhal.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("at most 30 different companies an hour per user; reopening one doesn't count", () => {
  _resetCompanyViews();
  assert.equal(COMPANY_VIEWS_PER_HOUR, 30);
  const t0 = 1_000_000;
  for (let i = 0; i < 30; i++) assert.equal(memoryAllow("u1", `T${i}`, t0 + i), true);
  assert.equal(memoryAllow("u1", "T31", t0 + 100), false);
  assert.equal(memoryAllow("u1", "T5", t0 + 100), true, "already opened");
  assert.equal(memoryAllow("u2", "T31", t0 + 100), true, "per user");
  assert.equal(memoryAllow("u1", "T31", t0 + 3600_000), true, "an hour later");
  assert.equal(normalizeTicker("brk.b"), "BRK-B");
});

test("the database limit holds across servers; its absence leaves the memory limit", async () => {
  _resetCompanyViews();
  const denying = { rpc: async () => ({ data: false, error: null }) };
  assert.equal(await companyViewAllowed(denying, "u", "AAPL"), false);
  const missing = { rpc: async () => ({ data: null, error: { message: "function does not exist" } }) };
  assert.equal(await companyViewAllowed(missing, "u", "MSFT"), true);
  assert.equal(await companyViewAllowed(null, null, "MSFT"), false, "no user, no price");
});

test("company price endpoints: sign-in, allowlist, then the per-user limit; no endpoint lists peer prices", () => {
  for (const r of ["company", "assumptions"]) {
    const src = read(`../app/api/valuation/${r}/route.js`);
    const h = src.slice(src.search(/export async function (GET|POST)/));
    assert.ok(h.indexOf("if (!user)") < h.indexOf("valuationBlocked(") && h.indexOf("valuationBlocked(") < h.indexOf("companyLimited(") && h.indexOf("companyLimited(") < h.indexOf("loadCompany("), r);
  }
  assert.equal(existsSync(new URL("../app/api/valuation/peers/route.js", import.meta.url)), false, "the peer list endpoint is gone");
  assert.doesNotMatch(read("./valuation/data.js"), /export async function loadPeers/);
  assert.doesNotMatch(read("../app/valuation/components/PeerStrip.js"), /fetch\(/);
});

test("peer prices are saved 30 days, the company's own 1 day", () => {
  assert.equal(PEER_TTL_MS, 30 * 86400000);
  assert.equal(OWN_TTL_MS, 86400000);
});

test("migration: stored Finnhub tables and company_views are server-only", () => {
  const sql = read("../supabase/migrations/20261225000000_server_only_finnhub_and_company_views.sql");
  assert.match(sql, /array\['prices', 'company_metrics', 'sector_stats'\]/);
  assert.match(sql, /drop policy if exists %I on public\.%I', t \|\| '_read'/);
  assert.match(sql, /revoke all on public\.%I from public, anon, authenticated/);
  assert.doesNotMatch(sql, /create policy/);
  assert.doesNotMatch(sql, /grant [^;]* to authenticated/);
  assert.match(sql, /alter table public\.company_views enable row level security/);
  assert.match(sql, /revoke all on function public\.note_company_view\(uuid, text, integer\) from public, anon, authenticated/);
  // No route reads those tables with the user's client.
  assert.match(read("../app/api/valuation/moat/route.js"), /reader: db \|\| supabase/);
  for (const r of ["company", "assumptions"]) assert.match(read(`../app/api/valuation/${r}/route.js`), /loadCompany\(db,/);
});
