// Writing rules for user-facing text (docs/writing-style.md). Used by the
// style test over the app's text, and to check sentences the AI writes
// before they are shown.

// Words that make text sound machine-written. Built from parts so this file
// passes its own scan.
const FILLER_PARTS = [["addition", "ally"], ["cruc", "ial"], ["rob", "ust"], ["lever", "age"], ["del", "ve"], ["land", "scape"], ["comprehen", "sive"], ["seam", "less"]];
export const FILLER_WORDS = new RegExp(`\\b(${FILLER_PARTS.map((p) => p.join("")).join("|")})\\w*\\b`, "i");

// The long dash. Written as a code so this file passes its own scan.
export const EM_DASH = new RegExp("\\u2014");

// "not X but Y" constructions.
export const NOT_BUT = /\bnot\s+(?:just\s+|only\s+|merely\s+)?[^.,;:!?]{1,40}?,?\s+but\s+(?:also\s+|rather\s+)?/i;

// The first problem found in a piece of text, or null.
export function styleProblem(text) {
  const t = String(text ?? "");
  if (EM_DASH.test(t)) return "em dash";
  const f = t.match(FILLER_WORDS);
  if (f) return `filler word "${f[0]}"`;
  if (NOT_BUT.test(t)) return "not X but Y";
  return null;
}
