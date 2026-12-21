// Notes on how a company's figures were put together, shown under its name:
// figures converted to US dollars from the currency it files in
// (lib/market/currency.js stores the details on traits.currency), and
// fiscal years that add a predecessor and a successor period together.

import { currencyName } from "../market/currency.js";

const list = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

// { text, detail } or null.
export function convertedNote(company) {
  const cur = company?.traits?.currency;
  if (!cur?.from?.length) return null;
  const names = list(cur.from.map(currencyName));
  const source = cur.source || "Bank of Canada daily exchange rates";
  const all = cur.reporting && cur.reporting !== "USD";
  return {
    text: `${all ? "Figures" : "Some earlier figures"} converted from ${names}`,
    detail: `${all ? `The company files its reports in ${names}.` : `Some of the company's earlier reports were in ${names}.`} Those figures are converted to US dollars at the exchange rate on the last day of each year or quarter (${source}). The share price is in US dollars.`,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

// Fiscal years whose figures add together a predecessor and a successor
// period (lib/market/xbrl.js combinedStubs), from the rows' `derived`
// notes: [{ year, parts: [[start, end], [start, end]] }].
export function combinedYears(fy = []) {
  const out = [];
  for (const r of fy) {
    const hit = Object.values(r?.derived || {}).find((d) => /^predecessor \+ successor/.test(d?.how || ""));
    if (!hit) continue;
    const parts = [...hit.how.matchAll(/(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/g)].map((m) => [m[1], m[2]]);
    out.push({ year: r.fiscal_year, parts });
  }
  return out;
}

// { text, detail } for each combined year.
export function combinedYearNotes(company) {
  return combinedYears(company?.fy).map(({ year, parts }) => ({
    text: `Fiscal ${year} adds together two periods reported separately`,
    detail: `The company reported fiscal ${year} in two parts, before and after a reorganization gave its accounts a new starting point (the "predecessor" and "successor" periods${parts.length === 2 ? `: ${day(parts[0][0])} to ${day(parts[0][1])}, and ${day(parts[1][0])} to ${day(parts[1][1])}` : ""}). The year's figures here are the two parts added together. Per-share figures aren't combined.`,
  }));
}

// Every note about how the figures were put together.
export function dataNotes(company) {
  return [convertedNote(company), ...combinedYearNotes(company)].filter(Boolean);
}
