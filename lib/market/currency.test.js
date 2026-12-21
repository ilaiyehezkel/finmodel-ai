import { test } from "node:test";
import assert from "node:assert/strict";
import { filingCurrencies, convertToUsd, mislabelledFilings, onOrBefore, parseValet, parseEcbCsv, bankOfCanadaRates, toUsd, ECB_EUR_USD } from "./currency.js";
import { extractFinancials } from "./xbrl.js";
import { convertedNote } from "../valuation/dataNotes.js";

const fact = (val, end, accn, filed, form = "10-K", start = null, fy = 2025) => ({ val, end, accn, filed, form, fy, ...(start ? { start } : {}) });

// Enbridge-like: a 10-K in dollars (2017), then 10-Ks in Canadian dollars.
const ENB = {
  cik: 895728,
  facts: {
    "us-gaap": {
      Revenues: { units: {
        USD: [fact(35e9, "2017-12-31", "A17", "2018-02-16", "10-K", "2017-01-01"), fact(1e9, "2025-12-31", "A25", "2026-02-13", "10-K", "2025-01-01")],
        CAD: [fact(65.194e9, "2025-12-31", "A25", "2026-02-13", "10-K", "2025-01-01"), fact(53.473e9, "2024-12-31", "A25", "2026-02-13", "10-K", "2024-01-01")],
      } },
      NetIncomeLoss: { units: { USD: [fact(2.3e9, "2017-12-31", "A17", "2018-02-16", "10-K", "2017-01-01")], CAD: [fact(7.5e9, "2025-12-31", "A25", "2026-02-13", "10-K", "2025-01-01")] } },
      Assets: { units: { USD: [fact(160e9, "2017-12-31", "A17", "2018-02-16")], CAD: [fact(220e9, "2025-12-31", "A25", "2026-02-13")] } },
      EarningsPerShareDiluted: { units: { "CAD/shares": [fact(3.25, "2025-12-31", "A25", "2026-02-13", "10-K", "2025-01-01")] } },
    },
  },
};
const rates = { rate: (c, d) => (c === "CAD" ? ({ "2025-12-31": 0.73, "2024-12-31": 0.695 })[d] ?? null : null) };

test("currency: each filing's reporting currency is that of most of its figures", () => {
  const m = filingCurrencies(ENB);
  assert.equal(m.get("A17"), "USD");
  assert.equal(m.get("A25"), "CAD");
});

test("currency: Canadian dollar filings are converted at the period-end rate; dollar filings are left alone", () => {
  const { cf, currency } = convertToUsd(ENB, rates);
  const rev = cf.facts["us-gaap"].Revenues.units.USD;
  assert.equal(rev.find((f) => f.accn === "A17").val, 35e9, "the 2017 10-K in dollars stays");
  // The CAD filing's own USD fact for the same tag is replaced by the converted ones.
  const y25 = rev.filter((f) => f.end === "2025-12-31");
  assert.equal(y25.length, 1);
  assert.ok(Math.abs(y25[0].val - 65.194e9 * 0.73) < 1);
  assert.deepEqual(y25[0].fx, { from: "CAD", value: 65.194e9, rate: 0.73, date: "2025-12-31" });
  assert.ok(Math.abs(rev.find((f) => f.end === "2024-12-31").val - 53.473e9 * 0.695) < 1, "comparatives use their own period end");
  assert.ok(Math.abs(cf.facts["us-gaap"].EarningsPerShareDiluted.units["USD/shares"][0].val - 3.25 * 0.73) < 1e-9);
  assert.equal(currency.reporting, "CAD");
  assert.deepEqual(currency.from, ["CAD"]);
  const x = extractFinancials(cf);
  assert.deepEqual(x.periods.filter((p) => p.type === "FY").map((p) => p.end), ["2017-12-31", "2024-12-31", "2025-12-31"]);
  assert.equal(convertedNote({ traits: { currency } }).text, "Figures converted from Canadian dollars");
});

test("currency: a figure without a rate is left out, never estimated", () => {
  const { cf, currency } = convertToUsd(ENB, { rate: (c, d) => (d === "2024-12-31" ? 0.695 : null) });
  assert.equal(cf.facts["us-gaap"].Revenues.units.USD.filter((f) => f.accn === "A25" && f.end === "2025-12-31").length, 0);
  assert.ok(currency.missingRates.includes("CAD 2025-12-31"));
  // No rate at all for its currency (My Size's 2011 shekel filings): nothing changes, no note.
  const none = convertToUsd(ENB, { rate: () => null });
  assert.equal(none.cf, ENB);
  assert.equal(none.currency, null);
});

test("currency: a filing all in dollars needs no rates", async () => {
  const usd = { facts: { "us-gaap": { Revenues: { units: { USD: [fact(5, "2025-12-31", "B", "2026-02-01", "10-K", "2025-01-01")] } } } } };
  let called = 0;
  const out = await toUsd(usd, { load: async () => { called++; return rates; } });
  assert.equal(out.cf, usd);
  assert.equal(out.currency, null);
  assert.equal(called, 0);
});

test("currency: a filing tagged in euros with the dollar figures a later amendment repeats is a tagging mistake (Coda Octopus)", () => {
  const coda = { facts: { "us-gaap": Object.fromEntries(["Revenues", "NetIncomeLoss", "Assets"].map((t, i) => [t, { units: {
    EUR: [fact(100 + i, "2025-10-31", "K", "2026-01-29", "10-K", "2024-11-01")],
    USD: [fact(100 + i, "2025-10-31", "KA", "2026-02-26", "10-K/A", "2024-11-01")],
  } }])) } };
  assert.deepEqual([...mislabelledFilings(coda)], ["K"]);
  assert.equal(convertToUsd(coda, rates).currency, null);
  // The other way round (New Horizon Aircraft): an earlier dollar filing, later Canadian dollar ones are right.
  const hovr = { facts: { "us-gaap": Object.fromEntries(["Revenues", "NetIncomeLoss", "Assets"].map((t, i) => [t, { units: {
    USD: [fact(100 + i, "2023-05-31", "Q", "2024-04-22", "10-Q", "2022-06-01")],
    CAD: [fact(100 + i, "2023-05-31", "K", "2024-08-15", "10-K", "2022-06-01")],
  } }])) } };
  assert.equal(mislabelledFilings(hovr).size, 0);
});

test("currency: Bank of Canada rates, on or before the date; other currencies through the Canadian dollar", async () => {
  const pairs = parseValet({ observations: [{ d: "2025-12-31", FXUSDCAD: { v: "1.3700" } }, { d: "2025-12-30", FXUSDCAD: { v: "1.3650" } }] }, "FXUSDCAD");
  assert.deepEqual(pairs, [["2025-12-30", 1.365], ["2025-12-31", 1.37]]);
  assert.equal(onOrBefore(pairs, "2026-01-03"), 1.37, "a holiday takes the last business day");
  assert.equal(onOrBefore(pairs, "2026-02-01"), null, "more than 10 days back: no rate");
  const urls = [];
  const data = {
    FXUSDCAD: [{ d: "2025-12-31", FXUSDCAD: { v: "1.37" } }],
    IEXE0101: [{ d: "2014-12-31", IEXE0101: { v: "1.1601" } }],
    FXEURCAD: [{ d: "2025-12-31", FXEURCAD: { v: "1.61" } }],
  };
  const p = bankOfCanadaRates({ fetchJson: async (u) => { urls.push(u); const code = u.split("/observations/")[1].split("/")[0]; return { observations: data[code] }; } });
  const r = await p.load(["CAD", "EUR"]);
  assert.ok(Math.abs(r.rate("CAD", "2025-12-31") - 1 / 1.37) < 1e-12);
  assert.ok(Math.abs(r.rate("CAD", "2014-12-31") - 1 / 1.1601) < 1e-12, "before 2017: the legacy noon rate");
  assert.ok(Math.abs(r.rate("EUR", "2025-12-31") - 1.61 / 1.37) < 1e-12);
  assert.ok(urls.every((u) => u.startsWith("https://www.bankofcanada.ca/valet/observations/")));
  // A currency the Bank of Canada doesn't publish (404): no rates, no failure.
  const ils = bankOfCanadaRates({ fetchJson: async (u) => (u.includes("FXILSCAD") ? null : { observations: data[u.split("/observations/")[1].split("/")[0]] }) });
  assert.equal((await ils.load(["ILS"])).rate("ILS", "2025-12-31"), null);
  const failing = bankOfCanadaRates({ fetchJson: async () => ({ observations: [] }) });
  await assert.rejects(failing.load(["CAD"]), /no FXUSDCAD exchange rates/);
});

test("euros: US dollars per euro straight from the European Central Bank, not through the Canadian dollar", async () => {
  const csv = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS\n"
    + "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-12-30,1.1745,A\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-12-31,1.1750,A\n";
  assert.deepEqual(parseEcbCsv(csv), [["2025-12-30", 1.1745], ["2025-12-31", 1.175]]);
  const urls = [];
  const p = bankOfCanadaRates({
    fetchJson: async (u) => { urls.push(u); return { observations: [] }; },
    fetchText: async (u) => { urls.push(u); return csv; },
  });
  const r = await p.load(["EUR"]);
  assert.equal(r.rate("EUR", "2026-01-01"), 1.175, "a holiday takes the last business day");
  assert.deepEqual(urls, [ECB_EUR_USD], "the Bank of Canada isn't asked");
  assert.equal(r.source("EUR"), "European Central Bank euro reference rates");
  // The converted figures name the source.
  const cf = { facts: { "us-gaap": { Revenues: { units: { EUR: [{ start: "2025-01-01", end: "2025-12-31", val: 100, accn: "a", form: "10-K", filed: "2026-03-01" }] } } } } };
  const out = convertToUsd(cf, r);
  assert.equal(out.cf.facts["us-gaap"].Revenues.units.USD[0].val, 117.5);
  assert.equal(out.currency.source, "European Central Bank euro reference rates");
  // Other currencies still go through the Canadian dollar, and say so.
  assert.equal(r.source("GBP"), "Bank of Canada daily exchange rates, through the Canadian dollar");
  assert.equal(r.source("CAD"), "Bank of Canada daily exchange rates");
});
