// The writing rules (docs/writing-style.md): no long dashes and no filler
// words in anything a user can read. Scans the text in app/ and lib/ (string
// literals and JSX text, comments removed). Skipped: the Terms and Privacy
// pages, AI instructions (users never see them), tests, and "leveraged
// buyout", the name of a deal type. Quotes from SEC filings are never in the
// source: they come from the database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { uiPieces } from "./uiText.js";
import { FILLER_WORDS, EM_DASH, styleProblem } from "./writing.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const LEGAL = [/^app\/terms\//, /^app\/privacy\//, /^app\/LegalPage\.js$/];

// AI instructions: system prompts and extraction prompts sent to the model.
const AI_INSTRUCTION = /^\s*(You (are|extract|read|write|sort|screen|check|classify|judge|match|propose|suggest)\b|SAFETY\b)|Reply with JSON|Return ONLY|return ONLY|Respond with JSON|JSON object|\bJSON only\b/;

const isProse = (t) => (t.match(/[A-Za-z]{2,}/g) || []).length >= 2;
// A lone dash standing in for a missing number is fine; a dash between words is not.
const proseDash = (t) => EM_DASH.test(t) && /[A-Za-z0-9.,)%$]\s*\u2014|\u2014\s*[A-Za-z0-9($]/.test(t);

function files() {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (["node_modules", ".next", ".git"].includes(n)) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(n) && !/\.test\.m?js$/.test(n)) out.push(p);
    }
  };
  walk(join(ROOT, "app"));
  walk(join(ROOT, "lib"));
  return out;
}

export function styleHits() {
  const hits = [];
  for (const f of files()) {
    const rel = relative(ROOT, f).split("\\").join("/");
    if (LEGAL.some((re) => re.test(rel))) continue;
    for (const { text, line } of uiPieces(readFileSync(f, "utf8"))) {
      if (!isProse(text) || AI_INSTRUCTION.test(text)) continue;
      const t = text.replace(/\bleveraged buyouts?\b/gi, "buyout");
      const filler = t.match(FILLER_WORDS);
      if (proseDash(t)) hits.push(`${rel}:${line} long dash: ${t.trim().slice(0, 90)}`);
      if (filler) hits.push(`${rel}:${line} "${filler[0]}": ${t.trim().slice(0, 90)}`);
    }
  }
  return hits;
}

test("user-facing text has no long dashes and no filler words", () => {
  assert.deepEqual(styleHits(), []);
});

test("the check catches what it should and skips what it should", () => {
  assert.equal(styleProblem("Debt is high \u2014 watch it."), "em dash");
  assert.equal(styleProblem("We lever" + "age our scale."), 'filler word "lever' + 'age"');
  assert.equal(styleProblem("It is not cheap but fair."), "not X but Y");
  assert.equal(styleProblem("Debt equals about 3 years of profit."), null);
  assert.ok(proseDash("Growth \u2014 fast"));
  assert.ok(!proseDash("\u2014"));
  assert.ok(AI_INSTRUCTION.test("You are a financial data extraction engine. Return ONLY JSON."));
  assert.ok(!AI_INSTRUCTION.test("You decide what to make of it."));
  assert.ok(!FILLER_WORDS.test("A leveraged buyout".replace(/\bleveraged buyouts?\b/gi, "buyout")));
});
