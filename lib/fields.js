// Model panel inputs are edited as strings. While a field is empty (or not
// yet a number, e.g. "-" or "."), the model should keep using that field's
// last valid value instead of treating it as 0. When the user leaves the
// field, the last valid value is shown again.

function isNumericString(s) {
  return typeof s === "string" && s.trim() !== "" && Number.isFinite(Number(s));
}

// Is `value` unusable, given the field's last valid value `prev`?
//   • empty is always unusable
//   • for numeric fields (prev is a number), non-numbers are unusable
//   • for text fields (e.g. names), any non-empty text is fine
function isUnusable(value, prev) {
  if (typeof value !== "string") return false;
  if (value.trim() === "") return true;
  return isNumericString(prev) && !isNumericString(value);
}

// Returns `fields` with every unusable leaf replaced by its value in
// `lastValid` (matched by key / array index). Leaves with no previous value
// are kept as they are. The result only contains usable values, so it can
// be used as the next `lastValid`.
export function resolveFields(fields, lastValid) {
  if (Array.isArray(fields)) {
    return fields.map((item, i) => resolveFields(item, Array.isArray(lastValid) ? lastValid[i] : undefined));
  }
  if (fields && typeof fields === "object") {
    const out = {};
    for (const key of Object.keys(fields)) {
      // JSON from the browser or the AI can carry "__proto__": never copy it.
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      out[key] = resolveFields(fields[key], lastValid && typeof lastValid === "object" ? lastValid[key] : undefined);
    }
    return out;
  }
  if (isUnusable(fields, lastValid) && typeof lastValid === "string" && lastValid.trim() !== "") {
    return lastValid;
  }
  return fields;
}

export function sameFields(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
