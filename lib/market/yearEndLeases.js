// Finance leases the latest quarter's debt would miss. Debt includes finance
// leases (lib/market/xbrl.js withFinanceLeases). Two cases need more:
//
//   1. addUncountedLeases: the debt line's tag is named "…AndCapitalLease…",
//      so it looks as if it holds the leases, but the 10-K itself says they
//      sit in other lines (GE Vernova, Occidental, L3Harris: other
//      liabilities). They are added, every period.
//   2. carryYearEndLeases: many companies state them only in the 10-K
//      (Costco: $1,413M at its year end, nothing in its 10-Qs). The latest
//      year-end figure is carried to the latest balance sheet with its own
//      date (financeLeasesAsOf), so what is shown can say so.
import { FINANCE_LEASE_TAGS } from "./xbrl.js";
import { leasesInsideDebt } from "./filingDebt.js";

const MAX_AGE_DAYS = 380; // a year end older than this is not the latest one
const LEASE_WORD = /lease/i;
const LEASE_NAMED = /CapitalLease/;   // the tag's name says leases are inside
const LEASE_ADDED = /FinanceLease/;   // finance leases are already in the sum
const DEBT_WORD = /debt|borrowing|notes|loan/i;

const usdAt = (cf, tag, date) => (cf?.facts?.["us-gaap"]?.[tag]?.units?.USD || [])
  .filter((f) => f.end === date && !f.start).sort((a, b) => ((a.filed || "") < (b.filed || "") ? 1 : -1))[0]?.val ?? null;
const statedAt = (cf, date) => Object.values(FINANCE_LEASE_TAGS).some((t) => usdAt(cf, t, date) !== null);
const leasesAt = (cf, date) => usdAt(cf, FINANCE_LEASE_TAGS.total, date)
  ?? (usdAt(cf, FINANCE_LEASE_TAGS.current, date) || 0) + (usdAt(cf, FINANCE_LEASE_TAGS.noncurrent, date) || 0);
const labelled = (extracted) => (extracted?.statedBalance?.debtLines || []).some((l) => LEASE_WORD.test(l.label || ""));

// Debt entries whose tag says "and leases" while the filing also states a
// finance lease liability: the 10-K has to be read to know.
const uncounted = (extracted, cf) => [
  ...(extracted?.balanceSheet ? [{ holder: extracted.balanceSheet, date: extracted.balanceSheet.date }] : []),
  ...(extracted?.periods || []).map((p) => ({ holder: p.values, date: p.end })),
].filter(({ holder, date }) => {
  const d = holder.total_debt;
  return d && LEASE_NAMED.test(d.tag || "") && !LEASE_ADDED.test(d.tag) && !(d.financeLeases > 0) && leasesAt(cf, date) > 0;
});
export const mayMissLeases = (extracted, cf) => !labelled(extracted) && uncounted(extracted, cf).length > 0;

// lines: where the 10-K puts its finance leases (financeLeaseLocation).
// Added only when it names lines and none of them is debt.
export function addUncountedLeases(extracted, cf, lines) {
  if (!lines?.length || leasesInsideDebt(lines) || lines.some((l) => DEBT_WORD.test(l)) || labelled(extracted)) return 0;
  const list = uncounted(extracted, cf);
  for (const { holder, date } of list) {
    const lease = leasesAt(cf, date);
    const d = holder.total_debt;
    holder.total_debt = { ...d, value: d.value + lease, financeLeases: lease, derived: `${d.derived || "debt"} + finance leases (in other lines, says the 10-K)` };
  }
  return list.length;
}

// Changes extracted in place. Returns { value, asOf } when leases were
// carried forward. Only when that year's debt had them added on top: that
// says they aren't inside the debt lines, so run it after the 10-K check.
export function carryYearEndLeases(extracted, cf) {
  const bs = extracted?.balanceSheet;
  const debt = bs?.total_debt;
  if (!debt || debt.financeLeases > 0 || LEASE_ADDED.test(debt.tag || "") || labelled(extracted)) return null;
  // The latest filing states them itself, even as zero.
  if (statedAt(cf, bs.date)) return null;
  const year = extracted.periods.filter((p) => p.type === "FY" && p.end < bs.date).sort((a, b) => (a.end < b.end ? -1 : 1)).at(-1);
  const was = year?.values.total_debt;
  if (!(was?.financeLeases > 0)) return null;
  if (LEASE_NAMED.test(debt.tag || "") && !LEASE_NAMED.test(was.tag || "")) return null;
  if ((Date.parse(bs.date) - Date.parse(year.end)) / 86400000 > MAX_AGE_DAYS) return null;
  const entry = {
    ...debt, value: debt.value + was.financeLeases, financeLeases: was.financeLeases, financeLeasesAsOf: year.end,
    derived: `${debt.derived || "debt"} + finance leases at ${year.end}`,
  };
  bs.total_debt = entry;
  for (const p of extracted.periods) if (p.type !== "FY" && p.end === bs.date) p.values.total_debt = entry;
  return { value: was.financeLeases, asOf: year.end };
}
