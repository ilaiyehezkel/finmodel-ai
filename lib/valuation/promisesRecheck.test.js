import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROMISES_RECHECK, RECHECK_TEXT, recheckReply, shownResult, recheckTiles } from "./promisesRecheck.js";
import { writeCache, readCache, clearCache } from "../clientCache.js";

const result = { promises: [{ id: "p1", status: "kept" }] };
const tiles = [
  { id: "score", label: "Track record score", value: "82 / 100", grade: "good", word: "Strong record", detail: "How many promises they kept.", rule: "Strong record 75 and above." },
  { id: "debt", label: "Debt", value: "1.2" },
];
const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the notice is the agreed sentence", () => {
  assert.equal(RECHECK_TEXT, "We're rechecking these results.");
  assert.equal(typeof PROMISES_RECHECK, "boolean");
});

test("switch on: the API sends no result and refuses to start a run", () => {
  assert.deepEqual(recheckReply("GET", true), { status: 200, body: { result: null, stale: false } });
  assert.deepEqual(recheckReply("POST", true), { status: 503, body: { result: null, stale: false, error: RECHECK_TEXT } });
});

test("switch on: a saved result isn't shown and the score tile is blank", () => {
  assert.equal(shownResult({ result }, true), null);
  const [score, debt] = recheckTiles(tiles, true);
  assert.deepEqual(score, { id: "score", label: "Track record score", value: "—", grade: null, detail: RECHECK_TEXT });
  assert.equal(debt, tiles[1]);
});

test("switch off: everything is as before", () => {
  assert.equal(recheckReply("GET", false), null);
  assert.equal(recheckReply("POST", false), null);
  assert.equal(shownResult({ result }, false), result);
  assert.equal(shownResult(null, false), null);
  assert.equal(recheckTiles(tiles, false), tiles);
});

test("only the saved tracker results are cleared from the browser", () => {
  const m = new Map();
  const storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  writeCache(storage, "promises.MA", { result });
  writeCache(storage, "promises.COST", { result });
  writeCache(storage, "company.MA", { ticker: "MA" });
  clearCache(storage, "promises.");
  assert.equal(readCache(storage, "promises.MA"), null);
  assert.equal(readCache(storage, "promises.COST"), null);
  assert.deepEqual(readCache(storage, "company.MA"), { ticker: "MA" });
});

test("the API checks the switch before reading a result, using a message or running", () => {
  const route = source("../../app/api/valuation/promises/route.js");
  const [get, post] = route.split("export async function POST");
  const at = (text, s) => { const i = text.indexOf(s); assert.ok(i >= 0, s); return i; };
  const reading = get.slice(at(get, "export async function GET"));
  assert.ok(at(reading, 'recheckReply("GET")') < at(reading, "readCachedResult("));
  for (const s of ["readCachedResult(", "consumeDailyMessage(", "runTracker("]) assert.ok(at(post, 'recheckReply("POST")') < at(post, s), s);
});

// The demo has its own saved files and is corrected separately.
test("the demo and the parts it shares don't read the switch", () => {
  for (const path of ["../../app/demo/DemoManagement.js", "../../app/valuation/management/ManagementSections.js", "./managementTiles.js", "./demoSnapshot.js"]) {
    assert.doesNotMatch(source(path), /promisesRecheck/, path);
  }
});
