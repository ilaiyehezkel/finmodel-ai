// Number formatting for lesson text. Every number a lesson shows is an
// engine value passed through one of these, so tests can match each number
// in the text back to an engine output.

const isNum = (n) => typeof n === "number" && Number.isFinite(n);

// Dollars. Large amounts as whole dollars ($1,234,567); small amounts keep
// cents when they have them ($49.99). Negative values in parentheses.
export function money(n) {
  if (!isNum(n)) return "—";
  const abs = Math.abs(n);
  const cents = abs < 1000 && Math.abs(abs - Math.round(abs)) >= 0.005;
  const str = "$" + abs.toLocaleString("en-US", {
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
  return n < 0 ? `(${str})` : str;
}

// Share price: always cents.
export function price(n) {
  if (!isNum(n)) return "—";
  const str = "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `(${str})` : str;
}

export function pct(n, decimals = 1) {
  if (!isNum(n)) return "—";
  return (n * 100).toFixed(decimals) + "%";
}

export function mult(n, decimals = 1) {
  if (!isNum(n)) return "—";
  return n.toFixed(decimals) + "x";
}

// Share counts and other whole quantities.
export function count(n) {
  if (!isNum(n)) return "—";
  return Math.round(n).toLocaleString("en-US");
}

export function fixed(n, decimals = 1) {
  if (!isNum(n)) return "—";
  return n.toFixed(decimals);
}

export function wordCount(text) {
  return text
    .replace(/\*\*/g, "")
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9$]/.test(w)).length;
}
