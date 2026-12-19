import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanEmail, cleanSource, isBot, HONEYPOT_FIELD, SIGNUP_OK } from "./signup.js";
import { rateLimit, RATE_LIMITS, _resetRateLimits } from "./rateLimit.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const MIGRATION = read("../supabase/migrations/20261223000000_email_signups.sql");
const ROUTE = read("../app/api/signup/route.js");

test("email check: trims, lower-cases, rejects bad addresses", () => {
  assert.equal(cleanEmail("  Someone@Example.COM "), "someone@example.com");
  assert.equal(cleanEmail("first.last+tag@mail.example.co.uk"), "first.last+tag@mail.example.co.uk");
  for (const bad of ["", "no-at-sign", "a@b", "a@@b.com", "a b@c.com", "@b.com", "a@.com", "a@b.", null, 5, {}, `${"x".repeat(250)}@b.com`]) {
    assert.equal(cleanEmail(bad), null, String(bad));
  }
});

test("source page: only a site path", () => {
  assert.equal(cleanSource("/"), "/");
  assert.equal(cleanSource("/about"), "/about");
  for (const bad of ["https://evil.example", "javascript:alert(1)", "/a b", "<script>", undefined, `/${"a".repeat(200)}`]) assert.equal(cleanSource(bad), "/");
});

test("honeypot: an empty hidden field passes, a filled one is a bot", () => {
  assert.equal(isBot({ email: "a@b.com" }), false);
  assert.equal(isBot({ email: "a@b.com", [HONEYPOT_FIELD]: "" }), false);
  assert.equal(isBot({ email: "a@b.com", [HONEYPOT_FIELD]: "http://spam.example" }), true);
});

test("migration: unique email, RLS on, no policies, no browser access", () => {
  assert.match(MIGRATION, /create table if not exists public\.email_signups/);
  assert.match(MIGRATION, /email\s+text primary key/);
  assert.match(MIGRATION, /created_at timestamptz not null default now\(\)/);
  assert.match(MIGRATION, /source\s+text not null/);
  assert.match(MIGRATION, /alter table public\.email_signups enable row level security/);
  assert.match(MIGRATION, /revoke all on public\.email_signups from public, anon, authenticated/);
  assert.doesNotMatch(MIGRATION, /create policy/i);
  assert.doesNotMatch(MIGRATION, /grant [^;]* to [^;]*(anon|authenticated)/);
});

test("signup route: server key, rate limit, honeypot, same answer for duplicates", () => {
  const limit = ROUTE.indexOf("rateLimit(");
  const parse = ROUTE.indexOf("request.json()");
  const write = ROUTE.indexOf(".upsert(");
  assert.ok(limit > 0 && parse > limit && write > parse, "rate limit before anything else");
  assert.ok(ROUTE.indexOf("isBot(body)") < write, "honeypot before the write");
  assert.match(ROUTE, /adminClient\(\)/);
  assert.match(ROUTE, /onConflict: "email", ignoreDuplicates: true/);
  assert.match(ROUTE, /return NextResponse\.json\(SIGNUP_OK\);\s*\n\}/, "new and existing addresses get the same answer");
  assert.doesNotMatch(SIGNUP_OK.message, /already/i);
  assert.doesNotMatch(ROUTE.replace(/^\s*\/\/.*$/gm, ""), /already/i);
  assert.doesNotMatch(ROUTE, /export async function GET/, "the list can't be read through the route");
  assert.doesNotMatch(read("../app/components/landing/EmailSignup.js"), /email_signups|SUPABASE_SECRET_KEY|getSupabaseBrowserClient/);
});

test("signup rate limit: a few per visitor, then wait", () => {
  _resetRateLimits();
  const { max, windowMs } = RATE_LIMITS.signup;
  for (let i = 0; i < max; i++) assert.equal(rateLimit("ip:1.2.3.4", "signup", 1000), 0);
  assert.ok(rateLimit("ip:1.2.3.4", "signup", 1000) > 0);
  assert.equal(rateLimit("ip:5.6.7.8", "signup", 1000), 0, "other visitors aren't affected");
  assert.equal(rateLimit("ip:1.2.3.4", "signup", 1000 + windowMs), 0, "allowed again after the window");
  _resetRateLimits();
});

test("admin status counts signups; the export script is admin only and writes under exports/", () => {
  assert.match(read("./admin/status.js"), /from\("email_signups"\)\.select\("email", \{ count: "exact", head: true \}\)/);
  const script = read("../scripts/email-signups.mjs");
  assert.match(script, /adminClient\(\)/);
  assert.match(script, /Needs the service-role key/);
  assert.match(script, /path\.resolve\("exports"\)/);
});

test("home page: Build a model is primary; Valuation reuses the allowlist check", () => {
  const page = read("../app/page.js");
  assert.match(page, /canUseValuation\(supabase, user\)/);
  assert.match(page, /<LandingClient valuationOpen=\{valuationOpen\} \/>/);
  const landing = read("../app/components/landing/LandingClient.js");
  assert.match(landing, /<button className="btn btn--primary" onClick=\{\(\) => setStage\("modeling"\)\}>Build a model<\/button>/);
  assert.match(landing, /<a className="btn" href="\/valuation">\{valuationOpen \? "Value a company" : "Valuation \(coming soon\)"\}<\/a>/);
  assert.match(landing, /href="\/model\?mode=build"/);
  assert.match(landing, /href="\/model\?mode=learn"/);
  assert.match(landing, /Describe a business and get the full model instantly\./);
  assert.match(landing, /<EmailSignup /);
  assert.match(read("../app/components/landing/EmailSignup.js"), /Only FinModel updates\. Unsubscribe anytime\./);
});

test("home page: Modeling first and a modeling headline for visitors not on the allowlist", () => {
  const landing = read("../app/components/landing/LandingClient.js");
  assert.match(landing, /\(valuationOpen \? \["valuation", "modeling"\] : \["modeling", "valuation"\]\)/);
  assert.match(landing, /valuationOpen \? \["What is a business", "worth, and why\?"\] : \["Build a financial model by describing a business\."\]/, "one line, wraps naturally");
  assert.match(landing, /"Describe a business in your own words and get a full financial model\. Every number shows where it came from\. Valuation tools are coming soon\."/);
  assert.match(landing, /<div className="choices choices--stack">/, "panels stacked full width");
  assert.match(read("../app/globals.css"), /\.choices--stack \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  // Build vs Learn lives inside the Modeling panel, not in a separate section.
  assert.doesNotMatch(landing, /Modeling: Build or Learn/);
  const panel = landing.slice(landing.indexOf("function ModelingPanel"), landing.indexOf("// Headline"));
  assert.match(panel, /<ModelingPreview /);
  assert.match(panel, /title="Build" line=\{BUILD_LINE\} cta="Start in Build" href="\/model\?mode=build"[^>]*Preview=\{BuildPreview\}/);
  assert.match(panel, /title="Learn" line=\{LEARN_LINE\} cta="Start in Learn" href="\/model\?mode=learn"[^>]*Preview=\{LearnPreview\}/);
  assert.match(panel, /<motion\.div\s/, "the panel isn't a link (links can't be nested)");
  assert.match(landing, /<ModelingPanel key=\{key\} n=\{i \+ 1\} total=\{2\} \/>/);
});

test("home page previews: the DCF table appears once, and every preview uses the same calculation", async () => {
  const src = read("../app/components/landing/previews.js");
  assert.equal((src.match(/<DcfTable /g) || []).length, 1, "one DCF table (Build)");
  assert.doesNotMatch(src, /CountFrom|AnimatedNumber/, "no count-up: numbers are never shown part way");
  assert.equal((src.match(/SHOWCASE\.dcf\.impliedSharePrice/g) || []).length, 1, "one implied value, shared");
  const showcase = JSON.parse(read("../app/components/landing/showcase.json"));
  const row = (label) => showcase.dcf.rows.find((r) => r[0] === label)[1][0];
  // Learn's steps read year 1 of the same rows the Build table shows.
  for (const label of ["Revenue", "EBITDA", "Taxes", "Capital spending", "Free cash flow", "Present value"]) {
    assert.match(src, new RegExp(`\\["${label}", \`\\$\\$\\{first\\("${label}"\\)`), label);
    assert.ok(Number.isFinite(row(label)), label);
  }
});

test("home previews: model types show at once; the valuation chart names its company", () => {
  const src = read("../app/components/landing/previews.js");
  const types = src.slice(src.indexOf("export function ModelingPreview"), src.indexOf("// Build: the whole model"));
  assert.doesNotMatch(types, /motion\.|initial=|delay/, "no reveal animation");
  assert.match(types, /className="pv-types-name"/);
  const field = src.slice(src.indexOf("export function ValuationPreview"), src.indexOf("// ── Modeling"));
  assert.ok(field.indexOf("<PreviewTape") < field.indexOf('className="pv-label"') && field.indexOf('className="pv-label"') < field.indexOf("<svg"), "label between the tape and the chart");
  assert.match(field, /\{co\.name\} \(\{co\.ticker\}\)/);
});
