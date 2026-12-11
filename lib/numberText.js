// Split formatted text around its first number so it can be tweened
// ("$1,234.5B" → prefix "$", value 1234.5, 1 decimal, grouped, suffix "B").
const NUM_RE = /^(.*?)(-|−)?(\d[\d,]*(?:\.\d+)?)(.*)$/s;

export function parseNumberText(text) {
  const m = typeof text === "string" ? text.match(NUM_RE) : null;
  if (!m) return null;
  const digits = m[3];
  const decimals = digits.includes(".") ? digits.split(".")[1].length : 0;
  const value = Number(digits.replace(/,/g, "")) * (m[2] ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return { prefix: m[1], minus: m[2] || "-", value, decimals, grouped: digits.includes(","), suffix: m[4] };
}

export function formatNumberText(p, v) {
  const abs = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals, useGrouping: p.grouped });
  const negative = v < 0 && Number(abs.replace(/,/g, "")) !== 0;
  return `${p.prefix}${negative ? p.minus : ""}${abs}${p.suffix}`;
}
