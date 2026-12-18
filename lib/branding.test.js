import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Users see FinModel doing the work (told when AI is involved: "Uses AI",
// "AI-suggested"), never the model's name. Only the legal pages name the AI
// provider. Comments and code identifiers (postToClaudeFull) are fine.
const ROOT = new URL("../", import.meta.url).pathname;
const LEGAL = ["app/privacy/", "app/terms/", "app/LegalPage.js", "lib/legal.js"];

const stripComments = (src) => src
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")   // JSX comments
  .replace(/\/\*[\s\S]*?\*\//g, "")             // block comments
  .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");     // line comments (not URLs)

function userFacingFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(m?js|jsx|json|md)$/.test(name) || /\.test\.m?js$/.test(name)) continue;
      const rel = p.slice(ROOT.length);
      if (LEGAL.some((l) => rel.startsWith(l))) continue;
      out.push(rel);
    }
  };
  for (const d of ["app", "lib"]) walk(join(ROOT, d));
  return out;
}

test('no "Claude" in user-facing text outside the legal pages', () => {
  const hits = [];
  for (const rel of userFacingFiles()) {
    const src = stripComments(readFileSync(join(ROOT, rel), "utf8"));
    src.split("\n").forEach((line, i) => {
      if (/(?<![A-Za-z0-9_])Claude(?![A-Za-z0-9_])/.test(line)) hits.push(`${rel}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("the AI assumption wording", () => {
  const use = readFileSync(join(ROOT, "app/valuation/use/[method]/UseClient.js"), "utf8");
  assert.match(use, /Suggest assumptions \(uses AI, 1 message\)/);
  assert.match(use, /Sources FinModel read/);
  assert.match(use, /Suggested by AI, from the company/);
  assert.match(readFileSync(join(ROOT, "app/privacy/page.js"), "utf8"), /Anthropic/, "the Privacy Policy still names Anthropic");
});

test("the check catches what it should", () => {
  assert.match(stripComments('const t = "Propose with Claude";'), /Claude/);
  assert.doesNotMatch(stripComments("// Claude extracts\nconst x = 1;"), /Claude/);
  assert.match(stripComments('const u = "https://x.com"; const t = "Claude";'), /Claude/);
});
