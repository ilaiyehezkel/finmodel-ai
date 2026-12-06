import { collectNumbers } from "./numbers.js";

// Shared building blocks for the template lessons.
//
// A lesson module exports:
//   kind, title
//   context(assumptions) → c        engine outputs the templates read from
//   steps(c) → [step]               ordered steps (may depend on inputs)
//   summary(c) → { bullets, next }  "What you learned"
//   result(c) → { label, value, fmt } the headline output of the whole model
//   inputs → [{ path, label, fmt }] assumptions to describe in change notes
//   numbers(c) → [number]           every engine value the text may show
//
// A step is:
//   { id, title, rows: [panel row keys], body(c) → { assumptions, reasonable,
//     calculated, matters } (strings), practice?(c) → { question, label,
//     answer, unit, formula }, headline?(c) → [{ label, value, fmt }] }

export function stepHeader(index, total, title) {
  return `**Step ${index + 1} of ${total} · ${title}**`;
}

export function renderBody(b) {
  const parts = [];
  if (b.lead) parts.push(b.lead);
  parts.push(`**Assumptions:** ${b.assumptions}`);
  parts.push(`**Why it's reasonable:** ${b.reasonable}`);
  parts.push(`**Calculated:** ${b.calculated}`);
  parts.push(`**Why it matters:** ${b.matters}`);
  return parts.join("\n\n");
}

// Describes how a list of yearly growth rates changes, without numbers.
export function growthTrend(rates) {
  let up = 0;
  let down = 0;
  for (let i = 1; i < rates.length; i++) {
    if (rates[i] > rates[i - 1] + 1e-9) up++;
    else if (rates[i] < rates[i - 1] - 1e-9) down++;
  }
  if (down > 0 && up === 0) return "Growth slows each year, which is typical: it gets harder to grow fast as a company gets bigger.";
  if (up === 0 && down === 0) return "Growth stays steady, which suits a mature, predictable business.";
  if (up > 0 && down === 0) return "Growth speeds up each year, which only makes sense if something new, like a product or market, is driving it.";
  return "Growth changes direction from year to year, so check each year matches what you expect for the business.";
}

// Reads `a.b.0.c` style paths.
export function getPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// Every number in the given engine objects (assumptions, outputs, grids).
export function collectAll(...objs) {
  return collectNumbers(objs);
}
