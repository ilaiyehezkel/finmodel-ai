import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { formatMessage, escapeHtml } from "./format.js";
import { sanitizeMessages, MAX_MESSAGE_CHARS, MAX_HISTORY_MESSAGES, MAX_HISTORY_CHARS } from "./chatLimits.js";
import { rateLimit, RATE_LIMITS, _resetRateLimits } from "./rateLimit.js";
import { resolveFields } from "./fields.js";
import { securityHeaders } from "./securityHeaders.js";
import { assertHost, SEC_HOSTS } from "./valuation/promiseStore.js";
import { setRunCap } from "./ai/runCap.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("chat text is escaped before it becomes HTML; markdown still works", () => {
  const html = formatMessage('**Hi** <img src=x onerror="alert(1)"> <script>steal()</script>');
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /<strong>Hi<\/strong>/);
  assert.match(formatMessage("| a | b |\n|---|---|\n| 1 | 2 |\n"), /<table>/);
  assert.equal(escapeHtml(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
});

test("chat requests are size-capped: long messages refused, history trimmed", () => {
  assert.equal(sanitizeMessages([{ role: "user", content: "x".repeat(MAX_MESSAGE_CHARS + 1) }]).status, 413);
  assert.equal(sanitizeMessages([{ role: "user", content: "hi" }]).messages.length, 1);
  assert.equal(sanitizeMessages([{ role: "system", content: "hi" }]).status, 400);
  assert.equal(sanitizeMessages("nope").status, 400);
  const long = Array.from({ length: 101 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "y".repeat(5000) }));
  const r = sanitizeMessages(long).messages;
  assert.ok(r.length <= MAX_HISTORY_MESSAGES);
  assert.ok(r.reduce((a, m) => a + m.content.length, 0) <= MAX_HISTORY_CHARS);
  assert.equal(r[0].role, "user");
  assert.equal(r.at(-1), r.at(-1), "newest kept");
  assert.deepEqual(r.at(-1), long.at(-1));
  // The route reads the body as text with a byte cap before parsing it.
  const route = read("../app/api/chat/route.js");
  assert.match(route, /content-length/);
  assert.match(route, /raw\.length > MAX_BODY_BYTES/);
});

test("rate limit is per user ID and per window", () => {
  _resetRateLimits();
  const { max, windowMs } = RATE_LIMITS.ai;
  for (let i = 0; i < max; i++) assert.equal(rateLimit("u1", "ai", 1000), 0);
  assert.ok(rateLimit("u1", "ai", 1000) > 0, "over the limit");
  assert.equal(rateLimit("u2", "ai", 1000), 0, "another user isn't affected");
  assert.equal(rateLimit("u1", "ai", 1000 + windowMs), 0, "a new window");
  _resetRateLimits();
  // Never keyed to an IP or forwarded header anywhere in the app.
  for (const f of ["../lib/rateLimit.js", "../lib/rateLimitResponse.js", "../lib/usage.js", "../lib/ai/index.js"]) assert.doesNotMatch(read(f), /x-forwarded-for|x-real-ip|request\.ip|req\.ip/i, f);
  // Every AI route goes through agreementRequired (rate "ai"); valuation routes through valuationBlocked (rate "api").
  assert.match(read("./legalServer.js"), /rateLimited\(user, "ai"\)/);
  assert.match(read("./valuationGate.js"), /rateLimited\(user, "api"\)/);
});

test("no API route trusts getSession or the browser for who the user is", () => {
  const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(`${dir}${d.name}/`) : d.name === "route.js" ? [`${dir}${d.name}`] : []);
  const routes = walk("../app/api/");
  assert.ok(routes.length >= 13);
  for (const r of routes) {
    const src = read(r);
    assert.match(src, /supabase\.auth\.getUser\(\)/, `${r} uses getUser`);
    assert.doesNotMatch(src, /getSession\(/, `${r} doesn't use getSession`);
    assert.doesNotMatch(src, /body\??\.(userId|user_id)|searchParams\.get\("user/, `${r} never takes the user from the request`);
  }
});

test("prototype keys from JSON are never copied", () => {
  const out = resolveFields(JSON.parse('{"__proto__": {"polluted": true}, "a": 1}'));
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
});

test("security headers: CSP, no framing, referrer policy", () => {
  const h = Object.fromEntries(securityHeaders({ supabaseUrl: "https://abc.supabase.co" }).map((x) => [x.key, x.value]));
  assert.match(h["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.match(h["Content-Security-Policy"], /object-src 'none'/);
  assert.match(h["Content-Security-Policy"], /connect-src 'self' https:\/\/abc\.supabase\.co wss:\/\/abc\.supabase\.co/);
  assert.doesNotMatch(h["Content-Security-Policy"], /unsafe-eval/, "production has no eval");
  assert.equal(h["X-Frame-Options"], "DENY");
  assert.equal(h["X-Content-Type-Options"], "nosniff");
  assert.equal(h["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(read("../next.config.js"), /securityHeaders\(/);
});

test("server fetches go only to the SEC", () => {
  assert.doesNotThrow(() => assertHost("https://www.sec.gov/Archives/x", SEC_HOSTS));
  assert.throws(() => assertHost("https://evil.example/x", SEC_HOSTS));
  assert.throws(() => assertHost("http://www.sec.gov/x", SEC_HOSTS));
  assert.throws(() => assertHost("https://169.254.169.254/latest", SEC_HOSTS));
});

test("scripts: a hard spend cap per run", () => {
  const env = {};
  assert.equal(setRunCap(0.2, [], env), 1, "at least $1");
  assert.equal(setRunCap(3, [], env), 6.5, "twice the estimate plus $0.50");
  assert.equal(setRunCap(3, ["--max-spend=2"], env), 2);
  assert.equal(env.AI_RUN_CAP_USD, "2");
  for (const s of ["../scripts/run-promise-tracker.mjs", "../scripts/run-moat.mjs"]) assert.match(read(s), /setRunCap\(/, s);
});

test("lesson errors: only our own messages reach the user, never an API error", () => {
  const src = read("../app/api/lesson/route.js");
  assert.match(src, /if \(err\?\.expose\)/);
  assert.doesNotMatch(src, /if \(err\?\.status\) return/);
});

test("Actions: never on pull requests, every job has a timeout", () => {
  const dir = new URL("../.github/workflows/", import.meta.url);
  for (const f of readdirSync(dir)) {
    const y = readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(y, /pull_request/, `${f} doesn't run on pull requests`);
    const jobs = (y.slice(y.search(/^jobs:/m)).match(/^  [a-z][\w-]*:\s*$/gm) || []).length;
    assert.ok((y.match(/timeout-minutes:/g) || []).length >= Math.max(1, jobs), `${f}: every job has a timeout`);
    assert.doesNotMatch(y, /echo[^\n]*\$\{\{\s*secrets\./, `${f} never echoes a secret`);
  }
});

test("no Math.random in app or library code", () => {
  const walk = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap((d) => d.isDirectory() ? (d.name === "node_modules" ? [] : walk(`${dir}${d.name}/`)) : /\.(m?js)$/.test(d.name) && !d.name.includes(".test.") ? [`${dir}${d.name}`] : []);
  for (const f of [...walk("../app/"), ...walk("./")]) assert.doesNotMatch(read(f), /Math\.random/, f);
});

test("admin pages are 404 for non-admins on the server, not just hidden", () => {
  for (const p of ["../app/admin/accuracy/page.js", "../app/admin/status/page.js"]) {
    const src = read(p);
    assert.match(src, /supabase\.auth\.getUser\(\)/, p);
    assert.match(src, /if \(!\(await isAdmin\(supabase, user\)\)\) notFound\(\);/, p);
  }
});

test("storage: user-files is private, size-capped, typed, and per-user", () => {
  const dir = new URL("../supabase/migrations/", import.meta.url);
  const all = readdirSync(dir).map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n");
  assert.match(all, /allowed_mime_types = array\[/);
  assert.doesNotMatch(all, /'application\/vnd\.ms-excel\.sheet\.macroEnabled/, "no macro-enabled workbooks");
  assert.match(all, /file_size_limit = 26214400/);
  for (const op of ["select", "insert", "update", "delete"]) assert.match(all, new RegExp(`user_files_${op}_own[\\s\\S]*?\\(storage\\.foldername\\(name\\)\\)\\[1\\] = \\(select auth\\.uid\\(\\)\\)::text`), op);
  // Every table created by a migration turns on row level security.
  const tables = [...all.matchAll(/create table (?:if not exists )?public\.(\w+)/g)].map((m) => m[1]);
  for (const t of tables) assert.ok(new RegExp(`alter table public\\.${t}\\s+enable row level security|'${t}'[^;]*?\\]\\s*loop[\\s\\S]*?enable row level security`).test(all) || new RegExp(`array\\[[^\\]]*'${t}'[^\\]]*\\][\\s\\S]{0,200}enable row level security`).test(all), `${t} has RLS`);
  // No views (a view would skip RLS unless security_invoker).
  assert.doesNotMatch(all, /create (or replace )?view/i);
  // Every SECURITY DEFINER function pins its search_path.
  for (const m of all.matchAll(/security definer\s*\n?\s*(set search_path = ''|[^\n]*)/gi)) assert.match(m[0], /set search_path = ''/);
});
