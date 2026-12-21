import { glossaryEntry, glossSegments } from "../../../../lib/glossary";

// A finance word with its plain glossary definition on hover, focus or tap
// (the same dotted underline as Learn mode). <Term id="P/E">P/E</Term>
export default function Term({ id, children }) {
  const g = glossaryEntry(id);
  if (!g) return <>{children}</>;
  return <span className="gloss" tabIndex={0} data-def={g.def}>{children}</span>;
}

// Plain text with the first mention of each glossary term underlined.
// Pass one \`used\` Set (made fresh in the page's render) to several blocks
// so each term is marked only the first time it appears on the page.
// Always one inline wrapper: a bare list of spans would become separate
// flex/grid items under a flex parent and break the sentence apart.
export function Glossed({ text, used }) {
  return (
    <span className="glossed">
      {glossSegments(text, used).map((p, i) => p.entry
        ? <span key={i} className="gloss" tabIndex={0} data-def={p.entry.def}>{p.text}</span>
        : p.text)}
    </span>
  );
}
