// Planning for the nightly pre-read (scripts/preread.mjs). Pure.

export const PREREAD_DEFAULTS = {
  limit: 100,       // the largest companies by market cap
  maxSpend: 1,      // US dollars a night, hard cap (new reads and refreshes together)
  minutes: 300,     // stop starting new companies after this
  // When a company's own estimate can't be made: measured fresh runs
  // (tracker AMZN $0.064, DIS $0.086, JPM $0.065, ICE $0.120; moat ICE $0.122).
  fallback: { tracker: 0.09, moat: 0.12 },
};

const PERIODIC = /^10-[KQ](\/A)?$/;

// Whether the tracker should run: "new" when the company has never been
// covered, "refresh" when a 10-K or 10-Q was filed after the latest filing
// the saved result includes, else null. Other filings (8-Ks, proxies) and
// changes to FinModel's own tracker don't trigger a pre-read.
export function trackerNeed(saved, filings = []) {
  if (!saved) return "new";
  const newest = filings.filter((f) => PERIODIC.test(f.form)).map((f) => f.filed).sort().pop();
  return newest && saved.lastFiled && newest > saved.lastFiled ? "refresh" : null;
}

// Moat evidence reads 10-Ks only: "new" when never read, "refresh" when the
// latest 10-K isn't the one it was read from, else null.
export function moatNeed(row, tenK) {
  if (!tenK) return null;
  if (!row?.evidence) return "new";
  return row.evidence_10k && tenK.accession !== row.evidence_10k ? "refresh" : null;
}

// Start the next company only if its estimate fits in what's left.
export function pickWithinBudget(spent, estimate, cap) {
  return spent + Math.max(0, estimate || 0) <= cap + 1e-9;
}

// How many nights `count` companies take at `avg` dollars each and `cap` a night.
export function planNights(count, avg, cap) {
  const perNight = avg > 0 ? Math.max(0, Math.floor(cap / avg + 1e-9)) : count;
  return { total: count * avg, perNight, nights: !count ? 0 : perNight ? Math.ceil(count / perNight) : Infinity };
}
