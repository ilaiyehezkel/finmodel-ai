import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { VALUATION_ALLOWLIST, canUseValuation } from "./valuationAccess.js";

const confirmed = (email) => ({ email, email_confirmed_at: "2026-01-01T00:00:00Z" });

test("valuation allowlist: only listed, confirmed emails get in", () => {
  assert.deepEqual(VALUATION_ALLOWLIST, ["ilaiyehezkel@gmail.com"]);
  assert.equal(canUseValuation(confirmed("ilaiyehezkel@gmail.com")), true);
  assert.equal(canUseValuation(confirmed("  ILAIYEHEZKEL@gmail.com ")), true);
  assert.equal(canUseValuation(confirmed("someone@example.com")), false);
  assert.equal(canUseValuation({ email: "ilaiyehezkel@gmail.com" }), false, "unconfirmed email");
  assert.equal(canUseValuation(confirmed("ilaiyehezkel@gmail.com.evil.com")), false);
  assert.equal(canUseValuation(null), false);
  assert.equal(canUseValuation({}), false);
});

test("every /api/valuation route checks the allowlist after sign-in", () => {
  const dir = new URL("../app/api/valuation/", import.meta.url);
  const routes = readdirSync(dir);
  assert.ok(routes.length >= 5);
  for (const r of routes) {
    const src = readFileSync(new URL(`${r}/route.js`, dir), "utf8");
    if (r === "tape") {
      // Tickers only (no prices) for anyone not on the allowlist.
      assert.match(src, /if \(!canUseValuation\(user\)\) return NextResponse\.json\(\{ tape: FALLBACK_TAPE \}\)/);
      continue;
    }
    assert.match(src, /const notAllowed = valuationBlocked\(user\);\s*\n\s*if \(notAllowed\) return notAllowed;/, `${r} must call valuationBlocked`);
    const handler = src.slice(src.search(/export async function (GET|POST)/));
    assert.ok(handler.indexOf("valuationBlocked(user)") > 0, `${r} gates inside its handler`);
    assert.ok(handler.indexOf("valuationBlocked(user)") < handler.search(/loadCompany|searchCompanies|loadPeers|proposeFor/), `${r} checks before loading data`);
  }
});

test("all /valuation pages go through the server-side allowlist layout", () => {
  const src = readFileSync(new URL("../app/valuation/layout.js", import.meta.url), "utf8");
  assert.match(src, /auth\.getUser\(\)/);
  assert.match(src, /if \(!canUseValuation\(user\)\) return <ComingSoon \/>;/);
  assert.doesNotMatch(src, /"use client"/);
});

test("the public home page shows no market prices", () => {
  const snap = JSON.parse(readFileSync(new URL("../app/components/landing/showcase.json", import.meta.url), "utf8"));
  assert.equal(snap.price, undefined);
  assert.equal(snap.priceTime, undefined);
  const landing = readFileSync(new URL("../app/components/landing/LandingClient.js", import.meta.url), "utf8");
  const previews = readFileSync(new URL("../app/components/landing/previews.js", import.meta.url), "utf8");
  assert.doesNotMatch(landing, /\/api\/valuation/);
  assert.doesNotMatch(previews, /SHOWCASE\.price\b|t\.price/);
});
