// The email updates list (public.email_signups). Admin only: it needs the
// service-role key, which only the server and the owner have. Exports go to
// a local folder that git ignores (exports/). No AI.
//
//   npm run signups:export                       → exports/email-signups-YYYY-MM-DD.csv
//   node --env-file=.env.local scripts/email-signups.mjs export [--out=exports/list.csv]
//   node --env-file=.env.local scripts/email-signups.mjs remove someone@example.com
//
// "remove" deletes one address (an unsubscribe or removal request).

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adminClient } from "../lib/valuation/promiseStore.js";
import { cleanEmail } from "../lib/signup.js";

const [cmd, arg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const db = adminClient();
if (!db) { console.error("Needs the service-role key (admin only)."); process.exit(1); }

const cell = (v) => {
  const s = v == null ? "" : String(v);
  // Quote when needed, and stop spreadsheet formulas (=, +, -, @) from running.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

if (cmd === "export") {
  const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6) || path.join("exports", `email-signups-${new Date().toISOString().slice(0, 10)}.csv`);
  if (!path.resolve(out).startsWith(path.resolve("exports") + path.sep)) { console.error("Write exports under exports/ (ignored by git)."); process.exit(1); }
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("email_signups").select("email, created_at, source").order("created_at").order("email").range(from, from + 999);
    if (error) { console.error(`email_signups: ${error.message}`); process.exit(1); }
    rows.push(...data);
    if (data.length < 1000) break;
  }
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, ["email,created_at,source", ...rows.map((r) => [r.email, r.created_at, r.source].map(cell).join(","))].join("\n") + "\n");
  console.log(`${rows.length} signups → ${out}`);
} else if (cmd === "remove") {
  const email = cleanEmail(arg);
  if (!email) { console.error("Give the email address to remove."); process.exit(1); }
  const { data, error } = await db.from("email_signups").delete().eq("email", email).select("email");
  if (error) { console.error(`email_signups: ${error.message}`); process.exit(1); }
  console.log(data.length ? `Removed ${email}.` : `${email} wasn't on the list.`);
} else {
  console.error("Usage: email-signups.mjs export [--out=exports/file.csv] | remove <email>");
  process.exit(1);
}
