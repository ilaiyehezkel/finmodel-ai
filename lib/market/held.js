// Companies kept but hidden: they left the stock market or FinModel's list
// (delisted, acquired, now foreign, a fund). The weekly run never deletes
// them. Their rows stay, nothing shows them, compares with them, counts them
// or refreshes their figures and prices, and their address says so.
//
// Stored without a new column: one row per company in public.filings, with an
// accession of its own ("unlisted-<cik>", sorted after every real one, so it
// is found through that column's index). Form UNLISTED while the company is
// gone; the weekly run turns it to RELISTED when the company is back.

import { displayName } from "../valuation/companyName.js";

export const LEFT_FORM = "UNLISTED";
export const BACK_FORM = "RELISTED";
const PREFIX = "unlisted-";

// More companies than this leaving in one weekly run means something is
// wrong with what was read (a normal week has a few dozen at most): none is
// hidden and the run stops.
export const MAX_LEAVING = 100;

export const marker = (cik, form, filed) => ({ accession: `${PREFIX}${cik}`, cik, form, filed, report_date: null });

// The CIKs hidden now, read from the database. Throws when a read fails.
export async function readHeld(db) {
  const out = new Set();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("filings").select("cik, form").gte("accession", PREFIX).eq("form", LEFT_FORM)
      .order("accession").range(from, from + 999);
    if (error) throw error;
    for (const r of data || []) if (r.form === LEFT_FORM) out.add(r.cik);
    if ((data?.length ?? 0) < 1000) return out;
  }
}

// The app's copy: read at most once every few minutes per server, so a page
// load costs no query. A failed read hides nothing new: the last list is
// used, or none.
export const HELD_TTL_MS = 5 * 60 * 1000;
let cached = null;
let lastRead = null;

export function heldNow(db, { now = Date.now(), log = console.error } = {}) {
  if (cached && now - cached.at < HELD_TTL_MS) return cached.set;
  const set = readHeld(db).then(
    (s) => (lastRead = s),
    (err) => {
      log(`Hidden companies couldn't be read; using the last list: ${String(err?.message || err).slice(0, 200)}`);
      return lastRead ?? new Set();
    },
  );
  cached = { at: now, set };
  return set;
}

// For tests.
export function resetHeld() {
  cached = null;
  lastRead = null;
}

// Rows (each with a cik) without the hidden companies.
export async function withoutHeld(db, rows) {
  if (!rows?.length) return rows || [];
  const set = await heldNow(db);
  return set.size ? rows.filter((r) => !set.has(r.cik)) : rows;
}

const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

// What a route answers for a hidden company's address, with status 404.
// company: a companies row (name, last_period_end).
export const heldAnswer = (company) => ({
  error: `${displayName(company.name)} is no longer listed or covered.${company.last_period_end ? ` The last data FinModel has is for the period ending ${day(company.last_period_end)}.` : ""}`,
  code: "not_covered",
});

// Thrown by loadCompany, so no caller can mistake a hidden company for one
// that loaded; the routes send `answer`.
export class HeldCompany extends Error {
  constructor(company) {
    const answer = heldAnswer(company);
    super(answer.error);
    this.name = "HeldCompany";
    this.answer = answer;
  }
}

// For scripts: { company }, or { held: why } for a hidden one.
export async function loadUnlessHeld(load) {
  try {
    return { company: await load() };
  } catch (err) {
    if (err?.name !== "HeldCompany") throw err;
    return { held: err.message };
  }
}

export class TooManyLeaving extends Error {
  constructor(n) {
    super(`${n} companies would leave at once (more than ${MAX_LEAVING}): none was hidden. Check the SEC's list and the run's errors.`);
    this.name = "TooManyLeaving";
  }
}

// A company that left keeps its row, so its ticker must be freed when the
// SEC's list now gives it to another company (tickers are unique). The old
// row gets "TICKER~CIK", which no search or address can match.
export async function releaseTickers(sb, { existing, listed, held, onError }) {
  const onList = new Set(listed.map((c) => c.cik));
  if (existing.filter((c) => !onList.has(c.cik) && !held.has(c.cik)).length > MAX_LEAVING) return [];
  const owner = new Map(listed.map((c) => [c.ticker, c.cik]));
  const released = [];
  for (const c of existing) {
    if (onList.has(c.cik) || !owner.has(c.ticker)) continue;
    const { error } = await sb.from("companies").update({ ticker: `${c.ticker}~${c.cik}` }).eq("cik", c.cik);
    if (error) onError(error);
    else released.push(c.cik);
  }
  return released;
}

// Hides the companies that left and shows again those that are back.
// `changes` is universeChanges' answer. Returns the CIKs hidden now and who
// changed. Throws TooManyLeaving before writing anything.
export async function applyLeaving(sb, { changes, included, failed, held, today, onError }) {
  if (changes.removed.length > MAX_LEAVING) throw new TooManyLeaving(changes.removed.length);
  const broke = new Set(failed.map((c) => c.cik));
  const back = included.filter((c) => held.has(c.cik) && !broke.has(c.cik));
  const now = new Set(held);
  const write = async (list, form) => {
    let done = [];
    for (let i = 0; i < list.length; i += 200) {
      const part = list.slice(i, i + 200);
      const { error } = await sb.from("filings").upsert(part.map((c) => marker(c.cik, form, today)), { onConflict: "accession" });
      if (error) onError(error);
      else done = done.concat(part);
    }
    return done;
  };
  const left = await write(changes.removed, LEFT_FORM);
  const returned = await write(back, BACK_FORM);
  for (const c of left) now.add(c.cik);
  for (const c of returned) now.delete(c.cik);
  return { held: now, left, returned: returned.map((c) => ({ cik: c.cik, ticker: c.ticker })) };
}
