// The public demo, corrected by hand. The demo's numbers were published once
// (commit 549144f) and checked against the filings afterwards. This takes that
// published file and the inputs it was made from (app/demo/corrections/inputs),
// applies the hand-checked entries (app/demo/corrections/<ticker>.json, each
// with its source) and works out everything that depends on them again with
// the same functions the live pages use. Pure: no network, no database, so
// the same inputs always give the same file (scripts/correct-demo.mjs).

import { runDefault, cautionFlagged } from "./runChecks.js";
import { dcfPart, moatPart, managementPart, keyFigures } from "./demoSnapshot.js";
import { moatNumbers, withPeers, marginPeers } from "./moat.js";
import { businessTiles, moatReturns } from "./grades.js";
import { managementTiles } from "./managementTiles.js";
import { trackRecord, dataReason, guidanceGap, revisionKind } from "./promises.js";
import { buybackPriceLine, insiderSummary } from "./capital.js";
import { cashOwed } from "./basics.js";
import { computeGroupStats, peerProfile } from "../market/sectors.js";
import { roicFromMetrics } from "../market/investedCapital.js";
import { companyTraits } from "./traits.js";
import { methodFit } from "./fit.js";
import { adjustFit } from "./fitAdjust.js";
import { applyPeerFit } from "./peers.js";
import { discountRates } from "./discountRates.js";
import { displayName } from "./companyName.js";

const copy = (v) => JSON.parse(JSON.stringify(v));
const money = (v) => `$${(v / 1e9).toFixed(v >= 1e11 ? 1 : 2).replace(/\.?0+$/, "")} billion`;
const PEER_STATS = ["revenue_growth", "gross_margin", "operating_margin", "fcf_margin"];

// ── Figures ─────────────────────────────────────────────────────

function applyFigures(c, figures) {
  const byYear = (entry, set) => {
    for (const [year, v] of Object.entries(entry?.value || {})) {
      const row = c.fy.find((r) => String(r.fiscal_year) === year);
      if (row) set(row, v);
    }
  };
  byYear(figures.dividendsPayableByYear, (r, v) => { r.dividends_payable = v; });
  byYear(figures.investmentsByYear, (r, v) => { r.short_term_investments = v; });
  // Investments aren't day-to-day working capital either.
  for (const h of c.traits.workingCapital || []) {
    const row = c.fy.find((r) => r.period_end === h.end);
    const v = row && figures.investmentsByYear?.value?.[row.fiscal_year];
    if (v) h.nwc -= v;
  }
  byYear(figures.capexByYear, (r, v) => { r.capex = v; });
  byYear(figures.dividendsPerShareByYear, (r, v) => { r.dividends_per_share = v; });
  byYear(figures.financeLeasesByYear, (r, v) => { r.total_debt += v; });

  if (figures.dividendsPayable) {
    c.m.dividends_payable = figures.dividendsPayable.value;
    const roic = roicFromMetrics({
      operatingIncome: c.m.operating_income_ttm, netIncome: c.m.net_income_ttm, incomeTax: c.ttm.income_tax, totalDebt: c.m.total_debt,
      equity: c.m.total_equity, cashAndInvestments: c.m.cash_and_investments, revenue: c.m.revenue_ttm, dividendsPayable: c.m.dividends_payable,
    });
    if (roic !== null) c.m.roic = roic;
  }
  if (figures.dividendsPerShareByYear) {
    const t = companyTraits({ fy: c.fy, ttm: c.ttm, isFinancial: !!c.is_financial, industry: c.industry });
    c.traits.dividendGrowth5y = t.dividendGrowth5y;
    c.traits.dividendGrowth10y = t.dividendGrowth10y;
  }
  if (figures.ownedStock) c.traits.ownedStock = figures.ownedStock.value;
  if (figures.dividendPerShare) c.m.dividend_yield = figures.dividendPerShare.value / c.price;

  // The whole company's price uses the same cash as the DCF: a dividend
  // already owed isn't the company's money any more.
  const owed = cashOwed(c).total || 0;
  if (owed && c.m.enterprise_value > 0) {
    const scale = (c.m.enterprise_value + owed) / c.m.enterprise_value;
    c.m.enterprise_value += owed;
    if (c.m.ev_ebitda > 0) c.m.ev_ebitda *= scale;
    if (c.m.ev_sales > 0) c.m.ev_sales *= scale;
  }
}

// ── One comparison group ────────────────────────────────────────

// The company with "similar companies" meaning the group in `peers`.
function withGroup(c, peers, spec) {
  const out = copy(c);
  const rows = peers.rows.filter((r) => !spec.minRevenue || r.revenue_ttm > spec.minRevenue);
  const stats = computeGroupStats(rows.map((r) => ({ ...r, industry: null, sector: c.sector })))
    .filter((s) => PEER_STATS.includes(s.metric))
    .map((s) => ({ ...s, of: c.sector, group_name: spec.label }));
  out.stats = [...out.stats.filter((s) => !PEER_STATS.includes(s.metric)), ...stats];
  return out;
}

const median = (v) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
// The margin lists on the Moat page's Details, over every company of the
// group (marginPeers leaves out those with little revenue).
function allMargins(rows, metric) {
  const list = rows.filter((r) => Number.isFinite(r[metric])).map((r) => ({ ticker: r.ticker, name: r.name, value: r[metric] }))
    .sort((a, b) => a.ticker.localeCompare(b.ticker));
  return list.length ? { median: median(list.map((p) => p.value)), n: list.length, peers: list, allSizes: true } : null;
}

// ── DCF ─────────────────────────────────────────────────────────

function fill(note, values) {
  return note.replace(/\{(\w+)\}/g, (_, k) => {
    if (!(k in values)) throw new Error(`no value for {${k}}`);
    return values[k];
  });
}

// The DCF's middle value with growth heading toward the sector as published.
function wholeSector(c, published) {
  const sector = published.find((s) => s.metric === "revenue_growth" && s.level === "sector" && (s.of ?? s.group_name) === c.sector);
  const a = copy(c);
  a.stats = a.stats.map((s) => (s.metric === "revenue_growth" && (s.of ?? s.group_name) === c.sector ? sector : s));
  return { value: runDefault(a, "dcf").base, count: sector.n };
}

function buildDcf(c, fix, published) {
  // One-time tariff refunds come out of the profit the DCF starts from.
  const cDcf = copy(c);
  const refunds = fix.figures.tariffRefunds;
  if (refunds) {
    const total = refunds.value;
    cDcf.m.operating_income_ttm -= total;
    cDcf.m.operating_margin -= total / cDcf.m.revenue_ttm;
    // The discount rate weighs the company's debt against a value estimated
    // from EBITDA, so that figure leaves the refunds out too.
    cDcf.m.ebitda_ttm -= total;
    cDcf.discount = discountRates(cDcf);
  }
  const result = runDefault(cDcf, "dcf");
  const part = dcfPart(c, result);
  part.view.implied = dcfPart(cDcf, result).view.implied;

  const v = Object.fromEntries(Object.entries(fix.figures).map(([k, e]) => [k, typeof e.value === "number" ? money(e.value) : null]));
  if (refunds) {
    // At the discount rate that goes with the profit left out, this differs
    // by a few cents from the value shown before, so it is given as "about".
    v.baseWithRefunds = `$${Math.round(runDefault(c, "dcf").base)}`;
    for (const i of part.result.inputs) if (/EBITDA margin/.test(i.label)) i.note += ` Tariff refunds of $${Math.round(refunds.value / 1e6)} million are left out.`;
  }
  if (fix.figures.financeLeaseDebt) v.borrowings = money(c.m.total_debt - fix.figures.financeLeaseDebt.value);
  if (fix.peers.growthChoices) {
    const o = wholeSector(cDcf, published);
    v.wholeSector = `$${o.value.toFixed(2)}`;
    v.sectorCount = String(o.count);
    v.growthCount = String(fix.peers.names.length);
    v.growthNames = fix.peers.names.join(", ");
    // The range shown has to hold what that choice would give.
    if (o.value < part.result.low || o.value > part.result.high) throw new Error(`the range ${part.result.low}–${part.result.high} leaves out ${o.value}`);
    const growth = part.result.inputs.find((i) => /^Sales growth, years/.test(i.label));
    // The group's middle is named to two decimals wherever it is named.
    const middle = `to ${(fix.peers.middle * 100).toFixed(1)}%, the ${fix.peers.label} median`;
    if (!growth.note.includes(middle)) throw new Error(`the growth note doesn't name the middle: ${growth.note}`);
    growth.note = growth.note.replace(middle, `to ${(fix.peers.middle * 100).toFixed(2)}%, the ${fix.peers.label} median`);
    growth.note += ` The ${fix.peers.label}: ${v.growthNames}.`;
  }
  if (fix.notes.dcf.length) part.result.extra.pageNotes = fix.notes.dcf.map((n) => fill(n, v));

  for (const s of part.view.stats) {
    if (fix.figures.specialDividend && s.label === "Dividend yield") {
      const regular = c.m.dividend_yield * 100;
      const withSpecial = regular + (fix.figures.specialDividend.value / c.price) * 100;
      s.detail = `Each $100 of shares paid about $${regular.toFixed(2)} in regular dividends over the last year. With the one-time $${fix.figures.specialDividend.value} a share paid on December 4, 2026, it was about $${withSpecial.toFixed(2)}.`;
    }
    if (fix.figures.openAiGains && /Similar companies/.test(s.detail)) {
      s.detail = s.detail.replace("Similar companies:", "The 20 largest software and IT companies:");
      if (s.label === "P/E") {
        const without = (c.m.pe * c.m.net_income_ttm) / (c.m.net_income_ttm - fix.figures.openAiGains.value);
        s.detail += ` Without its gains on OpenAI, this would be about ${without.toFixed(1)}×.`;
      }
    }
  }
  return { part, figures: keyFigures(c, result) };
}

// ── Moat ────────────────────────────────────────────────────────

function fixEvidence(evidence, moat) {
  const e = copy(evidence);
  const dropped = new Set(moat.drop.map((d) => d.id));
  for (const a of moat.addItems) {
    const like = e.items.find((it) => it.id === a.like);
    const item = { ...like, id: a.id, type: a.type, side: a.side, point: a.point, quote: a.quote, url: a.url, specific: true };
    if (a.replaces) dropped.add(a.replaces);
    e.items.splice(e.items.indexOf(like) + 1, 0, item);
  }
  const renamed = Object.fromEntries(moat.addItems.filter((a) => a.replaces).map((a) => [a.replaces, a.id]));
  e.items = e.items.filter((it) => !dropped.has(it.id));
  for (const [id, set] of Object.entries(moat.setItems)) {
    const it = e.items.find((x) => x.id === id);
    if (!it) throw new Error(`no quote ${id}`);
    const { finding, ...fields } = set;
    Object.assign(it, fields);
  }

  const s = e.summary;
  const quotes = (list) => list.map((q) => renamed[q] || q);
  const bad = (x) => x.quotes.some((q) => moat.dropSentencesQuoting.includes(q));
  const rewrite = (x) => {
    const r = x.quotes.map((q) => moat.rewrite[q]).find(Boolean);
    return { ...x, ...(r ? { text: r.text, quotes: r.quotes } : {}) };
  };
  s.advantages = s.advantages.map((a) => ({ ...a, sentences: a.sentences.filter((x) => !bad(x)).map(rewrite) }));
  for (const add of moat.addSentences) {
    let a = s.advantages.find((x) => x.type === add.type);
    if (!a) s.advantages.push((a = { type: add.type, named: true, weight: 0.3, sentences: [] }));
    a.sentences.unshift({ text: add.text, named: true, parts: [], reach: "all", share: 1, quotes: quotes(add.quotes), weight: 0.3 });
  }
  s.advantages = s.advantages.filter((a) => a.sentences.length);
  s.threats = s.threats.filter((x) => !bad(x)).map(rewrite);
  for (const add of moat.addThreats) {
    const line = { text: add.text, named: true, parts: [], reach: "most", share: 1, types: add.types, quotes: add.quotes, weight: 1 };
    s.threats[add.first ? "unshift" : "push"](line);
  }
  const known = new Set(e.items.map((it) => it.id));
  if (s.generic) s.generic = s.generic.filter((id) => known.has(id));
  if (e.segments === undefined) delete e.segments;
  return e;
}

function buildMoat(c, cTiles, inputs, fix) {
  const original = inputs.snapshot.moat;
  let numbers = moatNumbers({ fy: c.fy, extras: inputs.extras, rates: c.discount, isFinancial: !!c.is_financial, ticker: c.ticker, latestDebt: c.m.total_debt ?? null });
  const rows = inputs.peers.rows;
  const spec = fix.peers;
  const margins = (metric) => (spec.allSizes ? allMargins(rows, metric) : marginPeers(rows, c.ticker, metric));
  numbers = withPeers(numbers, { group: original.numbers.peers.group, gross: margins("gross_margin"), operating: margins("operating_margin") });

  const tiles = businessTiles(cTiles, moatReturns(numbers));
  const year = numbers.margins.years.at(-1)?.fiscalYear;
  for (const t of tiles) {
    if (t.id === "growth" && year) t.label = `${t.label}, fiscal ${year}`;
    // Low markups with very fast sales are how a warehouse club works, so
    // its gross margin beside a shop's says nothing good or bad.
    if (t.id === "gross" && c.ticker === "COST") {
      t.grade = null;
      delete t.word;
      t.detail = `${t.detail} Not graded: Costco keeps markups low on purpose and sells its goods very fast.`;
    }
  }
  // A grade taken away, with the reason in place of the comparison's rule.
  for (const [id, n] of Object.entries(fix.moat.notGraded || {})) {
    const t = tiles.find((x) => x.id === id);
    t.grade = null;
    delete t.word;
    t.detail = `${t.detail} ${n.reason}`;
    t.rule = n.rule;
  }
  const part = moatPart(c, numbers, fixEvidence(original.evidence, fix.moat));
  part.tiles = tiles;
  if (fix.notes.moat.length) part.pageNotes = fix.notes.moat;
  return part;
}

// ── Promises ────────────────────────────────────────────────────

const sameTarget = (a, b) => a.lo === b.lo && a.hi === b.hi && a.kind === b.kind;

// A forecast's steps, oldest first: a step repeating the figure before it is
// counted as repeated, and the others are named raised, lowered and so on.
function chainOf(steps) {
  const out = [];
  for (const step of steps) {
    const last = out.at(-1);
    const change = !last ? "original" : sameTarget(last.target, step.target) ? "reaffirmed" : revisionKind(last.target, step.target);
    if (change === "reaffirmed") { last.reaffirmed += 1; continue; }
    out.push({ ...step, reaffirmed: step.reaffirmed || 0, change });
  }
  return out;
}

function changePromise(p, set) {
  const { finding, chain, addSteps, target, addEvidence, note, ...fields } = set;
  const out = { ...p, ...fields };
  if (chain || addSteps) {
    const raw = [...(chain || p.chain), ...(addSteps || [])];
    const last = raw.at(-1);
    out.chain = chainOf(raw);
    out.target = copy(last.target);
    out.quote = last.quote;
    out.dateMade = last.date;
    out.filing = { url: last.url, form: last.label, filed: last.date, label: last.label, accession: last.accession };
    delete out.repeats;
  } else if (target && target !== "lastChain") out.target = target;
  if (addEvidence) out.evidence = [...(out.evidence || []), ...addEvidence];
  if (note === null) delete out.note;
  else if (note) out.note = note;
  if (out.target && Number.isFinite(out.actual?.value)) out.gap = guidanceGap(out.target, out.actual.value);
  return out;
}

export function fixPromises(tracker, fix) {
  const byId = new Map(tracker.promises.map((p) => [p.id, p]));
  for (const id of [...Object.keys(fix.drop), ...Object.keys(fix.set)]) if (!byId.has(id)) throw new Error(`no promise ${id}`);
  const kept = tracker.promises.filter((p) => !(p.id in fix.drop)).map((p) => (fix.set[p.id] ? changePromise(p, fix.set[p.id]) : p));
  const added = fix.add.map(({ finding, previousCeoFrom, gap, chain, ...p }) => ({
    ...p,
    ...(chain ? { chain: chainOf(chain) } : {}),
    ...(gap ? { gap: guidanceGap(p.target, p.actual.value) } : {}),
    ...(previousCeoFrom ? { previousCeo: byId.get(previousCeoFrom).previousCeo } : {}),
  }));
  const promises = [...kept, ...added].sort((a, b) => (a.dateMade < b.dateMade ? 1 : a.dateMade > b.dateMade ? -1 : 0));
  // How a step of a history is worded, keyed by what it is about and its filing.
  const unused = new Set(Object.keys(fix.stepWords || {}));
  for (const [i, p] of promises.entries()) {
    if (!p.chain || !fix.stepWords) continue;
    promises[i] = { ...p, chain: p.chain.map((s) => {
      const key = `${p.metric}|${s.accession}`;
      unused.delete(key);
      return { ...s, ...fix.stepWords[key] };
    }) };
  }
  if (unused.size) throw new Error(`no step ${[...unused].join(", ")}`);
  const record = trackRecord(promises);
  // The sentence counting changed forecasts is left off where the filings'
  // own words can't prove it.
  if (fix.dropRevisions) record.revisions = null;
  if (fix.revisionsText) record.revisions = { ...record.revisions, text: fix.revisionsText.text };
  return {
    ...tracker, promises, record,
    // Reports read by hand for the corrections, from before the run's first.
    ...(fix.alsoRead ? { filingsRead: tracker.filingsRead + fix.alsoRead.length, firstFiled: [tracker.firstFiled, ...fix.alsoRead.map((x) => x.filed)].sort()[0] } : {}),
    dataReason: dataReason(tracker.name, promises, { years: tracker.years }),
  };
}

// ── Cash and insiders ───────────────────────────────────────────

const NO_SAVED = / No FinModel estimate was saved during that year to compare with\.$/;

function buybackLine([stated, millions, usdMillions]) {
  if (stated) return buybackPriceLine({ avgPrice: stated }, null).replace(NO_SAVED, "");
  return `Bought back shares at an average of about $${Math.round(usdMillions / millions)} (${millions} million shares for ${money(usdMillions * 1e6)} in its buyback programs).`;
}

function fixCapital(capital, fix) {
  const out = copy(capital);
  for (const y of out.years) {
    const entry = fix.buybacks[y.end];
    if (entry) y.priceLine = buybackLine(entry.value);
  }
  if (fix.shareText) {
    if (!out.shares.text.includes(fix.shareText.from)) throw new Error("the share count sentence has changed");
    out.shares.text = out.shares.text.replace(fix.shareText.from, fix.shareText.to);
  }
  if (fix.insiderRows.length) {
    const rows = [...out.insiders.rows, ...fix.insiderRows.map(({ finding, ...r }) => r)];
    const filings = rows.map((r) => ({
      filed: r.filed, accession: r.accession, url: r.url,
      parsed: { insiders: [{ name: r.name, officer: true, title: r.role }], trades: [r] },
    }));
    const summary = insiderSummary(filings, { asOf: out.asOf });
    // Rows keep the role as first worded (it can already name "Director").
    summary.rows = summary.rows.map((r) => ({ ...r, role: rows.find((x) => x.accession === r.accession && x.name === r.name)?.role ?? r.role }));
    out.insiders = { ...out.insiders, ...summary };
  }
  return out;
}

// ── The corrected file ──────────────────────────────────────────

export function correctSnapshot(inputs, fix) {
  const original = inputs.snapshot;
  let c = copy(inputs.record);
  applyFigures(c, fix.figures);
  const published = c.stats;
  const groupRows = inputs.peers.rows.filter((r) => !fix.peers.minRevenue || r.revenue_ttm > fix.peers.minRevenue);
  // A group whose growth figures are still under review is given as its own
  // input (inputs/<T>-growth.json): the members, and the quarters and middle.
  const growth = inputs.growth;
  if (growth) {
    const names = inputs.peers.rows.filter((r) => growth.companies.includes(r.ticker)).map((r) => displayName(r.name)).sort((a, b) => a.localeCompare(b));
    if (names.length !== growth.companies.length) throw new Error("a company of the growth group has no row");
    fix = { ...fix, peers: { ...fix.peers, names, middle: growth.median } };
  }
  const cTiles = withGroup(c, inputs.peers, fix.peers);
  if (growth) {
    const { p25, median: middle, p75 } = growth;
    cTiles.stats = [...cTiles.stats.filter((s) => s.metric !== "revenue_growth" || (s.of ?? s.group_name) !== c.sector),
      { level: "sector", of: c.sector, group_name: fix.peers.label, metric: "revenue_growth", p25, median: middle, p75, n: growth.companies.length }];
  }
  // Mastercard's growth heads toward the same group too. For Costco and
  // Microsoft the DCF's growth group stays as published.
  if (c.ticker === "MA") {
    c = cTiles;
    const profile = peerProfile(groupRows.map((r) => ({ fund: r })));
    for (const g of Object.values(c.peerGroups || {})) if (g.profile) g.profile = profile;
  }
  // Which methods fit, worked out again with today's rules and these figures.
  c.traitFit = applyPeerFit(methodFit(c.traits), c.peerGroups || {});
  c.fit = adjustFit(c, c.traitFit);
  c.fit = cautionFlagged(c);
  cTiles.fit = c.fit;
  const dcf = buildDcf(c, fix, published);
  const tracker = fixPromises(original.management.tracker, fix.promises);
  const capital = fixCapital(original.management.capital, fix.capital);
  const management = managementPart(cTiles, tracker, null);
  management.capital = capital;
  // No promise score on the public demo while promise scoring is rechecked.
  management.tiles = management.tiles.filter((t) => t.id !== "score");
  return {
    ...original,
    dates: { ...original.dates, correctedDate: fix.correctedOn },
    figures: dcf.figures,
    dcf: dcf.part,
    moat: buildMoat(c, cTiles, inputs, fix),
    management,
  };
}
