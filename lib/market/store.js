// Supabase writes for the pipeline. Uses the secret key (service_role), which
// is the only role allowed to write these tables. Server-side only.

import { createClient } from "@supabase/supabase-js";
import { METRICS } from "./concepts.js";

const CHUNK = 500;

export function createStore({ url, secretKey }) {
  if (!url || !secretKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set.");
  const sb = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const tagIds = new Map();
  const filingIds = new Map();

  // Columns added by a migration that may not be applied yet. Until it is,
  // they're left out of every write (so the nightly run keeps working) and
  // filled in by the first run after it.
  const OPTIONAL = {
    financials: ["dividends_payable", "dividends_payable_src", "dividends_payable_tag"],
    company_metrics: ["dividends_payable"],
    companies: ["shares_10k", "shares_10k_as_of", "shares_10k_accn"],
  };
  const missingCols = new Map();
  async function withoutMissing(table, rows) {
    const cols = OPTIONAL[table];
    if (!cols || !rows.length) return rows;
    if (!missingCols.has(table)) {
      const res = await sb.from(table).select(cols[0]).limit(1);
      missingCols.set(table, res.error ? cols : []);
    }
    const drop = missingCols.get(table);
    if (!drop.length) return rows;
    return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.includes(k))));
  }

  const check = (res, what) => {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return res.data;
  };

  async function readAll(table, columns, filter) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from(table).select(columns).range(from, from + 999);
      if (filter) q = filter(q);
      const rows = check(await q, `read ${table}`);
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }

  async function ensureTags(names) {
    const missing = [...new Set(names)].filter((n) => n && !tagIds.has(n));
    if (!missing.length) return;
    if (!tagIds.size) {
      for (const r of await readAll("xbrl_tags", "id, name")) tagIds.set(r.name, r.id);
    }
    const toInsert = missing.filter((n) => !tagIds.has(n)).map((name) => ({ name }));
    for (let i = 0; i < toInsert.length; i += CHUNK) {
      const rows = check(
        await sb.from("xbrl_tags").upsert(toInsert.slice(i, i + CHUNK), { onConflict: "name" }).select("id, name"),
        "save tags"
      );
      rows.forEach((r) => tagIds.set(r.name, r.id));
    }
  }

  async function ensureFilings(filings) {
    const byAccn = new Map();
    for (const f of filings) if (f.accession && !filingIds.has(f.accession)) byAccn.set(f.accession, f);
    const list = [...byAccn.values()];
    for (let i = 0; i < list.length; i += CHUNK) {
      const rows = check(
        await sb.from("filings").upsert(list.slice(i, i + CHUNK), { onConflict: "accession" }).select("id, accession"),
        "save filings"
      );
      rows.forEach((r) => filingIds.set(r.accession, r.id));
    }
  }

  // Replaces each company's financial rows with freshly extracted ones.
  // items: [{ cik, extracted }]
  async function saveFinancials(items) {
    const filings = [];
    const tags = [];
    for (const { cik, extracted } of items) {
      for (const p of extracted.periods) {
        for (const v of Object.values(p.values)) {
          if (!v) continue;
          // A value from a predecessor company's filing keeps that company's CIK.
          filings.push({ accession: v.accn, cik: v.cik ?? cik, form: v.form, filed: v.filed });
          tags.push(v.tag);
        }
      }
    }
    await ensureTags(tags);
    await ensureFilings(filings);

    const rows = [];
    for (const { cik, extracted } of items) {
      for (const p of extracted.periods) {
        const row = {
          cik, period_type: p.type, period_end: p.end,
          fiscal_year: p.fiscalYear, fiscal_quarter: p.fiscalQuarter, derived: null,
        };
        const derived = {};
        for (const m of METRICS) {
          const v = p.values[m.key];
          row[m.key] = v ? v.value : null;
          row[`${m.key}_src`] = v ? filingIds.get(v.accn) ?? null : null;
          row[`${m.key}_tag`] = v ? tagIds.get(v.tag) ?? null : null;
          // How it was derived, and each input as [accession, value, start, end].
          if (v?.derived) {
            derived[m.key] = {
              how: v.derived,
              inputs: (v.inputs || []).map((i) => [i.accn, i.value, i.start, i.end]),
            };
          }
        }
        if (Object.keys(derived).length) row.derived = derived;
        rows.push(row);
      }
    }
    // New rows are written over the old ones first, and only then are the
    // periods no longer reported cleared, so a failure halfway loses nothing.
    // A company with no periods at all keeps what it had.
    const toSave = await withoutMissing("financials", rows);
    for (let i = 0; i < toSave.length; i += CHUNK) {
      check(await sb.from("financials").upsert(toSave.slice(i, i + CHUNK), { onConflict: "cik,period_type,period_end" }), "save financials");
    }
    for (const { cik, extracted } of items) {
      if (!extracted.periods.length) continue;
      const stale = ["FY", "Q", "TTM"].map((type) => {
        const ends = extracted.periods.filter((p) => p.type === type).map((p) => p.end);
        return ends.length ? `and(period_type.eq.${type},period_end.not.in.(${ends.join(",")}))` : `period_type.eq.${type}`;
      });
      check(await sb.from("financials").delete().eq("cik", cik).or(stale.join(",")), "clear old periods");
    }
    return rows.length;
  }

  async function upsert(table, rows, onConflict) {
    rows = await withoutMissing(table, rows);
    for (let i = 0; i < rows.length; i += CHUNK) {
      check(await sb.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict }), `save ${table}`);
    }
  }

  return {
    sb,
    readAll,
    ensureTags,
    ensureFilings,
    tagId: (name) => tagIds.get(name) ?? null,
    filingId: (accn) => filingIds.get(accn) ?? null,
    saveFinancials,
    upsertCompanies: (rows) => upsert("companies", rows, "cik"),
    upsertPrices: (rows) => upsert("prices", rows, "cik"),
    upsertMetrics: (rows) => upsert("company_metrics", rows, "cik"),
    async replaceSectorStats(rows) {
      check(await sb.from("sector_stats").delete().neq("metric", ""), "clear sector stats");
      await upsert("sector_stats", rows, "level,group_name,metric");
    },
    async startRun(kind, details = {}) {
      const data = check(await sb.from("pipeline_runs").insert({ kind, details }).select("id").single(), "start run");
      return data.id;
    },
    async finishRun(id, { status, companiesUpdated, errors, details }) {
      check(await sb.from("pipeline_runs").update({
        finished_at: new Date().toISOString(),
        status,
        companies_updated: companiesUpdated,
        error_count: errors.length,
        errors: errors.slice(0, 100),
        details,
      }).eq("id", id), "finish run");
    },
    // The latest daily index date a nightly run has fully processed.
    async lastIndexProcessedThrough() {
      const data = check(await sb.from("pipeline_runs").select("details").eq("kind", "nightly")
        .order("started_at", { ascending: false }).limit(20), "read runs");
      return data.map((r) => r.details?.processedThrough).find(Boolean) ?? null;
    },
    // Companies whose split check failed in the latest finished run.
    async lastSplitSkipped() {
      const data = check(await sb.from("pipeline_runs").select("details").in("kind", ["nightly", "weekly", "refresh"])
        .not("finished_at", "is", null).order("started_at", { ascending: false }).limit(20), "read runs");
      const out = new Set();
      // A refresh only covers its own companies, so it takes those off.
      const done = new Set();
      for (const { details: d } of data) {
        if (!Array.isArray(d?.splitSkipped)) continue;
        for (const t of d.splitSkipped) if (!done.has(t)) out.add(t);
        if (!d.tickers) break;
        for (const t of d.tickers) done.add(t);
      }
      return [...out];
    },
    async lastSuccessfulRun(kind) {
      const data = check(await sb.from("pipeline_runs").select("started_at").eq("kind", kind)
        .in("status", ["succeeded", "partial"]).order("started_at", { ascending: false }).limit(1), "read runs");
      return data[0]?.started_at ?? null;
    },
  };
}
