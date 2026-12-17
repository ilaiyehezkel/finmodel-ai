// Planning for the nightly pre-read (scripts/preread.mjs). Pure.

export const PREREAD_DEFAULTS = {
  limit: 500,       // the largest companies by market cap
  maxSpend: 8,      // US dollars a night, hard cap
  minutes: 300,     // stop starting new companies after this
  // When a company's own estimate can't be made: measured fresh runs
  // (tracker AMZN $0.064, DIS $0.086, JPM $0.065, ICE $0.120; moat ICE $0.122).
  fallback: { tracker: 0.09, moat: 0.12 },
};

// Start the next company only if its estimate fits in what's left.
export function pickWithinBudget(spent, estimate, cap) {
  return spent + Math.max(0, estimate || 0) <= cap + 1e-9;
}

// How many nights `count` companies take at `avg` dollars each and `cap` a night.
export function planNights(count, avg, cap) {
  const perNight = avg > 0 ? Math.max(1, Math.floor(cap / avg)) : count;
  return { total: count * avg, perNight, nights: count ? Math.ceil(count / perNight) : 0 };
}
