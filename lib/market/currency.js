// Companies that file their 10-K and 10-Q in a currency other than US
// dollars (Enbridge, Canadian Pacific Kansas City, Imperial Oil and Canopy
// Growth file in Canadian dollars). The extraction (xbrl.js) reads USD facts
// only, so without this their figures stop at the last filing in dollars.
//
// Rules:
//   • Each periodic filing's reporting currency is the currency of most of
//     its monetary facts (unit "CAD", "EUR", ...; per-share units such as
//     "CAD/shares" count too). A filing in dollars is left alone.
//   • In a filing whose reporting currency isn't the dollar, every fact in
//     that currency is converted to dollars, and the filing's dollar facts
//     for the same tag are dropped (the converted ones replace them); dollar
//     facts for tags the filing reports only in dollars stay. Facts in a
//     third currency stay unused, as before.
//   • Rate: the exchange rate on the period's end date (the latest business
//     day on or before it), for balance sheet items and for the year's or
//     quarter's flows alike, quoted directly against the dollar where a
//     source publishes it:
//       Canadian dollars: the Bank of Canada's daily exchange rates (Valet
//         API, FXUSDCAD from 2017; before that its legacy noon rate IEXE0101).
//       Euros: the European Central Bank's euro reference rates (US dollars
//         per euro, EXR D.USD.EUR.SP00.A).
//       Any other currency: through the Canadian dollar, USD per unit =
//         (CAD per unit, FX{CCY}CAD) ÷ (CAD per USD), and the page says so.
//     (The Federal Reserve's H.10 rates would do for euros too, but neither
//     the Board's download pages nor FRED answer automated requests.)
//   • A fact whose date has no rate isn't converted (left out, never estimated).
//   • Every converted fact keeps its original value: { fx: { from, value, rate, date } }.

export const VALET = "https://www.bankofcanada.ca/valet/observations";
export const ECB_EUR_USD = "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?format=csvdata&startPeriod=2005-01-01";
export const FX_SOURCE = "Bank of Canada daily exchange rates";
export const ECB_SOURCE = "European Central Bank euro reference rates";
export const CROSS_SOURCE = "Bank of Canada daily exchange rates, through the Canadian dollar";
export const CURRENCY_NAMES = {
  CAD: "Canadian dollars", EUR: "euros", GBP: "British pounds", JPY: "Japanese yen", CHF: "Swiss francs",
  AUD: "Australian dollars", CNY: "Chinese yuan", HKD: "Hong Kong dollars", INR: "Indian rupees",
  MXN: "Mexican pesos", BRL: "Brazilian reais", KRW: "South Korean won", SEK: "Swedish kronor",
  NOK: "Norwegian kroner", SGD: "Singapore dollars", ZAR: "South African rand", NZD: "New Zealand dollars",
  TWD: "Taiwan dollars", ILS: "Israeli shekels", MYR: "Malaysian ringgit",
};
export const currencyName = (c) => CURRENCY_NAMES[c] ?? c;

const MONEY = /^([A-Z]{3})$/;
const PER_SHARE = /^([A-Z]{3})\/shares$/;
const unitCurrency = (u) => (MONEY.exec(u) || PER_SHARE.exec(u))?.[1] ?? null;
const usdUnit = (u) => (PER_SHARE.test(u) ? "USD/shares" : "USD");
const PERIODIC = /^10-[KQ]/;

// Reporting currency of each periodic filing: accession → currency.
export function filingCurrencies(cf) {
  const counts = new Map();
  for (const tags of Object.values(cf?.facts || {})) {
    for (const o of Object.values(tags)) {
      for (const [u, list] of Object.entries(o.units || {})) {
        const c = unitCurrency(u);
        if (!c) continue;
        for (const f of list) {
          if (!PERIODIC.test(f.form || "")) continue;
          const m = counts.get(f.accn) || {};
          m[c] = (m[c] || 0) + 1;
          counts.set(f.accn, m);
        }
      }
    }
  }
  const out = new Map();
  for (const [accn, m] of counts) out.set(accn, Object.entries(m).sort((a, b) => b[1] - a[1] || (a[0] === "USD" ? -1 : 1))[0][0]);
  return out;
}

// A filing tagged in another currency whose figures are the dollar figures
// other filings report for the same periods, to the unit: a tagging
// mistake, not another currency (Coda Octopus tagged its January 2026 10-K
// in euros and refiled it in dollars as a 10-K/A with the same numbers).
// True when at least MISLABEL_SHARE of the facts with a dollar counterpart
// match one filed later exactly (and at least three do). Only a later
// filing corrects it: New Horizon Aircraft's April 2024 10-Q was tagged in
// dollars, and its later filings give the same figures in Canadian
// dollars, which are right.
export const MISLABEL_SHARE = 0.8;
export function mislabelledFilings(cf, byFiling = filingCurrencies(cf)) {
  const stats = new Map();
  for (const tags of Object.values(cf?.facts || {})) {
    for (const o of Object.values(tags)) {
      const usd = new Map();
      for (const u of ["USD", "USD/shares"]) {
        for (const f of o.units?.[u] || []) {
          if (byFiling.get(f.accn) !== "USD") continue;
          const k = `${u}|${f.start || ""}|${f.end}`;
          if (!usd.has(k)) usd.set(k, []);
          usd.get(k).push(f);
        }
      }
      for (const [u, list] of Object.entries(o.units || {})) {
        const c = unitCurrency(u);
        if (!c || c === "USD") continue;
        for (const f of list) {
          if (byFiling.get(f.accn) !== c) continue;
          const vals = usd.get(`${usdUnit(u)}|${f.start || ""}|${f.end}`);
          if (!vals) continue;
          const st = stats.get(f.accn) || { with: 0, same: 0 };
          st.with++;
          if (vals.some((g) => g.val === f.val && g.filed > f.filed)) st.same++;
          stats.set(f.accn, st);
        }
      }
    }
  }
  return new Set([...stats].filter(([, st]) => st.same >= 3 && st.same / st.with >= MISLABEL_SHARE).map(([accn]) => accn));
}

// Reporting currency per filing, with mislabelled filings left out.
function realFilingCurrencies(cf) {
  const byFiling = filingCurrencies(cf);
  for (const accn of mislabelledFilings(cf, byFiling)) byFiling.delete(accn);
  return byFiling;
}

// Currencies other than the dollar that some periodic filing reports in.
export function foreignCurrencies(cf) {
  return [...new Set([...realFilingCurrencies(cf).values()].filter((c) => c !== "USD"))];
}

// rates: { rate(currency, isoDate) → USD per unit, or null }.
// Returns { cf, currency } where currency describes the conversion, or the
// same cf and null when every filing is in dollars.
export function convertToUsd(cf, rates) {
  const byFiling = realFilingCurrencies(cf);
  const foreign = [...new Set([...byFiling.values()].filter((c) => c !== "USD"))];
  if (!foreign.length) return { cf, currency: null };
  const missing = [];
  const used = new Set();
  let converted = 0;
  let latestForeign = null;
  const facts = {};
  for (const [ns, tags] of Object.entries(cf.facts || {})) {
    facts[ns] = {};
    for (const [name, o] of Object.entries(tags)) {
      const units = { ...(o.units || {}) };
      // Accessions whose foreign-currency facts this tag has, per unit kind.
      const replaced = { USD: new Set(), "USD/shares": new Set() };
      const add = { USD: [], "USD/shares": [] };
      for (const [u, list] of Object.entries(o.units || {})) {
        const c = unitCurrency(u);
        if (!c || c === "USD") continue;
        const to = usdUnit(u);
        for (const f of list) {
          if (byFiling.get(f.accn) !== c) continue;
          replaced[to].add(f.accn);
          const rate = typeof f.val === "number" && f.end ? rates.rate(c, f.end) : null;
          if (!(rate > 0)) { missing.push(`${c} ${f.end}`); continue; }
          add[to].push({ ...f, val: f.val * rate, fx: { from: c, value: f.val, rate, date: f.end } });
          converted++;
          used.add(c);
          if (!latestForeign || f.filed > latestForeign.filed) latestForeign = { filed: f.filed, currency: c };
        }
      }
      for (const to of ["USD", "USD/shares"]) {
        if (!add[to].length && !replaced[to].size) continue;
        const kept = (units[to] || []).filter((f) => !replaced[to].has(f.accn));
        units[to] = [...kept, ...add[to]];
      }
      facts[ns][name] = { ...o, units };
    }
  }
  // Nothing converted (no rates for its currency at all): left as it was.
  if (!converted) return { cf, currency: null };
  const latestFiling = latestFilingCurrency(cf, byFiling);
  return {
    cf: { ...cf, facts },
    currency: {
      // The currency of the latest periodic filing, and every foreign one used.
      reporting: latestFiling,
      from: foreign.filter((c) => used.has(c)),
      converted,
      // Where the rates came from, for each currency used.
      source: [...new Set(foreign.filter((c) => used.has(c)).map((c) => rates.source?.(c) ?? FX_SOURCE))].join("; "),
      basis: "period-end",
      missingRates: [...new Set(missing)].slice(0, 20),
      lastForeignFiled: latestForeign?.filed ?? null,
    },
  };
}

// The reporting currency of the most recently filed periodic report.
function latestFilingCurrency(cf, byFiling) {
  let best = null;
  for (const tags of Object.values(cf.facts || {})) {
    for (const o of Object.values(tags)) {
      for (const list of Object.values(o.units || {})) {
        for (const f of list) {
          if (!PERIODIC.test(f.form || "") || !byFiling.has(f.accn)) continue;
          if (!best || f.filed > best.filed || (f.filed === best.filed && f.accn > best.accn)) best = { filed: f.filed, accn: f.accn };
        }
      }
    }
  }
  return best ? byFiling.get(best.accn) : null;
}

// ── Rates ──────────────────────────────────────────────────────────

// Daily observations → sorted [isoDate, value] pairs.
export function parseValet(json, series) {
  return (json?.observations || [])
    .map((o) => [o.d, Number(o[series]?.v)])
    .filter(([d, v]) => d && Number.isFinite(v) && v > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

// The value on `date` or the latest business day before it (within 10 days).
export function onOrBefore(pairs, date) {
  let lo = 0, hi = pairs.length - 1, hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pairs[mid][0] <= date) { hit = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (hit < 0) return null;
  const gap = (Date.parse(date) - Date.parse(pairs[hit][0])) / 86400000;
  return gap <= 10 ? pairs[hit][1] : null;
}

// Rates from the Bank of Canada, each series fetched once (whole history),
// and, given `fetchText`, euros from the European Central Bank.
// `fetchJson(url)` and `fetchText(url)` are injectable for tests.
export function bankOfCanadaRates({ fetchJson, fetchText = null }) {
  const cache = new Map();
  const series = async (code, start, required = true) => {
    // A failed download fails the company (its stored figures stay), rather
    // than dropping every converted figure. A currency the Bank of Canada
    // doesn't publish (404, e.g. the Israeli shekel in My Size's 2011
    // filings) has no rates: those figures are left out.
    if (!cache.has(code)) {
      cache.set(code, fetchJson(`${VALET}/${code}/json?start_date=${start}`).then((j) => {
        if (j === null && !required) return [];
        const pairs = parseValet(j, code);
        if (!pairs.length) throw new Error(`no ${code} exchange rates from the Bank of Canada`);
        return pairs;
      }));
    }
    return cache.get(code);
  };
  const ecb = () => {
    if (!cache.has("ECB")) {
      cache.set("ECB", fetchText(ECB_EUR_USD).then((t) => {
        const pairs = parseEcbCsv(t);
        if (!pairs.length) throw new Error("no euro reference rates from the European Central Bank");
        return pairs;
      }));
    }
    return cache.get("ECB");
  };
  const direct = (c) => c === "EUR" && !!fetchText;
  return {
    // Loads what `currencies` need; then rate() answers synchronously.
    async load(currencies) {
      const viaCad = currencies.some((c) => c !== "USD" && !direct(c));
      const usd = viaCad ? await series("FXUSDCAD", "2017-01-01") : [];
      const legacy = viaCad ? await series("IEXE0101", "2005-01-01") : [];
      const other = {};
      for (const c of currencies) if (c !== "CAD" && c !== "USD" && !direct(c)) other[c] = await series(`FX${c}CAD`, "2017-01-01", false);
      const eur = currencies.some(direct) ? await ecb() : null;
      return {
        // USD per one unit of `c` on `date`.
        rate(c, date) {
          if (direct(c)) return onOrBefore(eur, date);
          const cadPerUsd = date >= "2017-01-03" ? onOrBefore(usd, date) : onOrBefore(legacy, date);
          if (!cadPerUsd) return null;
          if (c === "CAD") return 1 / cadPerUsd;
          const cadPerC = other[c] ? onOrBefore(other[c], date) : null;
          return cadPerC ? cadPerC / cadPerUsd : null;
        },
        // Where `c`'s rates come from, in words for the page.
        source(c) {
          return direct(c) ? ECB_SOURCE : c === "CAD" ? FX_SOURCE : CROSS_SOURCE;
        },
      };
    },
  };
}

// The ECB's CSV (SDMX "csvdata") → sorted [isoDate, value] pairs.
export function parseEcbCsv(text) {
  const lines = String(text || "").trim().split(/\r?\n/);
  const head = (lines.shift() || "").split(",");
  const d = head.indexOf("TIME_PERIOD"), v = head.indexOf("OBS_VALUE");
  if (d < 0 || v < 0) return [];
  return lines.map((l) => l.split(",")).map((c) => [c[d], Number(c[v])])
    .filter(([date, val]) => /^\d{4}-\d{2}-\d{2}$/.test(date || "") && Number.isFinite(val) && val > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

// Converts a company's facts when needed: loads the rates for its
// currencies (only then is the Bank of Canada called).
export async function toUsd(cf, provider) {
  if (!cf) return { cf, currency: null };
  const foreign = foreignCurrencies(cf);
  if (!foreign.length) return { cf, currency: null };
  const rates = await provider.load(foreign);
  return convertToUsd(cf, rates);
}
