// Wrong dates kept out of the stored data.
//
// ownPeriodFacts: a filing also tags figures dated after the period it
// reports on: repayment tables (PennyMac Trust's 10-Q of 2026 tags debt at
// 2030-09-30), commitments, events after the balance sheet date. None of
// them is a balance sheet, a period or a figure, so they are left out of the
// company facts before anything is read from them:
//   • no statement fact dated after the day its filing was filed;
//   • no statement fact dated after the filing's own period. That period is
//     the latest date, up to the filing date, at which the filing states
//     total assets or ends a quarter or longer.
// Two kinds are dated by other rules:
//   • recast figures (lib/market/recasts.js) are left as they are: Honeywell's
//     quarter to 2026-06-30 was worked out for an 8-K filed a day earlier;
//   • cover page facts (dei) are all kept. Some carry a mistyped date after
//     the filing; those are dated at the filing date.
//
// guardedOut: what the rules above changed in the figures read from the
// facts, so each run can say what was left out (pipeline/run.mjs).
//
// futureDates: what is about to be stored for a company, checked once more.
// A company with a date after today keeps its old row (pipeline/run.mjs).
// Dates that are rightly ahead (the next filing's due date, a split's
// effective date, a promise's deadline) aren't looked at.

const DAY_MS = 86400000;
const QUARTER_DAYS = 80;
const ASSETS = new Set(["Assets", "LiabilitiesAndStockholdersEquity", "EquityAndLiabilities"]);

function eachFact(cf, fn) {
  for (const [ns, tags] of Object.entries(cf?.facts ?? {})) {
    for (const [tag, node] of Object.entries(tags)) {
      for (const list of Object.values(node?.units ?? {})) {
        if (Array.isArray(list)) for (const f of list) fn(f, ns, tag);
      }
    }
  }
}

// Returns `cf` itself when nothing in it is affected.
export function ownPeriodFacts(cf) {
  if (!cf?.facts) return cf;
  const period = new Map(); // accession → last day of the period it reports
  eachFact(cf, (f, ns, tag) => {
    if (ns === "dei" || f.recast || !f.end || !f.filed || f.end > f.filed) return;
    const states = f.start ? (Date.parse(f.end) - Date.parse(f.start)) / DAY_MS >= QUARTER_DAYS : ASSETS.has(tag);
    if (states && !(period.get(f.accn) >= f.end)) period.set(f.accn, f.end);
  });
  let changed = false;
  // The fact as read: itself, dated at the filing date, or null (left out).
  const read = (f, ns) => {
    if (!f.end || f.recast) return f;
    const ahead = f.filed && f.end > f.filed;
    if (ns === "dei") return ahead ? { ...f, end: f.filed } : f;
    return ahead || (period.has(f.accn) && f.end > period.get(f.accn)) ? null : f;
  };
  const facts = {};
  for (const [ns, tags] of Object.entries(cf.facts)) {
    facts[ns] = {};
    for (const [tag, node] of Object.entries(tags)) {
      const units = {};
      for (const [unit, list] of Object.entries(node?.units ?? {})) {
        if (!Array.isArray(list)) { units[unit] = list; continue; }
        units[unit] = [];
        for (const f of list) {
          const r = read(f, ns);
          if (r !== f) changed = true;
          if (r) units[unit].push(r);
        }
      }
      facts[ns][tag] = node?.units ? { ...node, units } : node;
    }
  }
  return changed ? { ...cf, facts } : cf;
}

// The stored figures read from a company's facts, one entry each:
// "table|row|column" → number or date.
function figures({ extracted = {}, publicFloat = null, moat = null }) {
  const out = new Map();
  const put = (table, row, column, v) => {
    if (typeof v === "number" || typeof v === "string") out.set(`${table}|${row}|${column}`, v);
  };
  for (const p of extracted.periods ?? []) {
    for (const [k, v] of Object.entries(p.values)) put("financials", `${p.type} ${p.end}`, k, v?.value);
  }
  const bs = extracted.balanceSheet;
  if (bs) {
    put("balance sheet", "", "date", bs.date);
    for (const [k, v] of Object.entries(bs)) if (k !== "date") put("balance sheet", "", k, v?.value);
  }
  for (const [name, s] of [["share count", extracted.sharesOutstanding], ["10-K share count", extracted.sharesOutstanding10k], ["public float", publicFloat]]) {
    put(name, "", "value", s?.value);
    put(name, "", "date", s?.asOf);
  }
  for (const [k, rows] of Object.entries(extracted.dividendHistory ?? {})) {
    for (const r of rows) put("dividend history", `${k} ${r.end}`, "value", r.value);
  }
  for (const name of ["workingCapital", "profitInputs"]) {
    for (const r of extracted[name] ?? []) {
      for (const [k, v] of Object.entries(r)) if (k !== "end") put(name, `${r.ttm ? "TTM " : ""}${r.end}`, k, v);
    }
  }
  const walk = (node, path) => {
    for (const [k, v] of Object.entries(node ?? {})) {
      if (v && typeof v === "object") walk(v, [...path, k]);
      else put("moat", k, path.join("."), v);
    }
  };
  walk(moat, []);
  return out;
}

const same = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) : a === b);

// before, after: { extracted, publicFloat, moat }, read without and with the
// rules above. Returns every figure that is no longer there or reads
// differently, and `lost`: the newest quarter, year, share count or public
// float that was there before and isn't now.
export function guardedOut(before, after) {
  const a = figures(before), b = figures(after);
  const changes = [];
  for (const [key, old] of a) {
    const now = b.get(key) ?? null;
    if (now !== null && same(old, now)) continue;
    const [table, row, column] = key.split("|");
    changes.push({ table, row, column, old, now });
  }
  const lost = [];
  for (const type of ["Q", "FY"]) {
    const newest = (x) => (x.extracted?.periods ?? []).filter((p) => p.type === type).map((p) => p.end).sort().at(-1) ?? null;
    const old = newest(before);
    if (old && !(after.extracted?.periods ?? []).some((p) => p.type === type && p.end === old)) lost.push(`newest ${type === "Q" ? "quarter" : "year"} ${old}`);
  }
  for (const [name, get] of [["share count", (x) => x.extracted?.sharesOutstanding], ["10-K share count", (x) => x.extracted?.sharesOutstanding10k], ["public float", (x) => x.publicFloat]]) {
    const old = get(before), now = get(after);
    if (old?.value != null && (now?.value == null || (now.value !== old.value && now.asOf < old.asOf))) lost.push(`${name} ${old.value} of ${old.asOf}`);
  }
  return { changes, lost };
}

// The lines a run logs for one company.
export function guardLines(ticker, { changes, lost }) {
  const text = (c) => `${c.table}${c.row ? ` ${c.row}` : ""} ${c.column} ${c.old} (now ${c.now ?? "none"})`;
  return [
    ...lost.map((what) => `! date guard ${ticker}: ${what} is no longer read`),
    ...(changes.length ? [`date guard ${ticker}: left out or changed: ${changes.map(text).join("; ")}`] : []),
  ];
}

// company: as processCompany (pipeline/run.mjs) returns it. today: ISO date.
export function futureDates(company, today) {
  const { cls = {}, extracted = {}, fund = {}, publicFloat, filings = [] } = company;
  const dates = [
    ["last period end", cls.lastPeriodEnd],
    ["latest 10-K filing date", cls.last10kFiled],
    ["latest 10-Q filing date", cls.last10qFiled],
    ["balance sheet date", fund.balance_sheet_date],
    ["period end", fund.period_end],
    ["fiscal year end", fund.fy_end],
    ["balance sheet date (traits)", fund.traits?.balanceSheet?.date],
    ["finance lease date", fund.traits?.financeLeases?.date],
    ["share count date", extracted.sharesOutstanding?.asOf],
    ["10-K share count date", extracted.sharesOutstanding10k?.asOf],
    ["public float date", publicFloat?.asOf],
    ...(extracted.periods ?? []).map((p) => [`${p.type} period end`, p.end]),
    ...filings.flatMap((f) => [["filing date", f.filed], [`${f.form} period`, f.reportDate ?? f.report_date]]),
  ];
  return [...new Set(dates.filter(([, d]) => typeof d === "string" && d.slice(0, 10) > today).map(([what, d]) => `${what} ${d}`))];
}
