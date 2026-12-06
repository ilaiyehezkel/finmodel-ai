// Finds the numbers in a piece of text and checks each one against a set of
// allowed values (engine outputs). Used by the tests to prove lesson text
// only contains engine numbers, and at runtime to reject AI explanations
// that introduce numbers the engine didn't produce.

const TOKEN = /\$?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|x(?![a-z])|million\b|billion\b|mm\b|[kKmMbB](?![a-zA-Z]))?)/g;

const SCALE = { k: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, billion: 1e9 };

// "$1,234.5" → { value: 1234.5, halfUnit: 0.05, kind: "plain" }
// "12.0%"    → { value: 12, halfUnit: 0.05, kind: "pct" }
// "2.45x"    → { value: 2.45, halfUnit: 0.005, kind: "multiple" }
// "$1.2M"    → { value: 1200000, halfUnit: 50000, kind: "plain" }
export function parseNumberToken(raw) {
  const m = raw.trim().match(/^\$?(\d[\d,]*(?:\.\d+)?)\s?(%|x|million|billion|mm|[kKmMbB])?$/);
  if (!m) return null;
  const digits = m[1].replace(/,/g, "");
  const decimals = digits.includes(".") ? digits.split(".")[1].length : 0;
  const suffix = (m[2] || "").toLowerCase();
  const scale = SCALE[suffix] || 1;
  const kind = suffix === "%" ? "pct" : suffix === "x" ? "multiple" : "plain";
  return {
    raw,
    value: parseFloat(digits) * scale,
    halfUnit: 0.5 * Math.pow(10, -decimals) * scale,
    kind,
  };
}

export function extractNumberTokens(text) {
  const tokens = [];
  for (const match of String(text).matchAll(TOKEN)) {
    const t = parseNumberToken(match[0]);
    if (t) tokens.push(t);
  }
  return tokens;
}

// Every finite number anywhere inside `obj` (arrays, nested objects).
export function collectNumbers(obj, out = []) {
  if (typeof obj === "number") {
    if (Number.isFinite(obj)) out.push(obj);
  } else if (Array.isArray(obj)) {
    obj.forEach((v) => collectNumbers(v, out));
  } else if (obj && typeof obj === "object") {
    Object.values(obj).forEach((v) => collectNumbers(v, out));
  }
  return out;
}

// A token is supported if some allowed value displays as that token: equal
// to within half of the token's last shown digit. Percent tokens compare
// against value × 100 (engine stores 0.12 for 12%). Signs are ignored,
// because text shows negatives as "($1,234)" or with words like "minus".
export function isSupported(token, allowed) {
  const tol = token.halfUnit + 1e-9 * Math.max(1, token.value);
  return allowed.some((v) => {
    const a = Math.abs(v);
    if (token.kind === "pct") return Math.abs(a * 100 - token.value) <= tol;
    return Math.abs(a - token.value) <= tol;
  });
}

export function findUnsupportedNumbers(text, allowed) {
  return extractNumberTokens(text).filter((t) => !isSupported(t, allowed)).map((t) => t.raw);
}
