// Total sales that companies give in other ways than "Revenues".
//
// 1. Revenue net of interest expense (American Express: $72,229M in 2025,
//    beside $41,304M of contracts with customers; Interactive Brokers).
// 2. Banks that print net interest income and noninterest income without
//    adding them up (Huntington, M&T, Fifth Third, Northern Trust): the
//    total is the two together. Their contract figure is only their fees.
// 3. A utility's total under RegulatedOperatingRevenue (NiSource), beside a
//    smaller figure for contracts with customers.
// 4. A landlord's rent beside a contract figure that is only its management
//    fees: Camden, $1,163M of rent and $10M of fees in nine months of 2026.
//
// Each total is added as Revenues for the filings and periods that have no
// Revenues figure. A company that gives both in some period of the last three
// years is left alone unless they agree there: its Revenues then means
// something else (a bank's interest before what it pays depositors, for
// example). For utilities any year counts, because the regulated figure can
// be one part of a group's sales (DTE: $9,165M of $16,515M).

const AGREE = 0.01;
const key = (f) => `${f.accn}|${f.start}|${f.end}`;
const byKey = (list) => new Map((list || []).filter((f) => f.start).map((f) => [key(f), f]));

export function withRevenueTotals(cf) {
  const g = cf?.facts?.["us-gaap"];
  if (!g) return cf;
  const usd = (t) => g[t]?.units?.USD || [];
  const have = byKey(usd("Revenues"));
  const contract = byKey([...usd("RevenueFromContractWithCustomerIncludingAssessedTax"), ...usd("RevenueFromContractWithCustomerExcludingAssessedTax")]);
  const net = byKey(usd("RevenuesNetOfInterestExpense"));
  const interest = byKey(usd("InterestIncomeExpenseNet"));
  const other = g.Deposits ? byKey(usd("NoninterestIncome")) : new Map();
  const regulated = byKey(usd("RegulatedOperatingRevenue"));
  const sources = [
    net,
    new Map([...other].filter(([k]) => interest.has(k)).map(([k, f]) => [k, { ...f, val: f.val + interest.get(k).val }])),
    regulated,
    new Map([...byKey(usd("OperatingLeaseLeaseIncome"))].filter(([k, f]) => !usd("Revenues").length && contract.has(k) && f.val > 1.2 * contract.get(k).val).map(([k, f]) => [k, { ...f, val: f.val + contract.get(k).val }])),
  ].map((m) => new Map([...m].filter(([k, f]) => f.val > 0 && !(contract.get(k)?.val > f.val * (1 + AGREE)))));
  const add = new Map();
  for (const m of sources) {
    const last = Math.max(...[...m.values()].map((f) => Date.parse(f.end)));
    const both = [...m].filter(([k, f]) => have.has(k) && (m === sources[2] || last - Date.parse(f.end) < 3 * 365 * 86400000));
    if (both.some(([k, f]) => Math.abs(have.get(k).val - f.val) > AGREE * f.val)) continue;
    for (const [k, f] of m) if (!have.has(k) && !add.has(k)) add.set(k, f);
  }
  if (!add.size) return cf;
  const def = g.Revenues || { units: {} };
  return { ...cf, facts: { ...cf.facts, "us-gaap": { ...g, Revenues: { ...def, units: { ...def.units, USD: [...usd("Revenues"), ...add.values()] } } } } };
}
