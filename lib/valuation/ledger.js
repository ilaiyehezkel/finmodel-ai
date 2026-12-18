// Groups a result's inputs into ledger sections for display. First matching
// rule wins; anything unmatched is a company figure.

export const LEDGER_SECTIONS = ["Company figures", "Track record", "Assumptions", "Peer group", "Calculation"];

const RULES = [
  ["Calculation", /current price assumes|at the current price|^Present value|^Next year's profit per share|^Year-1|at the average margin$|^Profit at the average/i],
  ["Peer group", /^Peer |peer group|^Similar companies|^This company's/i],
  ["Track record", /^Actual |^Dividend growth per year|^Average net margin|^Dividend yield|^Payout ratio|^Dividends per share|^Trailing P\/E/i],
  ["Assumptions", /growth|margin|^WACC|^Discount rate|^Tax rate|^Wear on equipment|^Spending on equipment|working capital|^Cost of equity/i],
];

export function sectionFor(label) {
  for (const [section, re] of RULES) if (re.test(label)) return section;
  return "Company figures";
}

// [{ title, rows }] in LEDGER_SECTIONS order, empty sections dropped.
export function ledgerSections(inputs = []) {
  const by = new Map(LEDGER_SECTIONS.map((s) => [s, []]));
  for (const i of inputs) by.get(sectionFor(i.label)).push(i);
  return LEDGER_SECTIONS.map((title) => ({ title, rows: by.get(title) })).filter((s) => s.rows.length);
}
