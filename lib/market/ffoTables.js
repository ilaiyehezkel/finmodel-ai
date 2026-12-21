// Funds from operations read from the text of a REIT's filings. Almost no
// REIT tags its FFO, but nearly all give a table that starts from net
// income and ends at "funds from operations". Nareit's definition is
// wanted: core, adjusted and normalized FFO add back more.
//
// Nothing is taken on trust. A column's period and units (dollars,
// thousands, millions) are proved by the filing's own tagged figures: the
// table's net income line has to equal a tagged net income for exactly one
// period at one scale. A column that can't be proved isn't used.
//
// Whose FFO it is matters too. Some REITs report it for common shares only,
// others for common shares and the partnership units that can be turned into
// them. The share count behind the figure is read with it (the table's
// weighted average count, or FFO ÷ FFO per share), so the payout check can
// put FFO and dividends on the same shares (lib/valuation/traits.js).

const ENT = { nbsp: " ", amp: "&", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', mdash: "-", ndash: "-", quot: '"', lt: "<", gt: ">" };
const code = (n) => (n === 160 ? " " : n === 8216 || n === 8217 ? "'" : n === 8211 || n === 8212 || n === 8722 ? "-" : n < 0x10ffff ? String.fromCodePoint(n) : " ");
const text = (s) => s.replace(/<[^>]+>/g, " ")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => code(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => code(Number(n)))
  .replace(/&(\w+);/g, (m, n) => ENT[n.toLowerCase()] ?? " ").replace(/[\u2013\u2014\u2212]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();

// A cell's number: "(1,234" is negative, a dash is zero, anything else null.
function number(t) {
  const c = t.replace(/[$\s]/g, "");
  if (/^-+$/.test(c)) return 0;
  const m = c.match(/^(\()?(-)?(\d[\d,]*(?:\.\d+)?|\.\d+)\)?$/);
  if (!m) return null;
  const v = parseFloat(m[3].replace(/,/g, ""));
  return m[1] || m[2] ? -v : v;
}

// Tables that mention funds from operations: [[{ label, cells: [{ pos, v }] }]].
export function ffoTables(html) {
  const out = [];
  for (const t of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    if (!/funds\s+from\s+operations|\bFFO\b/i.test(t[0].replace(/&#160;|&nbsp;/g, " ").replace(/<[^>]+>/g, " "))) continue;
    const rows = [];
    for (const r of t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
      let pos = 0, label = "";
      const cells = [];
      for (const c of r[0].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
        const span = Number(c[1].match(/colspan\s*=\s*["']?(\d+)/i)?.[1] || 1);
        const s = text(c[2]);
        // "(2)" straight after the label is a footnote mark, not a figure.
        const mark = label && !cells.length && /^(\(\s*\d{1,2}\s*\)\s*)+$/.test(s) && !/[,.]/.test(s);
        const v = s && !mark ? number(s) : null;
        if (s && v === null && !label && /[a-z]/i.test(s)) label = s;
        else if (v !== null && (label || cells.length || pos > 0)) cells.push({ pos: pos + span / 2, v });
        pos += span;
      }
      if (label || cells.length) rows.push({ label, cells });
    }
    out.push(rows);
  }
  return out;
}

const FFO = /funds\s+from\s+operations|\bFFO\b/i;
const NOT_FFO = /\bper\b|\bcore\b|adjusted|normali[sz]ed|\bA-?FFO\b|\bCFFO\b|\bNFFO\b|\bMFFO\b|payout|\bratio\b|multiple|%|excluding|\bbefore\b|(company|management)[- ]defined|modified|weighted|dividend|growth|reconcil|used (in|to)|cash flow|comparable|recurring|\boperating funds|adjustments?\b|allocated|FFO impact|unvested|equity in |share-based|income tax|\bincluding\b|restricted|projected|unconsolidated|joint venture|pro rata|guidance|impact|\bchange\b|difference|discontinued|real estate FFO|total FFO of|(attributable|allocable|applicable|available) to (the )?(non-?controlling|limited partner|redeemable|other)|noncontrolling interests?('s)? (share|in)|share of/i;
const COMMON = /common|shareholder|stockholder/i;
const UNITS = /unit|operating partnership|\bOP\b/i;
const NI_TAG = /^(NetIncomeLoss|ProfitLoss|NetLoss|IncomeLossFromContinuingOperations)(?!.*(PerShare|PerUnit|PerBasic|PerDiluted|Noncontrolling|NonControlling|Tax|Equity|Preferred))|^IncomeLossFromContinuingOperationsIncludingPortionAttributableToNoncontrollingInterest$|^NetIncomeLossIncludingPortion/;
const NI_ROW = /net\s*(\(?(income|loss|earnings)\)?)|(income|loss|earnings) (available|attributable|from continuing)/i;
const SCALES = [1000, 1e6, 1];

// A row's value in the FFO row's column `k` (of `n`): the same place in the
// order, and only when both rows have as many values. Positions in the HTML
// drift with "$" cells and missing percentages: matching by position paired
// Outfront's 2026 net income with its 2025 FFO.
function pick(row, { k, n }) {
  return row.cells.length === n ? row.cells[k].v : null;
}

// Net income facts the columns are proved with, and yearly share counts and
// preferred dividends: { ni: [{ start, end, val, tag }], shares, preferred }.
export function proofFacts(facts) {
  const ni = [], shares = [], preferred = [], unitCounts = [], opShare = [], nci = [], toUnits = [], toCommon = [];
  for (const f of facts) {
    if (!f.start) continue;
    if (/^(NoncontrollingInterestInNetIncomeLossOperatingPartnerships(Non)?[rR]edeemable|NetIncomeLossAttributableTo\w*OperatingPartnership)$/.test(f.tag)) opShare.push(f);
    if (f.tag === "NetIncomeLossAttributableToNoncontrollingInterest") nci.push(f);
    if (f.tag === "MinorityInterestDecreaseFromDistributionsToNoncontrollingInterestHolders" && f.val > 0) toUnits.push(f);
    if (/^PaymentsOfDividends(CommonStock)?$/.test(f.tag) && f.val > 0) toCommon.push(f);
    if (NI_TAG.test(f.tag)) ni.push(f);
    else if (/^WeightedAverageNumberOf(SharesOutstandingBasic|DilutedSharesOutstanding|ShareOutstandingBasicAndDiluted)$/.test(f.tag) && f.val > 0) shares.push(f);
    else if (/^(IncrementalCommonSharesAttributableToConversionOf\w*PartnershipUnits|WeightedAverageLimitedPartnershipUnitsOutstanding|WeightedAverageNumberOfUnitsOutstandingBasic)$/.test(f.tag) && f.val > 0) unitCounts.push(f);
    else if (/^(PreferredStockDividendsIncomeStatementImpact|DividendsPreferredStock|DividendsPreferredStockCash|PreferredStockDividendsAndOtherAdjustments)$/.test(f.tag) && f.val > 0) preferred.push(f);
  }
  // Net income to common shares and partnership units together (AH Realty).
  for (const o of opShare) for (const c of ni.filter((f) => f.tag === "NetIncomeLossAvailableToCommonStockholdersBasic" && f.start === o.start && f.end === o.end)) ni.push({ ...c, val: c.val + o.val, derived: true });
  return { ni, shares, preferred, unitCounts, opShare, nci, toUnits, toCommon };
}

// The period and scale that prove the column `col`: the first net income
// line above the FFO line that equals a tagged net income.
function prove(rows, upto, col, ni, all) {
  for (const row of rows.slice(0, upto)) {
    if (!NI_ROW.test(row.label) || FFO.test(row.label)) continue;
    const v = pick(row, col);
    if (v === null || Math.abs(v) < 1) continue;
    for (const s of SCALES) {
      // Dollars printed rounded to the thousand (Innsuites) are thousands.
      const step = s === 1 && Math.abs(v) >= 1e5 && v % 1000 === 0 ? 1000 : String(Math.abs(v)).includes(".") ? s / 10 : s;
      if (s === 1e6 && Math.abs(v) < 10 && step === s) continue;
      // Losses are sometimes printed without brackets under "net loss".
      // A fourth quarter worked out from two rounded figures can be one off.
      const hits = ni.filter((f) => Math.abs(Math.abs(f.val) - Math.abs(v * s)) <= step * (f.derived ? 1.51 : 0.51) && f.val !== 0);
      const periods = new Map(hits.map((f) => [`${f.start}|${f.end}`, f]));
      if (periods.size === 1) return { ...[...periods.values()][0], scale: s, row };
      // The same figure under two starts a day apart is one period.
      if (periods.size > 1 && new Set([...periods.values()].map((f) => f.end)).size === 1) return { ...hits.sort((a, b) => (a.start < b.start ? -1 : 1))[0], scale: s, row };
    }
  }
  // No net income line that's tagged (some start from the partnership's):
  // two or more other lines that equal tagged figures for the same period.
  const votes = new Map();
  for (const row of rows.slice(0, upto)) {
    const v = pick(row, col);
    // Three-digit figures match some period by chance (Crown Castle's
    // quarters in millions).
    if (v === null || Math.abs(v) < 1000) continue;
    for (const s of SCALES) for (const f of all.get(Math.abs(Math.round(v * s))) || []) {
      const k = `${f.start}|${f.end}|${s}`;
      const e = votes.get(k) || votes.set(k, { ...f, scale: s, row, tag: null, rows: new Set() }).get(k);
      e.rows.add(row);
    }
  }
  const [best, next] = [...votes.values()].sort((a, b) => b.rows.size - a.rows.size);
  if (best?.rows.size >= 2 && !(next?.rows.size === best.rows.size)) return best;
  return null;
}

// The share count behind the FFO in column `col`: the table's weighted average
// count (the last that agrees with FFO per share), else FFO ÷ FFO per
// share. Only counts from 0.95 to 3.2 times the common shares are believed.
function sharesBehind(rows, at, col, ffo, common, units, tagged) {
  if (!(common > 0)) return null;
  const sane = (n) => n >= 0.95 * common && n <= 3.2 * common;
  const per = [], counts = [];
  rows.forEach((r, i) => {
    const v = pick(r, col);
    if (!(v > 0)) { if (!(v < 0)) return; }
    // FFO's own per-share line only: net income per share sits in the same table.
    if (i > at && /per\b/i.test(r.label) && FFO.test(r.label) && Math.abs(v) < 100 && !/core|adjust|normali|AFFO|net (income|loss)|dividend/i.test(r.label)) per.push(Math.abs(ffo / v));
    if (((/weighted|outstanding|number of/i.test(r.label) && /share|unit/i.test(r.label)) || (i > at && /^(basic|diluted)$/i.test(r.label))) && v > 0) for (const s of [1000, 1e6, 1]) if (sane(v * s)) { counts.push(v * s); break; }
  });
  const implied = per.find(sane) ?? null;
  if (implied !== null) return counts.filter((n) => Math.abs(n / implied - 1) < 0.02).at(-1) ?? implied;
  if (counts.length) return counts.at(-1);
  // Neither is in the table: the partnership units' share of net income,
  // beside the common shares' own, gives units per common share.
  if (!units) return null;
  const above = rows.slice(0, at);
  const nci = above.find((r) => /(non-?controlling|minority|limited partner|\bunits?\b|unit ?holders)/i.test(r.label) && /operating partnership|\bunits?\b|unit ?holders|limited partner|\bOP\b|\bL\.?P\b/i.test(r.label) && !/preferred|depreciation|gain|share of|per /i.test(r.label) && !!pick(r, col));
  const own = above.find((r) => NI_ROW.test(r.label) && /common|attributable to|available to/i.test(r.label) && r !== nci && !/non-?controlling/i.test(r.label) && !!pick(r, col));
  if (nci && own) {
    const share = Math.abs(pick(nci, col) / pick(own, col));
    if (share > 0.0005 && share < 1.5) return common * (1 + share);
  }
  return tagged > common ? tagged : null;
}

// Shares and units per common share from the period's tagged net income:
// the partnership's part beside the common shares' part. When only one
// figure for all noncontrolling interests is tagged, it can include joint
// ventures, so it's used for a figure with units only up to 15%, and for a
// whole-company figure up to the usual limit.
function unitsPerShare(ni, op, nci, isCommon) {
  const get = (list, tag) => list.find((f) => f.tag === tag && !f.derived)?.val;
  const own = get(ni, "NetIncomeLossAvailableToCommonStockholdersBasic") ?? get(ni, "NetIncomeLoss");
  if (!own) return null;
  const share = op.reduce((s, f) => (Math.abs(f.val) > Math.abs(s) ? f.val : s), 0);
  const r = 1 + (share || (nci[0]?.val ?? NaN)) / own;
  return r >= 1 && r <= (share || !isCommon ? MAX_UNITS : 1.15) ? r : null;
}
// Strawberry Fields: 4.4 shares and units per common share.
export const MAX_UNITS = 5;

// The same from what each was paid: units get the common dividend, so
// distributions to other holders beside common dividends give the units per
// share. Joint-venture partners' distributions can be in it, so it's the
// last resort.
function distributionsRatio(others, common) {
  const r = others[0] && common[0] ? 1 + others[0].val / common[0].val : null;
  return r && r <= 3.2 ? r : null;
}

// Every period's FFO in one filing: [{ start, end, val, shares, units,
// label, scale, preferredTaken }]. `facts`: tagged figures [{ tag, start,
// end, val }] without dimensions.
export function ffoFromTables(html, facts) {
  const { ni, shares, preferred, unitCounts, opShare, nci, toUnits, toCommon } = proofFacts(facts);
  const all = new Map();
  for (const f of facts) if (f.start && f.val) { const k = Math.abs(Math.round(f.val)); (all.get(k) || all.set(k, []).get(k)).push(f); }
  const found = new Map();
  const same = (f, p) => f.end === p.end && Math.abs(Date.parse(f.start) - Date.parse(p.start)) <= 5 * 864e5;
  ffoTables(html).forEach((rows, ti) => {
    rows.forEach((row, at) => {
      if (!FFO.test(row.label) || NOT_FFO.test(row.label) || !row.cells.length) return;
      for (const [k, c] of row.cells.entries()) {
        const col = { k, n: row.cells.length };
        const p = prove(rows, at, col, ni, all);
        if (!p || c.v === 0) continue;
        const val = c.v * p.scale;
        // A per-share figure printed on the FFO line itself.
        if (Math.abs(c.v) < 20 && !Number.isInteger(c.v)) continue;
        const common = shares.filter((f) => same(f, p)).sort((a, b) => a.val - b.val)[0]?.val ?? null;
        const isCommon = COMMON.test(row.label), units = UNITS.test(row.label);
        const score = (/nareit/i.test(row.label) ? 2 : 0) + (isCommon ? 4 : 0) - (units ? 1 : 0) - (/dilut/i.test(row.label) && !/basic/i.test(row.label) ? 0.5 : 0);
        const key = `${p.start}|${p.end}`;
        const prev = found.get(key);
        if (prev && (prev.score > score || prev.score === score)) continue;
        // FFO before preferred dividends: they come off, unless the table
        // took them off above the line or started after them.
        const pref = preferred.filter((f) => same(f, p)).sort((a, b) => b.val - a.val)[0]?.val ?? 0;
        const already = isCommon || /AvailableToCommon/.test(p.tag || "") || (p.tag && /common/i.test(p.row.label)) || rows.slice(0, at).some((r) => /preferred/i.test(r.label) && pick(r, col));
        const less = pref > 0 && !already ? pref : 0;
        const counted = unitCounts.filter((f) => same(f, p)).sort((a, b) => b.val - a.val)[0]?.val ?? 0;
        const diluted = shares.filter((f) => same(f, p)).sort((a, b) => b.val - a.val)[0]?.val ?? 0;
        // The tagged unit count is all units, common shares' included, when
        // it's above the common count (Hudson Pacific), else the others'. A
        // diluted count well above the common one includes the units.
        const tagged = counted >= common ? counted : counted ? common + counted : diluted > 1.02 * common ? diluted : 0;
        const behind = sharesBehind(rows, at, col, val - less, common, units, tagged);
        // Shares and units per common share: the counts', else the split of net
        // income between them (tagged), for a figure that includes the units.
        // A plain "FFO" that starts from the common shares' net income and adds
        // the other holders' back (Douglas Emmett) is for everyone.
        const addsBack = !isCommon && rows.slice(0, at).some((r) => /net (income|loss|\(loss\)|\(income\)).*attributable to .*non-?controlling/i.test(r.label) && pick(r, col));
        const withUnits = units || addsBack || (!isCommon && p.tag === "ProfitLoss" && !rows.slice(0, at).some((r) => /non-?controlling|minority/i.test(r.label) && pick(r, col)));
        const ratio = behind ? behind / common : withUnits ? unitsPerShare(ni.filter((f) => same(f, p)), opShare.filter((f) => same(f, p)), nci.filter((f) => same(f, p)), isCommon || units)
          ?? (addsBack ? distributionsRatio(toUnits.filter((f) => same(f, p)), toCommon.filter((f) => same(f, p))) : null) : null;
        found.set(key, { start: p.start, end: p.end, val: val - less, preferredTaken: less, common, shares: behind ?? (ratio && common ? common * ratio : null), ratio, ratioFrom: behind ? "count" : ratio ? "split" : null, units, label: row.label, scale: p.scale, score, ti, at });
      }
    });
  });
  return [...found.values()].map(({ score, ti, at, ...x }) => x);
}
