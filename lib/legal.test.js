import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { needsAgreement, agreementStep, AGREEMENT_ROUTES, OPEN_ROUTES, TERMS_VERSION, PRIVACY_VERSION } from "./legal.js";

test("agreement: required until both current versions are accepted", () => {
  assert.equal(needsAgreement(null), true);
  assert.equal(needsAgreement({}), true);
  assert.equal(needsAgreement({ terms_version_accepted: null, privacy_version_accepted: null }), true);
  assert.equal(needsAgreement({ terms_version_accepted: TERMS_VERSION, privacy_version_accepted: null }), true);
  assert.equal(needsAgreement({ terms_version_accepted: TERMS_VERSION, privacy_version_accepted: PRIVACY_VERSION }), false);
});

test("agreement: bumping either version asks again", () => {
  const p = { terms_version_accepted: 1, privacy_version_accepted: 1 };
  assert.equal(needsAgreement(p, { terms: 1, privacy: 1 }), false);
  assert.equal(needsAgreement(p, { terms: 2, privacy: 1 }), true);
  assert.equal(needsAgreement(p, { terms: 1, privacy: 2 }), true);
  assert.equal(needsAgreement({ terms_version_accepted: 3, privacy_version_accepted: 2 }, { terms: 2, privacy: 2 }), false);
});

test("agreement: asked only when needed, never for signed-out or agreed users", () => {
  assert.equal(agreementStep("needed"), "ask");
  for (const st of ["ok", "signedout", "unknown"]) assert.equal(agreementStep(st), "proceed", st);
});

test("agreement: AI and result routes refuse until agreed; browsing routes stay open", () => {
  const src = (r) => readFileSync(new URL(`../app/api/${r}/route.js`, import.meta.url), "utf8");
  for (const r of AGREEMENT_ROUTES) {
    const code = src(r);
    assert.match(code, /agreementRequired\(supabase, user\)/, r);
    // The check runs right after the sign-in check, before any work.
    assert.ok(code.indexOf("agreementRequired(supabase, user)") < code.indexOf("req.json()") || !code.includes("req.json()"), r);
  }
  for (const r of OPEN_ROUTES) assert.doesNotMatch(src(r), /agreementRequired/, r);
});

test("agreement: the modal records the current versions through the database function", () => {
  const modal = readFileSync(new URL("../app/components/Agreement.js", import.meta.url), "utf8");
  assert.match(modal, /rpc\("accept_legal_terms", \{ p_terms: TERMS_VERSION, p_privacy: PRIVACY_VERSION \}\)/);
  assert.match(modal, /I agree to the Terms of Service and Privacy Policy\./);
  const sql = readFileSync(new URL("../supabase/migrations/20261212000000_legal_agreement.sql", import.meta.url), "utf8");
  assert.match(sql, /legal_accepted_at\s+= excluded\.legal_accepted_at/);
  assert.match(sql, /revoke update on public\.profiles from authenticated/);
});
