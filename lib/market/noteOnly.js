// Tags that give a note's figure while the company's own statement prints
// the total under another tag we read. The note's figure is left out.
//
// Found by comparing the latest 10-K and 10-Q of every company with the
// lines its statements print (SEC financial statement data sets, December
// 2025 to November 2026): these are all of them among about 4,050.
export const NOTE_ONLY_TAGS = new Map([
  [1002047, { ticker: "NTAP", tags: ["Revenues"] }], // one segment: $6,237M of $6,925M
  [1176948, { ticker: "ARES", tags: ["Revenues"] }], // segments: $4,756M of $5,602M
  [1060391, { ticker: "RSG", tags: ["Revenues"] }],  // before sales between its own units: $19,027M, printed $16,591M
  [46080, { ticker: "HAS", tags: ["Revenues"] }],    // before sales between segments: $5,366M, printed $4,701M
  [1823945, { ticker: "OWL", tags: ["Revenues"] }],  // one line: $568M of $2,870M
  [1324404, { ticker: "CF", tags: ["Cash"] }],       // without cash equivalents: $710M of $2,820M
  [849399, { ticker: "GEN", tags: ["Cash"] }],       // without cash equivalents: $420M of $589M
]);

export function dropNoteOnly(cf) {
  const g = cf?.facts?.["us-gaap"];
  const entry = g && NOTE_ONLY_TAGS.get(Number(cf.cik));
  if (!entry) return cf;
  const rest = Object.fromEntries(Object.entries(g).filter(([t]) => !entry.tags.includes(t)));
  return { ...cf, facts: { ...cf.facts, "us-gaap": rest } };
}
