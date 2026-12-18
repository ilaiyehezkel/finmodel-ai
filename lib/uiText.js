// Pulls the user-facing text out of a source file: string literals,
// template literal text and JSX text, with comments removed. Used by the
// writing-style test (lib/writing.test.js). Rough by design: it reads code
// as text, so it over-collects (import paths, class names) rather than
// missing prose. Callers keep only pieces that look like words.

export function stripComments(src) {
  let out = "";
  let i = 0;
  let q = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (q) {
      out += c;
      if (c === "\\") { out += n ?? ""; i += 2; continue; }
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
    // A regex literal (after an operator, bracket or keyword): skipped, so a
    // quote inside it isn't read as the start of a string.
    if (c === "/" && /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof)\s*$/.test(out.slice(-12))) {
      let j = i + 1;
      let cls = false;
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") cls = true;
        else if (src[j] === "]") cls = false;
        else if (src[j] === "/" && !cls) break;
        j++;
      }
      if (src[j] === "/") { i = j + 1; while (/[a-z]/.test(src[i] || "")) i++; out += " "; continue; }
    }
    if (c === '"' || c === "'" || c === "`") q = c;
    out += c;
    i++;
  }
  return out;
}

// [{ text, line }]
export function uiPieces(src) {
  const code = stripComments(src);
  const out = [];
  const lineAt = (idx) => code.slice(0, idx).split("\n").length;
  const str = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of code.matchAll(str)) {
    const text = m[1] === "`" ? m[2].replace(/\$\{[^}]*\}/g, " ") : m[2];
    out.push({ text, line: lineAt(m.index) });
  }
  // JSX text between tags.
  for (const m of code.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) {
    if (/[=;()]/.test(m[1]) && !/[.,!?]\s/.test(m[1])) continue;
    out.push({ text: m[1], line: lineAt(m.index) });
  }
  return out.filter((p) => /[A-Za-z]{2,}/.test(p.text));
}
