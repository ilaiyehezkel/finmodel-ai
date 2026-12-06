// Grades a "Try it yourself" answer against the engine's value.
//
// Accepts reasonable rounding and the usual ways people write numbers:
//   money:    "8000000", "$8,000,000", "8M", "8 million", "8.0m", "8000k"
//   percent:  "12.5%", "12.5", or "0.125"
//   multiple: "2.45x" or "2.45"
// An answer is correct when it's within 1% of the exact value, or within 5%
// AND consistent with the precision the user wrote (so "1.2M" is fine for
// 1,234,567, but "1M" is not).

const SCALE = { k: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, billion: 1e9 };

export function parseAnswer(input) {
  if (typeof input !== "string") return null;
  let s = input.trim().toLowerCase().replace(/^about\s+|^~\s*|^≈\s*/, "");
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.startsWith("-") || s.startsWith("−")) { negative = true; s = s.slice(1); }
  s = s.replace(/^\$\s*/, "").replace(/\s*(months?|mo|dollars|usd|shares|per share)$/, "");
  const m = s.match(/^(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(%|x|million|billion|mm|k|m|b)?$/);
  if (!m) return null;
  const digits = m[1].replace(/,/g, "");
  const decimals = digits.includes(".") ? digits.split(".")[1].length : 0;
  const suffix = m[2] || "";
  const scale = SCALE[suffix] || 1;
  const value = parseFloat(digits) * scale * (negative ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return { value, halfUnit: 0.5 * Math.pow(10, -decimals) * scale, isPct: suffix === "%", suffix };
}

function closeEnough(value, halfUnit, expected) {
  const diff = Math.abs(value - expected);
  const scale = Math.max(Math.abs(expected), 1e-12);
  const rel = diff / scale;
  if (rel <= 0.01 || diff <= 1e-9) return true;
  return rel <= 0.05 && diff <= halfUnit + 1e-9 * scale;
}

// unit: "money" | "price" | "pct" | "multiple" | "number" | "shares" | "months"
export function gradeAnswer(input, expected, unit) {
  const parsed = parseAnswer(input);
  if (!parsed) return { valid: false, correct: false };

  const candidates = [];
  if (unit === "pct") {
    if (parsed.isPct) {
      candidates.push({ value: parsed.value / 100, halfUnit: parsed.halfUnit / 100 });
    } else {
      // "12.5" (percentage points) or "0.125" (decimal): accept either reading.
      candidates.push({ value: parsed.value / 100, halfUnit: parsed.halfUnit / 100 });
      candidates.push({ value: parsed.value, halfUnit: parsed.halfUnit });
    }
  } else {
    if (parsed.isPct) return { valid: true, correct: false, parsed };
    candidates.push({ value: parsed.value, halfUnit: parsed.halfUnit });
  }

  const correct = candidates.some((c) => closeEnough(c.value, c.halfUnit, expected));
  return { valid: true, correct, parsed };
}
