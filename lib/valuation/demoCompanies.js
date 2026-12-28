// The public demo (/demo): its three companies and three sections. The
// addresses are /demo, /demo/costco, /demo/costco/moat. Anything else is a
// 404: nothing is ever looked up (app/demo).

// `owed`: what the dividend taken out of cash is, when the filings name it.
export const DEMO_COMPANIES = [
  { slug: "mastercard", ticker: "MA", name: "Mastercard" },
  { slug: "costco", ticker: "COST", name: "Costco", owed: "special dividend" },
  { slug: "microsoft", ticker: "MSFT", name: "Microsoft" },
];

export const DEMO_SECTIONS = [
  { slug: "dcf", label: "DCF" },
  { slug: "moat", label: "Moat" },
  { slug: "management", label: "Management" },
];

export const demoHref = (company, section) => `/demo/${company}/${section}`;

// Every address the demo has, for generateStaticParams.
export const DEMO_PATHS = [
  [],
  ...DEMO_COMPANIES.map((c) => [c.slug]),
  ...DEMO_COMPANIES.flatMap((c) => DEMO_SECTIONS.map((s) => [c.slug, s.slug])),
];

// { company, section } for an address, or null when there's no such page.
export function demoView(parts = []) {
  const [c = DEMO_COMPANIES[0].slug, s = DEMO_SECTIONS[0].slug, ...rest] = parts;
  const company = DEMO_COMPANIES.find((x) => x.slug === c);
  const section = DEMO_SECTIONS.find((x) => x.slug === s);
  return company && section && !rest.length ? { company, section } : null;
}
