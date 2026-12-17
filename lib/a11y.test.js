import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
  .flatMap((d) => d.isDirectory() ? walk(`${dir}${d.name}/`) : d.name.endsWith(".js") ? [`${dir}${d.name}`] : []);
const APP = walk("../app/");

test("every modal dialog traps focus and closes with Escape", () => {
  for (const f of APP) {
    const src = read(f);
    if (!/role="dialog"/.test(src)) continue;
    assert.match(src, /useDialogFocus\(|e\.key === "Escape"/, `${f}: Escape closes the dialog`);
    assert.match(src, /useDialogFocus\(|e\.key === "Tab"/, `${f}: Tab stays inside`);
    assert.match(src, /aria-modal="true"/, f);
  }
  const hook = read("../app/components/useDialogFocus.js");
  assert.match(hook, /Escape/);
  assert.match(hook, /e\.key !== "Tab"/);
  assert.match(hook, /prev\?\.focus/, "focus returns where it was");
});

test("images have alt text, icon-only buttons have labels, decorative SVGs are hidden", () => {
  for (const f of APP) {
    const src = read(f);
    for (const m of src.matchAll(/<img\b[^>]*>/g)) assert.match(m[0], /\balt=/, `${f}: <img> needs alt`);
    for (const m of src.matchAll(/<button\b([^>]*)>\s*(×|<svg)/g)) assert.match(m[1], /aria-label=/, `${f}: icon-only button needs aria-label`);
  }
});

test("the chat composer and its controls have accessible names", () => {
  const w = read("../app/model/Workspace.js");
  assert.match(w, /aria-label="Message"/);
  assert.match(w, /aria-label="Send message"/);
  assert.match(w, /aria-label="Start from a template"/);
  assert.match(w, /<main className="workspace">/, "one main landmark");
  assert.match(w, /<main className="workspace">\s*\n\s*<h1 className="sr-only">Modeling<\/h1>/);
});

test("charts have a text alternative for screen readers", () => {
  const ff = read("../app/valuation/components/FootballField.js");
  assert.match(ff, /<table className="sr-only">/);
  assert.match(read("../app/valuation/components/Sparkline.js"), /role="img"[\s\S]*aria-label=/);
  assert.match(read("../app/valuation/components/RangeHero.js"), /role="img"\s*\n?\s*aria-label=/);
});

// WCAG AA contrast from the CSS variables, for both surfaces.
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
const ratio = (a, b) => { const [x, y] = [lum(hex(a)), lum(hex(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const vars = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));

test("text contrast meets WCAG AA on the light and charcoal pages; range graphics 3:1", () => {
  const css = read("../app/globals.css");
  const light = vars(css.slice(css.indexOf(":root {"), css.indexOf(".surface--product {")));
  const dark = { ...light, ...vars(css.slice(css.indexOf(".surface--product {"), css.indexOf("}", css.indexOf(".surface--product {")))) };
  for (const [name, v] of [["light", light], ["charcoal", dark]]) {
    for (const bg of ["bg", "panel", "panel-2"]) {
      // text-2 is used for muted text and the "Doesn't fit" label.
      for (const fg of ["text", "text-2", "accent"]) assert.ok(ratio(v[fg], v[bg]) >= 4.5, `${name}: ${fg} on ${bg} is ${ratio(v[fg], v[bg]).toFixed(2)}`);
      // Grade words (Strong / Average / Weak) are text: AA.
      for (const fg of ["good", "fair", "poor"]) assert.ok(ratio(v[fg], v[bg]) >= 4.5, `${name}: ${fg} on ${bg} is ${ratio(v[fg], v[bg]).toFixed(2)}`);
      for (const g of ["range", "border-2", "price"]) assert.ok(ratio(v[g], v[bg]) >= 3, `${name}: ${g} on ${bg} is ${ratio(v[g], v[bg]).toFixed(2)}`);
    }
  }
  // The faint bands keep their light fill but get an outline in the range colour.
  assert.match(css, /\.rbar-full \{[^}]*box-shadow: inset 0 0 0 1px var\(--range\)/);
  assert.match(css, /\.ff-full \{[^}]*stroke: var\(--range\)/);
  // The mark inside each grade icon stands out from its fill (3:1 graphics).
  for (const [name, v] of [["light", light], ["charcoal", dark]]) {
    for (const fg of ["good", "fair", "poor"]) assert.ok(ratio(v["grade-ink"], v[fg]) >= 3, `${name}: icon mark on ${fg} is ${ratio(v["grade-ink"], v[fg]).toFixed(2)}`);
  }
});
