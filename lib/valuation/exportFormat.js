// Writing dataset tables as CSV and Parquet. Column types are declared here
// so both files agree and an empty table still has its columns.

export const COLUMNS = {
  scores: {
    run_id: "INT64", cik: "INT32", ticker: "STRING", tracker_version: "INT32", computed_at: "STRING",
    latest_accession: "STRING", coverage_start: "STRING", coverage_end: "STRING", years: "INT32", filings_read: "INT32",
    score: "INT32", band: "STRING", resolved: "INT32", kept: "INT32", partly: "INT32", missed: "INT32", promises: "INT32", cost_usd: "DOUBLE",
  },
  asof_scores: {
    run_id: "INT64", cik: "INT32", ticker: "STRING", tracker_version: "INT32", computed_at: "STRING", coverage_start: "STRING",
    as_of: "STRING", score: "INT32", band: "STRING", resolved: "INT32", kept: "INT32", partly: "INT32", missed: "INT32", missed_overdue: "INT32", overdue_unconfirmed: "INT32",
    promises_known: "INT32", awaiting_result: "INT32",
  },
  promises: {
    run_id: "INT64", promise_id: "STRING", chain_id: "STRING", cik: "INT32", ticker: "STRING", tracker_version: "INT32", computed_at: "STRING",
    category: "STRING", metric: "STRING", metric_label: "STRING", item: "STRING", source_form: "STRING", source_label: "STRING",
    accession: "STRING", filing_url: "STRING", date_made: "STRING", quote: "STRING", target_text: "STRING", target_low: "DOUBLE",
    target_high: "DOUBLE", unit: "STRING", comparison: "STRING", adjusted: "BOOLEAN", deadline_kind: "STRING",
    deadline_period_end: "STRING", deadline_date: "STRING", times_said: "INT32", older_than_5y: "BOOLEAN", previous_ceo: "BOOLEAN",
  },
  results: {
    run_id: "INT64", promise_id: "STRING", cik: "INT32", ticker: "STRING", tracker_version: "INT32", computed_at: "STRING",
    status: "STRING", confidence: "STRING", confidence_basis: "STRING", actual_value: "DOUBLE", actual_text: "STRING",
    actual_source: "STRING", result_public_date: "STRING", result_date_estimated: "BOOLEAN", evidence_quote: "STRING",
    evidence_url: "STRING", evidence_filed: "STRING", evidence_count: "INT32", one_time_item: "BOOLEAN", note: "STRING",
  },
  guidance_chains: {
    run_id: "INT64", chain_id: "STRING", promise_id: "STRING", cik: "INT32", ticker: "STRING", tracker_version: "INT32",
    computed_at: "STRING", metric: "STRING", deadline_period_end: "STRING", step: "INT32", date_given: "STRING", accession: "STRING",
    filing_url: "STRING", change: "STRING", times_reaffirmed: "INT32", target_text: "STRING", target_low: "DOUBLE", target_high: "DOUBLE",
    unit: "STRING", adjusted: "BOOLEAN", quote: "STRING",
  },
};

const csvCell = (v) => {
  if (v == null) return "";
  const s = typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Spreadsheet formula injection: a text cell starting with = + - @ is
  // prefixed with an apostrophe. Numbers are written as numbers.
  const safe = typeof v === "string" && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(table, rows) {
  const cols = Object.keys(COLUMNS[table]);
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
}

const cast = (type, v) => {
  if (v == null || v === "") return null;
  if (type === "INT32" || type === "INT64") { const n = Number(v); return Number.isFinite(n) ? (type === "INT64" ? BigInt(Math.trunc(n)) : Math.trunc(n)) : null; }
  if (type === "DOUBLE") { const n = Number(v); return Number.isFinite(n) ? n : null; }
  if (type === "BOOLEAN") return !!v;
  return String(v);
};

// Column data for hyparquet-writer's parquetWriteFile / parquetWriteBuffer.
export function parquetColumns(table, rows) {
  return Object.entries(COLUMNS[table]).map(([name, type]) => ({ name, type, data: rows.map((r) => cast(type, r[name])) }));
}
