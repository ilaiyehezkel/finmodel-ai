import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { displayName } from "./companyName.js";

test("company names as people write them", () => {
  const cases = {
    "COSTCO WHOLESALE CORP /NEW": "Costco Wholesale",
    "HECLA MINING CO/DE/": "Hecla Mining",
    "The Hartford Insurance Group, Inc.": "The Hartford Insurance Group",
    "AT&T INC.": "AT&T",
    "JPMORGAN CHASE & CO": "JPMorgan Chase",
    "BANK OF AMERICA CORP /DE/": "Bank of America",
    "WELLS FARGO & COMPANY/MN": "Wells Fargo",
    "PROCTER & GAMBLE Co": "Procter & Gamble",
    "Rivian Automotive, Inc. / DE": "Rivian Automotive",
    "3M CO": "3M",
    "CSX CORP": "CSX",
    "NEXTERA ENERGY INC": "NextEra Energy",
    "CoreWeave, Inc.": "CoreWeave",
    "JOHNSON & JOHNSON": "Johnson & Johnson",
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(displayName(raw), want, raw);
  assert.equal(displayName(null), null);
});

test("pages show the display name; AI prompts keep the legal name so cached answers still match", () => {
  const data = readFileSync(new URL("./data.js", import.meta.url), "utf8");
  assert.match(data, /name: displayName\(co\.name\), legalName: co\.name/);
  assert.match(data, /name: displayName\(r\.name\)/);
  const a = readFileSync(new URL("./assumptions.js", import.meta.url), "utf8");
  assert.equal((a.match(/Company: \$\{c\.legalName \?\? c\.name\}/g) || []).length, 4);
});

test("the Narwhal credit link has its own readable colour, not the browser's default blue", () => {
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.narwhal-credit \{ color: var\(--price\); text-decoration: underline;/);
});

test("state markers, apostrophes and initials", () => {
  const is = (raw, name) => assert.equal(displayName(raw), name);
  is("US BANCORP \\DE\\", "US Bancorp");
  is("AMETEK INC/", "Ametek");
  is("DICK'S SPORTING GOODS, INC.", "Dick's Sporting Goods");
  is("CRH PUBLIC LTD CO", "CRH");
  is("KLA CORP", "KLA");
  is("PUBLIC STORAGE", "Public Storage");
});
