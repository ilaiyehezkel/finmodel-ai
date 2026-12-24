// The valuation beta: who gets in, with the switch off and on, for S&P 500
// and other companies, and when the database can't answer. The route tests
// run the real route files against a fake database.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { valuationAccess, canUseValuation, betaOpen, companyAllowed } from "./valuationAccess.js";
import { SP500, SP500_AS_OF, isSp500 } from "./sp500.js";
import { betaView, BETA_NOTICE, LANDING_COPY, COMING_SOON_COPY } from "./valuationBeta.js";
import { cleanReport, REPORT_MAX_CHARS } from "./problemReports.js";
import { FORBIDDEN_WORDS } from "./valuation/wording.js";
import { readCache, writeCache, dropCache } from "./clientCache.js";
import { _resetRateLimits } from "./rateLimit.js";
import { fakeModules } from "./testRoutes.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SQL = read("../supabase/migrations/20261228000000_valuation_beta.sql");
const USER = { id: "u1" };

// A database as the signed-in user sees it. `migrated: false`: the beta
// functions don't exist yet.
const state = { user: USER, allowlisted: false, open: false, migrated: true, down: false, admin: false, adminDb: null };
const client = {
  auth: { getUser: async () => ({ data: { user: state.user } }) },
  rpc: async (fn) => {
    if (state.down) throw new Error("network");
    if (fn === "can_use_valuation") return { data: state.allowlisted, error: null };
    if (fn === "is_admin") return { data: state.admin, error: null };
    if (!state.migrated) return { data: null, error: { message: `function ${fn} does not exist` } };
    if (fn === "valuation_beta_open") return { data: state.open, error: null };
    if (fn === "valuation_beta_access") return { data: state.open && !!state.user, error: null };
    throw new Error(`unexpected rpc ${fn}`);
  },
  from: (t) => { throw new Error(`the user's client read ${t}`); },
};
const set = (s) => { Object.assign(state, { user: USER, allowlisted: false, open: false, migrated: true, down: false, admin: false, adminDb: null }, s); _resetRateLimits(); };

test("access: off, on, allowlist, signed out, missing functions, errors", async () => {
  const access = () => valuationAccess(client, state.user);
  set({}); assert.equal(await access(), "none", "off");
  set({ open: true }); assert.equal(await access(), "beta", "on");
  set({ allowlisted: true }); assert.equal(await access(), "full", "the owner, off");
  set({ allowlisted: true, open: true }); assert.equal(await access(), "full", "the owner, on");
  set({ open: true, user: null }); assert.equal(await access(), "none", "signed out");
  set({ open: true, migrated: false }); assert.equal(await access(), "none", "before the migration");
  assert.equal(await betaOpen(client), false);
  set({ allowlisted: true, migrated: false }); assert.equal(await access(), "full", "the owner, before the migration");
  set({ allowlisted: true, open: true, down: true }); assert.equal(await access(), "none", "database error");
  assert.equal(await canUseValuation(client, USER), false);
  // Only a real `true` counts.
  assert.equal(await valuationAccess({ rpc: async () => ({ data: "true", error: null }) }, USER), "none");
  assert.equal(await valuationAccess({ rpc: async () => ({ data: true, error: { message: "x" } }) }, USER), "none");
  // Asked every time: off takes effect on the very next question.
  set({ open: true }); assert.equal(await access(), "beta");
  state.open = false; assert.equal(await access(), "none");
});

test("companies: everyone on the allowlist, S&P 500 only in the beta, never by default", () => {
  assert.equal(companyAllowed("full", { ticker: "SHOP" }), true);
  assert.equal(companyAllowed("beta", { ticker: "AAPL" }), true);
  assert.equal(companyAllowed("beta", { ticker: "brk.b", cik: 1067983 }), true);
  assert.equal(companyAllowed("beta", { ticker: "SHOP" }), false);
  assert.equal(companyAllowed("beta", { ticker: "AAPL", cik: 999 }), false, "a reused ticker");
  for (const none of [undefined, null, {}, { ticker: "" }, { ticker: null }]) assert.equal(companyAllowed("beta", none), false);
  for (const a of ["none", undefined, "admin"]) assert.equal(companyAllowed(a, { ticker: "AAPL" }), false);
});

test("the S&P 500 list: 500 companies, 503 tickers, no repeats", () => {
  assert.match(SP500_AS_OF, /^2026-12-\d\d$/);
  assert.equal(SP500.length, 500);
  const tickers = SP500.flatMap((c) => c.tickers);
  assert.equal(tickers.length, 503);
  assert.equal(new Set(tickers).size, 503);
  assert.equal(new Set(SP500.map((c) => c.cik)).size, 500);
  assert.deepEqual(SP500.filter((c) => c.tickers.length > 1).map((c) => c.tickers.join("/")).sort(), ["FOXA/FOX", "GOOGL/GOOG", "NWSA/NWS"]);
  for (const c of SP500) { assert.ok(Number.isInteger(c.cik) && c.cik > 0); for (const t of c.tickers) assert.match(t, /^[A-Z]+(-[A-Z])?$/); }
  // In effect December 21, 2026.
  for (const t of ["LNG", "ROIV", "BRK-B", "BF-B"]) assert.ok(isSp500({ ticker: t }), t);
  for (const t of ["ARE", "MOS", "SHOP"]) assert.ok(!isSp500({ ticker: t }), t);
  // Sysco's listing moved to a new company in December 2026: both count.
  assert.ok(isSp500({ ticker: "SYY", cik: 2134688 }) && isSp500({ ticker: "SYY", cik: 96021 }));
  // Nothing is stripped to make a match.
  for (const t of ["AA PL", "AAPL%", "AAPL,SHOP"]) assert.ok(!isSp500({ ticker: t }), t);
});

// ── The real routes ───────────────────────────────────────────────────
globalThis.__beta = { client, adminClient: () => state.adminDb };
const reached = [];
globalThis.__beta.reached = reached;
const mark = (name, value = "null") => `export const ${name} = async (...a) => { globalThis.__beta.reached.push("${name}"); return ${value}; };`;
fakeModules({
  "lib/supabase/server": "export const getSupabaseServerClient = () => globalThis.__beta.client;",
  "lib/valuation/data": `export const cleanQuery = (q) => String(q || "").trim();\n${mark("loadCompany")}\nexport const searchCompanies = async (db, q, n) => [{ ticker: "SHOP", name: "Shopify", sector: "Tech" }, { ticker: "AAPL", name: "Apple", sector: "Tech" }].slice(0, n);`,
  "lib/valuation/marketReader": `export const marketReader = () => ({ from: (t) => { globalThis.__beta.reached.push(t); const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: null }) }; return q; } });`,
  "lib/legalServer": "export const agreementRequired = async () => null;",
  "lib/companyLimit": "export const companyLimited = async () => null;",
  "lib/valuation/promiseStore": "export const adminClient = () => globalThis.__beta.adminClient(); export const readCachedResult = null, latestTrackerAccession = null, runTracker = null;",
});
const ROUTES = {
  company: ["GET"], assumptions: ["POST"], moat: ["GET", "POST"], promises: ["GET", "POST"], capital: ["GET"],
};
const call = async (route, method, { ticker, body, q } = {}) => {
  const mod = await import(`../app/api/${route}/route.js`);
  const url = new URL(`http://x/api/${route}`);
  if (method === "GET") { if (ticker) url.searchParams.set("ticker", ticker); if (q) url.searchParams.set("q", q); }
  const res = await mod[method](new Request(url, method === "GET" ? {} : { method, body: JSON.stringify(body || { ticker }) }));
  return { status: res.status, body: await res.json() };
};

test("every company route: refused when off, S&P 500 only when on, everything for the allowlist", async () => {
  const all = readdirSync(new URL("../app/api/valuation/", import.meta.url)).sort();
  assert.deepEqual(all, [...Object.keys(ROUTES), "report", "search", "tape"].sort(), "a new route needs a row here");
  for (const [r, methods] of Object.entries(ROUTES)) for (const m of methods) {
    const at = `${m} ${r}`;
    const go = async (s, ticker) => { set(s); reached.length = 0; return { ...(await call(`valuation/${r}`, m, { ticker })), reached: [...reached] }; };
    const refused = (x, code, why) => { assert.equal(x.status, 403, `${at}: ${why}`); assert.equal(x.body.code, code, `${at}: ${why}`); assert.deepEqual(x.reached, [], `${at}: ${why}, nothing loaded`); };
    assert.equal((await go({ user: null, open: true }, "AAPL")).status, 401, `${at}: signed out`);
    refused(await go({}, "AAPL"), "valuation_unavailable", "off");
    refused(await go({ open: true, migrated: false }, "AAPL"), "valuation_unavailable", "before the migration");
    refused(await go({ open: true, down: true }, "AAPL"), "valuation_unavailable", "database error");
    refused(await go({ open: true }, "SHOP"), "beta_company", "outside the S&P 500");
    refused(await go({ open: true }, ""), "beta_company", "no company named");
    // Past the gates: the fake database has no companies, so 404.
    for (const [s, t] of [[{ open: true }, "AAPL"], [{ allowlisted: true }, "SHOP"], [{ allowlisted: true, migrated: false }, "SHOP"]]) {
      const x = await go(s, t);
      assert.equal(x.status, 404, `${at} ${t} ${JSON.stringify(s)}`);
      assert.equal(x.reached.length, 1, at);
    }
  }
  set({ open: true });
  assert.match((await call("valuation/company", "GET", { ticker: "SHOP" })).body.error, /^Coming soon to the beta/);
});

test("search and tape: refused when off; in the beta other companies are only a name marked soon", async () => {
  for (const r of ["search", "tape"]) {
    set({}); assert.equal((await call(`valuation/${r}`, "GET", { q: "a" })).status, 403, r);
    set({ user: null, open: true }); assert.equal((await call(`valuation/${r}`, "GET", { q: "a" })).status, 401, r);
  }
  set({ open: true });
  assert.deepEqual((await call("valuation/search", "GET", { q: "a" })).body.results, [{ ticker: "AAPL", name: "Apple", sector: "Tech" }, { ticker: "SHOP", name: "Shopify", soon: true }]);
  assert.ok((await call("valuation/tape", "GET")).body.tape.every((t) => isSp500(t) && t.price === null));
  set({ allowlisted: true });
  assert.equal((await call("valuation/search", "GET", { q: "a" })).body.results[0].sector, "Tech");
});

// A fake secret-key client for problem_reports and valuation_settings.
function fakeAdmin({ count = 0, missing = false } = {}) {
  const log = { inserted: [], updated: [] };
  const error = missing ? { message: "relation does not exist" } : null;
  log.from = (t) => {
    const q = {
      select: () => q, eq: () => q, gte: () => q,
      limit: async () => ({ count, error }),
      insert: async (row) => { if (!error) log.inserted.push([t, row]); return { error }; },
      update: (row) => { log.updated.push([t, row]); return q; },
      maybeSingle: async () => ({ data: error ? null : { beta_open: log.updated.at(-1)[1].beta_open, updated_at: "now" }, error }),
    };
    return q;
  };
  return log;
}
const REPORT = { page: "/valuation/use/dcf?ticker=AAPL", ticker: "brk.b", method: "dcf", message: " The debt looks wrong. " };

test("report a problem: stored with page, company, method and message; plain errors otherwise", async () => {
  const send = (body, s) => { set({ open: true, ...s }); return call("valuation/report", "POST", { body }); };
  let db = fakeAdmin();
  assert.equal((await send(REPORT, { adminDb: db })).status, 200);
  assert.deepEqual(db.inserted, [["problem_reports", { page: "/valuation/use/dcf", ticker: "BRK-B", method: "dcf", message: "The debt looks wrong.", user_id: "u1" }]]);
  assert.equal((await send(REPORT, { open: false, adminDb: db })).status, 403, "no access");
  assert.equal((await send(REPORT, { user: null, adminDb: db })).status, 401);
  assert.equal((await send({ ...REPORT, message: "x".repeat(20_000) }, { adminDb: db })).status, 413);
  for (const adminDb of [null, fakeAdmin({ missing: true })]) {
    const x = await send(REPORT, { adminDb });
    assert.equal(x.status, 503, "no table or no key");
    assert.equal(x.body.error, "Reports can't be saved right now. Please try again later.");
  }
  assert.equal((await send(REPORT, { adminDb: fakeAdmin({ count: 20 }) })).status, 429, "daily limit");
  // Five in ten minutes.
  db = fakeAdmin(); set({ open: true, adminDb: db });
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await call("valuation/report", "POST", { body: REPORT })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

test("report fields are checked", () => {
  assert.ok(cleanReport({ ...REPORT, message: "  " }).error);
  assert.ok(cleanReport({ ...REPORT, message: "x".repeat(REPORT_MAX_CHARS + 1) }).error);
  assert.ok(cleanReport({ ...REPORT, page: "https://evil.example" }).error);
  assert.ok(cleanReport({ ...REPORT, page: "/admin" }).error);
  assert.ok(cleanReport({ ...REPORT, ticker: "<b>" }).error);
  assert.ok(cleanReport(null).error);
  assert.deepEqual(cleanReport({ page: "/valuation/saved", message: "Hi", method: "constructor" }).row, { page: "/valuation/saved", ticker: null, method: null, message: "Hi" });
});

test("the switch: admins only, and it reports what the database holds", async () => {
  const flip = (body, s) => { set(s); return call("admin/valuation-beta", "POST", { body }); };
  const db = fakeAdmin();
  assert.equal((await flip({ open: true }, { user: null, adminDb: db })).status, 401);
  assert.equal((await flip({ open: true }, { allowlisted: true, adminDb: db })).status, 404, "not an admin");
  assert.equal((await flip({ open: "yes" }, { admin: true, adminDb: db })).status, 400);
  assert.equal(db.updated.length, 0);
  assert.equal((await flip({ open: false }, { admin: true, adminDb: db })).body.beta.open, false);
  assert.equal(db.updated.at(-1)[1].beta_open, false);
  assert.equal((await flip({ open: true }, { admin: true, adminDb: fakeAdmin({ missing: true }) })).status, 503, "no table");
});

test("the monthly AI cap: admins only, checked, asks before raising, and reports what the database holds", async () => {
  const setCap = (body, s) => { set(s); return call("admin/ai-cap", "POST", { body }); };
  const capDb = ({ cap = 50, missing = false, unreadable = false } = {}) => {
    const db = { cap, saved: [] };
    db.rpc = async () => (unreadable ? { data: null, error: { code: "57014" } } : missing ? { data: null, error: { code: "PGRST202" } } : { data: { spent_usd: 12, cap_usd: db.cap, updated_at: "then" }, error: null });
    db.from = (t) => {
      const q = {
        select: () => q, eq: () => q, gte: () => q, gt: () => q, order: () => q, limit: async () => ({ data: [], error: null }),
        upsert: (row) => { assert.equal(t, "ai_settings"); if (!missing) { db.cap = row.monthly_cap_usd; db.saved.push(row); } return q; },
        maybeSingle: async () => (missing ? { data: null, error: { code: "PGRST205" } } : { data: { monthly_cap_usd: db.cap, updated_at: "now" }, error: null }),
      };
      return q;
    };
    return db;
  };
  const db = capDb();
  assert.equal((await setCap({ capUsd: 10 }, { user: null, adminDb: db })).status, 401);
  assert.equal((await setCap({ capUsd: 10 }, { allowlisted: true, adminDb: db })).status, 404, "not an admin");
  for (const capUsd of [-1, 1000.01, 1e9, 10.005, "20", null, undefined, true, [20]]) assert.equal((await setCap({ capUsd, confirmed: true }, { admin: true, adminDb: db })).status, 400, String(capUsd));
  const raise = await setCap({ capUsd: 80 }, { admin: true, adminDb: db });
  assert.deepEqual([raise.status, raise.body.needsConfirm, raise.body.aiMonth.capUsd], [409, true, 50]);
  assert.equal(db.saved.length, 0, "nothing saved so far");
  assert.equal((await setCap({ capUsd: 80, confirmed: true }, { admin: true, adminDb: db })).body.aiMonth.capUsd, 80);
  for (const capUsd of [19.99, 0]) assert.deepEqual((await setCap({ capUsd }, { admin: true, adminDb: db })).body.aiMonth, { month: new Date().toISOString().slice(0, 7), usd: 12, capUsd, updatedAt: "now" }, "lowering needs no confirmation");
  for (const adminDb of [null, capDb({ missing: true }), capDb({ unreadable: true })]) assert.equal((await setCap({ capUsd: 10 }, { admin: true, adminDb })).status, 503);
});

test("migration: off by default, server-only tables, market policies untouched, reports go with the account", () => {
  assert.match(SQL, /beta_open\s+boolean not null default false/);
  assert.match(SQL, /insert into public\.valuation_settings \(id, beta_open\) values \(1, false\) on conflict \(id\) do nothing;/);
  const code = SQL.replace(/--.*$/gm, "");
  assert.doesNotMatch(code, /beta_open = true|\(1, true\)/, "nothing turns it on");
  assert.doesNotMatch(code, /create or replace function public\.can_use_valuation/, "its meaning is unchanged");
  assert.match(code, /array\['management_views', 'moat_views'\]/);
  assert.equal((code.match(/create policy/g) || []).length, 3);
  for (const p of code.match(/create policy [^']*'/g)) assert.match(p, /user_id = \(select auth\.uid\(\)\)/, "own rows only");
  for (const t of ["valuation_settings", "problem_reports"]) {
    assert.match(code, new RegExp(`alter table public\\.${t} enable row level security`));
    assert.match(code, new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
  }
  assert.match(code, /user_id\s+uuid not null references auth\.users \(id\) on delete cascade/);
  assert.match(code, /revoke all on function public\.valuation_beta_access\(\) from public, anon;/);
  assert.match(code, /u\.email_confirmed_at is not null/);
});

test("nothing caches the switch", () => {
  assert.match(read("./supabase/server.js"), /cache: "no-store"/);
  assert.match(read("../app/page.js"), /dynamic = "force-dynamic"/);
  assert.match(read("../app/valuation/layout.js"), /dynamic = "force-dynamic"/);
  // A refused request also removes the browser's saved copy.
  assert.match(read("../app/valuation/components/useCachedJson.js"), /err\.refused \? \{ data: null/);
  const m = new Map();
  const storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i], get length() { return m.size; } };
  writeCache(storage, "company.SHOP", { a: 1 });
  dropCache(storage, "company.SHOP");
  assert.equal(readCache(storage, "company.SHOP"), null);
});

test("the words follow the switch and the visitor", () => {
  assert.equal(betaView({ access: "none", open: false, signedIn: false }), "soon");
  assert.equal(betaView({ access: "none", open: true, signedIn: false }), "signin");
  assert.equal(betaView({ access: "none", open: true, signedIn: true }), "soon");
  assert.equal(betaView({ access: "beta", open: true, signedIn: true }), "open");
  assert.equal(betaView({ access: "full", open: false, signedIn: true }), "open");
  assert.equal(betaView(), "soon");
  assert.match(LANDING_COPY.soon.lead, /aren't open to everyone yet/);
  assert.match(LANDING_COPY.signin.lead, /in beta: sign in/);
  assert.match(LANDING_COPY.open.lead, /in beta/);
  for (const c of [...Object.values(LANDING_COPY).flatMap((x) => Object.values(x).flat()), ...Object.values(COMING_SOON_COPY).flatMap((x) => Object.values(x)), BETA_NOTICE]) assert.doesNotMatch(c, FORBIDDEN_WORDS);
});

test("the beta notice and Report a problem are on every valuation page", () => {
  assert.equal(BETA_NOTICE, "Beta: numbers can be wrong. Check the company's filing before relying on them. This is not investment advice.");
  assert.match(read("../app/valuation/components/ValuationShell.js"), /<BetaNotice \/>/);
  const src = read("../app/valuation/components/BetaNotice.js");
  assert.match(src, /\{BETA_NOTICE\}/);
  assert.match(src, /Report a problem<\/button>/);
  assert.match(src, /useDialogFocus\(box, onClose\)/);
});
