import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkPipeline, checkPrices, checkFilings, checkClassification, checkDamodaran, checkModels, checkAnthropicBilling, issueBody } from "./checks.js";

const now = new Date("2026-12-14T12:00:00Z"); // a Monday

test("pipeline: failed and skipped runs fail; partial runs warn", () => {
  const ok = checkPipeline([
    { kind: "nightly", started_at: "2026-12-12T07:30:00Z", status: "succeeded" },
    { kind: "weekly", started_at: "2026-12-13T09:00:00Z", status: "succeeded" },
  ], now);
  assert.equal(ok.status, "ok");
  const skipped = checkPipeline([
    { kind: "nightly", started_at: "2026-12-09T07:30:00Z", status: "succeeded" },
    { kind: "weekly", started_at: "2026-12-13T09:00:00Z", status: "succeeded" },
  ], now);
  assert.equal(skipped.status, "fail");
  assert.match(skipped.summary, /no nightly run since 2026-12-09/);
  const failed = checkPipeline([
    { kind: "nightly", started_at: "2026-12-12T07:30:00Z", status: "failed" },
    { kind: "weekly", started_at: "2026-12-13T09:00:00Z", status: "partial" },
  ], now);
  assert.equal(failed.status, "fail");
  assert.match(failed.summary, /1 nightly run failed/);
  assert.equal(checkPipeline([{ kind: "nightly", started_at: "2026-12-12T07:30:00Z", status: "succeeded" }, { kind: "weekly", started_at: "2026-12-13T09:00:00Z", status: "partial" }], now).status, "warn");
});

test("prices: more than 3 trading days old fails (weekends don't count)", () => {
  // Wednesday Dec 9 → Monday Dec 14: Thu, Fri, Mon = 3 trading days.
  assert.equal(checkPrices([{ ticker: "A", price_time: "2026-12-09T21:00:00Z" }], now).status, "ok");
  const r = checkPrices([{ ticker: "A", price_time: "2026-12-08T21:00:00Z" }, { ticker: "B", price_time: null }], now);
  assert.equal(r.status, "fail");
  assert.deepEqual(r.details.stale, ["A"]);
  assert.deepEqual(r.details.missing, ["B"]);
  assert.match(r.summary, /1 company has no price yet: B/);
});

test("filings, classification, Damodaran age", () => {
  assert.equal(checkFilings([{ ticker: "A", filing_overdue: true }, { ticker: "B" }]).status, "warn");
  const c = checkClassification([{ ticker: "A", industry: "Other" }, { ticker: "B", industry: "Widgets" }, { ticker: "C", industry: "Banks" }, { ticker: "V", industry: "Payments" }], new Set(["Banks"]), new Set(["V"]));
  assert.deepEqual(c.details.noIndustry, ["A"]);
  assert.deepEqual(c.details.noPeers, ["B"]);
  assert.equal(checkDamodaran("2026-01-05", now).status, "ok");
  assert.equal(checkDamodaran("2025-01-05", new Date("2026-02-20T00:00:00Z")).status, "ok", "13 months");
  assert.equal(checkDamodaran("2025-01-05", new Date("2026-03-01T00:00:00Z")).status, "fail", "14 months");
});

test("AI models and billing", () => {
  assert.equal(checkModels([{ model: "m", ok: true, warnings: [] }]).status, "ok");
  assert.equal(checkModels([{ model: "m", ok: true, warnings: ["model m is deprecated"] }]).status, "warn");
  assert.equal(checkModels([{ model: "m", ok: false, status: 404, error: "model not found" }]).status, "fail");
  const skipped = checkModels([{ model: "m", skipped: true }]);
  assert.equal(skipped.status, "ok", "our own AI limit isn't a fault with the model");
  assert.match(skipped.summary, /^Not checked, the AI spending limit is reached: m/);
  const limit = { model: "m", ok: false, limit: true, error: "You have reached your specified API usage limits." };
  assert.equal(checkModels([limit]).status, "ok", "billing is its own check");
  assert.equal(checkAnthropicBilling([limit]).status, "fail");
  assert.equal(checkAnthropicBilling([], [{ error: "Your credit balance is too low" }]).status, "fail");
  assert.equal(checkAnthropicBilling([], [{ error: "Overloaded" }]).status, "ok");
  assert.match(issueBody([{ id: "prices", status: "fail", summary: "x" }, { id: "filings", status: "ok", summary: "y" }], "2026-12-14"), /1 of 2 checks/);
});

test("workflows: scheduled, least permissions, never triggered by a push", () => {
  const h = readFileSync(new URL("../../.github/workflows/health.yml", import.meta.url), "utf8");
  const d = readFileSync(new URL("../../.github/workflows/damodaran.yml", import.meta.url), "utf8");
  for (const y of [h, d]) {
    assert.doesNotMatch(y, /^\s*(push|pull_request):/m);
    assert.match(y, /workflow_dispatch/);
  }
  assert.match(h, /cron: "0 12 \* \* 1"/);
  assert.match(h, /contents: read/);
  assert.match(d, /cron: "0 14 15 1 \*"/);
  assert.match(d, /cron: "0 14 3 2 \*"/);
  assert.match(d, /steps\.test\.outcome == 'success'/, "commits only after the tests pass");
});

test("issues token: ok until 30 days before expiry, then an issue; expired fails", async () => {
  const { checkTokenExpiry, tokenExpiryDate, ISSUES_TOKEN_EXPIRES } = await import("./checks.js");
  assert.equal(ISSUES_TOKEN_EXPIRES, "2027-12-13");
  assert.equal(tokenExpiryDate({}), "2027-12-13");
  assert.equal(tokenExpiryDate({ GITHUB_ISSUES_TOKEN_EXPIRES: "2028-12-01" }), "2028-12-01");
  assert.equal(tokenExpiryDate({ GITHUB_ISSUES_TOKEN_EXPIRES: "soon" }), "2027-12-13");
  assert.equal(checkTokenExpiry("2027-12-13", new Date("2027-11-12T12:00:00Z")).status, "ok", "31 days left");
  const w = checkTokenExpiry("2027-12-13", new Date("2027-11-13T12:00:00Z"));
  assert.equal(w.status, "warn");
  assert.equal(w.details.daysLeft, 30);
  assert.equal(checkTokenExpiry("2027-12-13", new Date("2027-12-13T12:00:00Z")).status, "fail");
});
