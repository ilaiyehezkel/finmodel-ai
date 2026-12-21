// Stale data checks.
//   • A price is stale when it's more than 2 trading days old.
//   • A company is overdue when its next 10-Q or 10-K is past the SEC deadline.

// NYSE full-day holidays (from the NYSE holiday calendar). Extend each year.
const NYSE_HOLIDAYS = new Set([
  "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26",
  "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25",
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

export function isTradingDay(isoDate) {
  const dow = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && !NYSE_HOLIDAYS.has(isoDate);
}

// Trading days after `fromIso` up to and including `toIso`.
export function tradingDaysBetween(fromIso, toIso) {
  let n = 0;
  for (let t = Date.parse(`${fromIso}T00:00:00Z`) + DAY; t <= Date.parse(`${toIso}T00:00:00Z`); t += DAY) {
    if (isTradingDay(iso(t))) n++;
  }
  return n;
}

export const MAX_PRICE_AGE_TRADING_DAYS = 2;

export function isPriceStale(priceTime, now = new Date()) {
  if (!priceTime) return true;
  return tradingDaysBetween(iso(Date.parse(priceTime)), iso(now.getTime())) > MAX_PRICE_AGE_TRADING_DAYS;
}

// The SEC's longest deadlines (non-accelerated filers): 45 days after a
// quarter for a 10-Q, 90 days after the fiscal year for a 10-K. A few days of
// grace avoids flagging filings that are merely in transit.
export const QUARTER_DEADLINE_DAYS = 45;
export const ANNUAL_DEADLINE_DAYS = 90;
export const OVERDUE_GRACE_DAYS = 5;

function addMonths(isoDate, months) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const isMonthEnd = new Date(d.getTime() + DAY).getUTCDate() === 1;
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(isMonthEnd ? lastDay : Math.min(d.getUTCDate(), lastDay));
  return iso(target.getTime());
}

function isFiscalYearEnd(isoDate, fyeMMDD) {
  if (!fyeMMDD) return false;
  const d = new Date(`${isoDate}T00:00:00Z`);
  for (const y of [d.getUTCFullYear() - 1, d.getUTCFullYear(), d.getUTCFullYear() + 1]) {
    const cand = Date.UTC(y, Number(fyeMMDD.slice(0, 2)) - 1, Number(fyeMMDD.slice(2)));
    if (Math.abs(cand - d.getTime()) <= 10 * DAY) return true;
  }
  return false;
}

// lastPeriodEnd: period end of the latest 10-K or 10-Q.
// The next fiscal year end after `isoDate` (MMDD), or null.
function nextFiscalYearEnd(isoDate, fyeMMDD) {
  if (!/^\d{4}$/.test(fyeMMDD || "")) return null;
  const y = Number(isoDate.slice(0, 4));
  for (const year of [y, y + 1]) {
    const cand = `${year}-${fyeMMDD.slice(0, 2)}-${fyeMMDD.slice(2)}`;
    if (cand > isoDate) return cand;
  }
  return null;
}

// Within this many days after the latest period, the fiscal year end is the
// next period: a 16-week fourth quarter (Bridgford Foods: Q3 to 2026-07-10,
// year to about 2026-10-30) ends after "three months later".
export const ANNUAL_WITHIN_DAYS = 120;

export function filingStatus({ lastPeriodEnd, fiscalYearEnd, now = new Date() }) {
  if (!lastPeriodEnd) return { overdue: false, nextPeriodEnd: null, dueBy: null };
  let nextPeriodEnd = addMonths(lastPeriodEnd, 3);
  let annual = isFiscalYearEnd(nextPeriodEnd, fiscalYearEnd);
  const fye = nextFiscalYearEnd(lastPeriodEnd, fiscalYearEnd);
  if (!annual && fye && (Date.parse(fye) - Date.parse(lastPeriodEnd)) / DAY <= ANNUAL_WITHIN_DAYS && !isFiscalYearEnd(lastPeriodEnd, fiscalYearEnd)) {
    nextPeriodEnd = fye;
    annual = true;
  }
  const dueBy = iso(Date.parse(`${nextPeriodEnd}T00:00:00Z`) + (annual ? ANNUAL_DEADLINE_DAYS : QUARTER_DEADLINE_DAYS) * DAY);
  const overdue = now.getTime() > Date.parse(`${dueBy}T00:00:00Z`) + OVERDUE_GRACE_DAYS * DAY;
  return { overdue, nextPeriodEnd, dueBy, expectedForm: annual ? "10-K" : "10-Q" };
}
