import { glossaryEntry } from "../../../../lib/glossary";

// A finance word with its plain glossary definition on hover, focus or tap
// (the same dotted underline as Learn mode). <Term id="P/E">P/E</Term>
export default function Term({ id, children }) {
  const g = glossaryEntry(id);
  if (!g) return <>{children}</>;
  return <span className="gloss" tabIndex={0} data-def={g.def}>{children}</span>;
}
