// US stock market trading days (NYSE and Nasdaq share a calendar), used to
// date the previous trading day's close. Dates are "YYYY-MM-DD" strings in
// New York time. Unscheduled closures (a national day of mourning, a storm)
// aren't known in advance; on such a day the date shown could be off by one
// trading day.

const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const dow = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sunday

// The date in New York for an instant (Date, ISO string or ms).
export function nyDate(t = new Date()) {
  return new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

// nth weekday (0 Sunday) of a month; n = -1 for the last one.
function nthWeekday(y, m, weekday, n) {
  if (n > 0) {
    const first = dow(y, m, 1);
    return 1 + ((weekday - first + 7) % 7) + 7 * (n - 1);
  }
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - ((dow(y, m, last) - weekday + 7) % 7);
}

// Easter Sunday (anonymous Gregorian algorithm).
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { m: month, d: ((h + l - 7 * m + 114) % 31) + 1 };
}

// A fixed-date holiday on a weekend moves to Friday (Saturday) or Monday
// (Sunday), except New Year's Day on a Saturday, which isn't moved.
function observed(y, m, d, { saturdayToFriday = true } = {}) {
  const w = dow(y, m, d);
  const t = Date.UTC(y, m - 1, d);
  if (w === 6) return saturdayToFriday ? new Date(t - 86400000).toISOString().slice(0, 10) : null;
  if (w === 0) return new Date(t + 86400000).toISOString().slice(0, 10);
  return ymd(y, m, d);
}

const holidayCache = new Map();
export function marketHolidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const e = easter(y);
  const goodFriday = new Date(Date.UTC(y, e.m - 1, e.d) - 2 * 86400000).toISOString().slice(0, 10);
  const list = [
    observed(y, 1, 1, { saturdayToFriday: false }),
    ymd(y, 1, nthWeekday(y, 1, 1, 3)),   // Martin Luther King Jr. Day
    ymd(y, 2, nthWeekday(y, 2, 1, 3)),   // Washington's Birthday
    goodFriday,
    ymd(y, 5, nthWeekday(y, 5, 1, -1)),  // Memorial Day
    y >= 2022 ? observed(y, 6, 19) : null, // Juneteenth
    observed(y, 7, 4),
    ymd(y, 9, nthWeekday(y, 9, 1, 1)),   // Labor Day
    ymd(y, 11, nthWeekday(y, 11, 4, 4)), // Thanksgiving
    observed(y, 12, 25),
  ].filter(Boolean);
  const set = new Set(list);
  holidayCache.set(y, set);
  return set;
}

export function isTradingDay(date) {
  const [y, m, d] = date.split("-").map(Number);
  const w = dow(y, m, d);
  return w !== 0 && w !== 6 && !marketHolidays(y).has(date);
}

// Days the market closes at 1 pm instead of 4 pm: Christmas Eve, the day after
// Thanksgiving, and July 3 (when they're trading days).
export function closeTime(date) {
  const [y, m, d] = date.split("-").map(Number);
  const early = (m === 12 && d === 24) || (m === 7 && d === 3) || (m === 11 && d === nthWeekday(y, 11, 4, 4) + 1);
  return early ? "13:00" : "16:00";
}

// Trading days after `date`, up to and including `today`: 1 on the trading
// day after a close. A date in the future counts as 0.
export function tradingDaysSince(date, today = nyDate()) {
  let n = 0;
  for (let t = Date.parse(`${date}T00:00:00Z`) + 86400000; t <= Date.parse(`${today}T00:00:00Z`) && n < 400; t += 86400000) {
    if (isTradingDay(new Date(t).toISOString().slice(0, 10))) n++;
  }
  return n;
}

// The last trading day strictly before `date`.
export function previousTradingDay(date) {
  let t = Date.parse(`${date}T00:00:00Z`);
  for (let i = 0; i < 15; i++) {
    t -= 86400000;
    const s = new Date(t).toISOString().slice(0, 10);
    if (isTradingDay(s)) return s;
  }
  throw new Error(`No trading day found before ${date}`);
}
