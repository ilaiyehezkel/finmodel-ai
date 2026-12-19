// The five kinds of durable competitive advantage, in plain English, for
// someone who has never heard of them. Shown on the Moat page; also given
// to the AI that collects evidence from filings. Text describes what to look
// for; it never says whether a company has an advantage.

export const MOAT_NOTE = "FinModel collects evidence from the company's own numbers and its yearly report (the 10-K). It doesn't decide whether the company has a moat, a lasting advantage over rivals. That call is yours.";

export const MOAT_TYPES = [
  {
    id: "network",
    name: "Network effects",
    plain: "The product gets more useful as more people use it. Each new user makes it more valuable for everyone else, so a newcomer starting from zero users has a hard time catching up.",
    example: "Visa: shops accept Visa because billions of people carry the cards, and people carry the cards because almost every shop accepts them.",
    numbers: "Often high and rising margins as the network grows, because each new user costs little to serve. Return on capital tends to stay well above the cost of capital.",
    forLooks: "growing numbers of users, merchants, partners or transactions on both sides of a platform; statements that more users bring more value",
    signals: "market share or share of trading in a product; liquidity (deep, the most liquid, where buyers and sellers meet); open interest or volume share; number of users, members, participants or traders and their growth; record trading volume in its own markets; being the largest or leading marketplace or network for something; a benchmark product that others price from",
    againstLooks: "rival networks gaining users, regulation that forces open access or caps fees, users who easily use several networks at once",
  },
  {
    id: "switching",
    name: "Switching costs",
    plain: "Moving to a competitor is costly, slow or risky for the customer, even if the rival is a bit cheaper. Customers stay, and the company can raise prices modestly without losing many of them.",
    example: "Microsoft: a company built around Windows, Office and Azure would have to retrain staff, move data and rewrite systems to leave.",
    numbers: "Steady or rising gross margins, recurring revenue, high renewal or retention rates, and returns on capital that hold up through downturns.",
    forLooks: "retention or renewal rates, multi-year contracts, recurring or subscription revenue, products built into customers' systems or workflows, installed base",
    signals: "multi-year or automatically renewing contracts; renewal or retention rates; software or systems built into customers' daily operations or workflows; \"mission critical\" tools; long or costly implementation or conversion; high cost or risk to change providers; the share of an industry's loans, accounts or records that run on its system",
    againstLooks: "customers leaving or cutting spending, short contracts, easy data portability, competitors offering free migration, pricing pressure at renewal",
  },
  {
    id: "intangible",
    name: "Intangible assets: brands, patents, licenses",
    plain: "Something competitors can't copy: a brand people trust and pay more for, a patent that blocks rivals, or a government license that limits who can compete.",
    example: "Coca-Cola: people pay more for the brand than for a store-brand cola that tastes much the same.",
    numbers: "Gross margins above the industry's, holding up when costs rise (pricing power), and high returns on capital without heavy spending.",
    forLooks: "brand strength and pricing, patents and when they expire, exclusive licenses or approvals, trademarks, regulatory permits few others hold",
    signals: "named brands and how widely they are used, recognized or licensed; benchmark indexes the company owns or licenses (the S&P 500); patents with their expiry dates; exclusive licenses (for example to an index); registrations, approvals or licenses that few firms hold and that limit who can compete (a credit rating agency registered as an NRSRO, a designated contract market)",
    againstLooks: "patents expiring, generic or biosimilar competition, store brands, licenses that can be revoked or opened to others, brand damage",
  },
  {
    id: "cost",
    name: "Cost advantage",
    plain: "The company can make or deliver its product more cheaply than rivals, through a better process, a better location, unique resources or sheer purchasing power, and so can charge less and still earn a good return.",
    example: "Costco: its huge volumes and very lean operations let it charge members low prices that smaller stores can't match profitably.",
    numbers: "Margins can be thin, but return on capital stays high because the assets work hard. Look for steady margins next to fast-turning, efficient use of capital.",
    forLooks: "lower costs than competitors, purchasing power, scale in buying or production, efficient processes, unique access to cheap inputs",
    signals: "lower unit costs than rivals; buying in bulk at better prices; unique access to resources, reserves or locations; a cheaper process rivals don't have",
    againstLooks: "rivals with similar or lower costs, rising input costs the company can't pass on, price wars, competitors copying the process",
  },
  {
    id: "scale",
    name: "Efficient scale",
    plain: "A market that's only big enough for one or a few companies. A newcomer would have to spend heavily and would push returns down for everyone, so few try.",
    example: "A railroad: once a line connects two cities, building a second one next to it rarely pays off.",
    numbers: "Steady, predictable returns on capital above its cost, steady margins, and heavy capital spending that newcomers would have to match.",
    forLooks: "networks of routes, pipelines, sites or infrastructure that would be costly to duplicate; few competitors in a market; long-lived assets with right of way or permits",
    signals: "markets that only support one or a few players; a market served by only a few licensed or registered firms (credit ratings, for example); physical networks such as rail lines, pipelines or towers; regulated or exclusive territories; being the only provider somewhere",
    againstLooks: "new entrants or substitutes (trucks for rail, for example), regulation of rates, declining volumes, overcapacity",
  },
];

export const MOAT_TYPE_IDS = MOAT_TYPES.map((t) => t.id);
export const moatType = (id) => MOAT_TYPES.find((t) => t.id === id) || null;

export const SECTIONS = { business: "Business", risk: "Risk Factors", mdna: "MD&A" };

export const NO_EVIDENCE = "Nothing in the filings points to this.";

// Why banks and insurers are measured on equity.
export const FINANCIAL_NOTE = "For banks and insurers, borrowed money is the raw material of the business (deposits, policyholder funds), not just a way to fund it. So this page uses return on equity against the cost of equity instead of return on invested capital.";
