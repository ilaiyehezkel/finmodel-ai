// Plain-English definitions for finance terms, each with a short example.
// In Learn mode the first mention of each term in a message gets a dotted
// underline that shows its definition on hover or tap; the valuation pages
// show the same definitions through <Term> (app/valuation/components/report).

// Each entry: a plain definition, then a short example. Written for a
// reader who has never invested (docs/writing-style.md).
const E = (term, match, def, example) => ({ term, match, def: `${def} Example: ${example}` });

export const GLOSSARY = [
  E("DCF", /\bDCF\b|discounted cash flow/i, "A way to value a business: guess the cash it will make in future years, then work out what that future cash is worth today.", "if a shop will make $100 a year for 10 years, a DCF asks what all that is worth to you right now."),
  E("EBITDA", /\bEBITDA\b/, "A company's profit before paying interest and tax, and before counting the wear on its equipment. It shows what the business itself earns.", "a bakery sells $500,000 of bread and spends $400,000 running the shop, so its EBITDA is $100,000."),
  E("EBIT", /\bEBIT\b/, "Profit before interest and tax, after counting the wear on equipment. Also called operating profit.", "EBITDA of $100,000 minus $20,000 of wear on the ovens leaves EBIT of $80,000."),
  E("D&A", /\bD&(?:amp;)?A\b|depreciation and amortization/i, "Depreciation and amortization: the cost of equipment and other things a company bought, spread over the years they're used.", "a $50,000 oven that lasts 10 years counts as $5,000 of cost each year."),
  E("NOPAT", /\bNOPAT\b/, "Operating profit after tax, as if the company had no debt. It shows what the business earns on its own.", "operating profit of $100 with a 20% tax rate gives NOPAT of $80."),
  E("CapEx", /\bCapEx\b|capital expenditure/i, "Money spent on things that last for years, like machines, buildings and computers.", "a delivery company buying 10 new trucks is capex."),
  E("working capital", /\bworking capital\b|\bNWC\b/i, "Cash tied up in running the business day to day, such as stock on the shelves and bills customers haven't paid yet.", "a toy shop that buys its Christmas stock in October has a lot of cash tied up until December."),
  E("free cash flow", /\bfree cash flow\b|\bFCF\b/i, "The cash left over after a company pays for running the business and for new equipment. It could go to owners or pay down debt.", "a company takes in $1,000 of cash, spends $700 running things and $200 on machines, so its free cash flow is $100."),
  E("WACC", /\bWACC\b/, "Weighted average cost of capital: the yearly return that a company's lenders and shareholders expect, taken together. It's used to work out what future cash is worth today.", "if lenders want 5% and shareholders want 10%, and each put in half the money, the WACC is about 7.5%."),
  E("cost of capital", /\bcost of capital\b/i, "What a company's money costs it each year: the return its lenders and shareholders expect. A business earning less than this isn't really making its owners richer.", "if money costs 8% a year and the business earns 12% on it, it's earning 4 points more than its money costs."),
  E("cost of equity", /\bcost of equity\b/i, "The yearly return shareholders expect for owning a company's shares, given the risk.", "if shareholders could get about 9% a year elsewhere for similar risk, the cost of equity is about 9%."),
  E("return on capital", /\breturn on (?:invested )?capital\b|\bROIC\b/i, "The profit a company makes each year on all the money put into it, by shareholders and lenders.", "a business that runs on $1,000 of money and earns $150 a year has a 15% return on capital."),
  E("return on equity", /\breturn on equity\b|\bROE\b/, "The profit a company makes each year on its shareholders' money.", "a bank with $100 of shareholders' money that earns $12 a year has a 12% return on equity."),
  E("invested capital", /\binvested capital\b/i, "All the money tied up in running a business: shareholders' money plus debt, minus spare cash.", "$600 from shareholders plus $500 of loans, minus $100 of spare cash, is $1,000 of invested capital."),
  E("goodwill", /\bgoodwill\b/i, "The extra a company paid when it bought another business, above the value of that business's things (buildings, cash, equipment). It shows up as an asset after the purchase.", "paying $10 million for a company whose things are worth $6 million adds $4 million of goodwill."),
  E("discount factor", /\bdiscount factor\b/i, "The number you multiply a future amount by to get what it's worth today.", "with a discount factor of 0.9, $100 next year is worth $90 today."),
  E("present value", /\bpresent value\b/i, "What money you'll get in the future is worth today. Money later is worth less than money now, because money now can earn interest.", "$110 a year from now is worth about $100 today if you could earn 10% a year."),
  E("terminal value", /\bterminal value\b/i, "The value of all the cash a company makes after the years you forecast one by one, assuming it then grows at a steady rate forever.", "you forecast 10 years in detail; the terminal value covers year 11 onwards."),
  E("terminal growth", /\bterminal growth\b/i, "The steady yearly growth you assume for a company's cash forever after the forecast years. It's usually small, close to how fast the economy grows.", "a terminal growth of 2.5% means the cash grows 2.5% a year from then on."),
  E("enterprise value", /\benterprise value\b|\bEV\b(?!\s*\/)/i, "The value of the whole business, as if you bought all the shares and took on all the debt, minus its cash.", "shares worth $900, plus $200 of debt, minus $100 of cash, is an enterprise value of $1,000."),
  E("equity value", /\bequity value\b/i, "What a business is worth to its shareholders: the whole business's value minus its debt, plus its cash.", "an enterprise value of $1,000 minus $100 of net debt leaves $900 for shareholders."),
  E("net debt", /\bnet debt\b/i, "Debt minus cash. It's what a company would still owe if it used all its cash to pay down debt.", "$500 of loans and $200 of cash is $300 of net debt."),
  E("net cash", /\bnet cash\b/i, "More cash than debt. It's the opposite of net debt.", "$500 of cash and $200 of loans is $300 of net cash."),
  E("P/E", /\bP\/E\b|price[- ]to[- ]earnings/i, "Price to earnings: the share price divided by one year's profit per share. It says how many years of today's profit you pay for.", "a $100 share with $5 of profit per share has a P/E of 20."),
  E("EV/EBITDA", /\bEV\s*\/\s*EBITDA\b/i, "The value of the whole business (debt included) divided by a year's EBITDA. Like P/E, but it counts debt too.", "a business worth $1,000 with EBITDA of $100 trades at 10 times EBITDA."),
  E("dividend yield", /\bdividend yield\b/i, "The cash a company paid its shareholders over the last year, as a share of the share price.", "a $100 share that paid $3 of dividends has a 3% dividend yield."),
  E("free cash flow yield", /\bfree cash flow yield\b|\bFCF yield\b/i, "A year's free cash flow divided by what the whole company is worth on the market.", "a company worth $1,000 that made $50 of free cash flow has a 5% free cash flow yield."),
  E("buyback", /\bbuybacks?\b|share repurchases?/i, "When a company buys its own shares from the market. Fewer shares are left, so each one owns a bigger slice.", "a company with 100 shares buys back 10; each of the 90 left now owns 1/90 instead of 1/100."),
  E("moat", /\bmoats?\b/i, "A lasting advantage that keeps rivals from taking a company's customers or profits, like a moat around a castle.", "people pay more for Coca-Cola than for a store-brand cola that tastes about the same."),
  E("10-K", /\b10-K\b/, "The yearly report US public companies must file with the SEC. It describes the business, its risks and its full financial statements.", "Coca-Cola's 10-K for 2025 was filed in February 2026."),
  E("10-Q", /\b10-Q\b/, "The report US public companies file for each of the first three quarters of their year. It's shorter than the yearly 10-K.", "a company files three 10-Qs and one 10-K each year."),
  E("SEC", /\bSEC\b/, "The Securities and Exchange Commission, the US government agency that oversees stock markets and collects company reports.", "every US public company files its yearly report with the SEC."),
  E("guidance", /\bguidance\b/i, "A company's own forecast of its future results, shared with investors.", "a company says it expects sales to grow 5% to 7% next year."),
  E("percentile", /\bpercentile\b/i, "Where a number ranks in a group, from 0 to 100. The 75th percentile is higher than three quarters of the group.", "if a company's margin is at the 90th percentile, only 1 in 10 similar companies has a higher one."),
  E("basis points", /\bbasis points?\b|\bbps\b/i, "Hundredths of a percentage point. 100 basis points is 1 percentage point.", "a rate going from 5.00% to 5.25% rose 25 basis points."),
  E("GAAP", /\bnon-GAAP\b|\bGAAP\b/, "The official US accounting rules. Non-GAAP figures are a company's own adjusted versions, which often leave some costs out.", "a company might report GAAP profit of $80 and non-GAAP profit of $100 after leaving out a one-time cost."),
  E("sensitivity", /\bsensitivity\b/i, "Running a model again with different inputs to see how much the answer changes.", "trying growth of 3%, 5% and 7% to see how the value moves."),
  E("margin", /\bmargins?\b/i, "The share of each dollar of sales left over as profit.", "a shop that sells $100 of goods and keeps $20 of profit has a 20% margin."),
  E("operating margin", /\boperating margins?\b/i, "The share of each dollar of sales left after all the costs of running the business, before interest and tax.", "sales of $100 and running costs of $75 give a 25% operating margin."),
  E("LBO", /\bLBO\b|leveraged buyout/i, "Leveraged buyout: buying a company mostly with borrowed money, which the company then pays back from its own profits.", "a firm buys a company for $100, pays $40 itself and borrows $60."),
  E("sponsor", /\bsponsor\b/i, "The investment firm that buys a company in a leveraged buyout.", "a private equity firm that buys a chain of gyms is the sponsor."),
  E("multiple", /\bmultiples?\b/i, "A price written as a number of times some yearly figure, such as profit.", "paying $800 for a business that earns $100 a year is paying 8 times profit."),
  E("senior debt", /\bsenior debt\b/i, "Debt that gets paid back first if things go wrong, so lenders charge less for it.", "a bank loan that must be repaid before any other lender."),
  E("sub debt", /\bsub(?:ordinated)? debt\b/i, "Subordinated debt: paid back only after senior debt, so it's riskier and costs more.", "a bond that pays 10% because it's second in line."),
  E("cash sweep", /\bcash sweep\b|\bthe sweep\b/i, "Using spare cash each year to pay debt back early.", "a company with $30 of spare cash uses all of it to pay down its loan."),
  E("sources and uses", /\bsources and uses\b/i, "A table that shows where the money for a deal comes from and what it pays for.", "sources: $60 of loans and $40 from the buyer; uses: $95 for the company and $5 of fees."),
  E("MOIC", /\bMOIC\b/, "Multiple on invested capital: how many times over an investor gets its money back.", "putting in $40 and getting back $120 is a MOIC of 3 times."),
  E("IRR", /\bIRR\b/, "Internal rate of return: the yearly growth rate that turns the money put in into the money taken out.", "$100 that becomes $200 in 5 years is an IRR of about 15% a year."),
  E("unit economics", /\bunit economics\b/i, "Whether one customer brings in more money than it cost to win them.", "if a new customer costs $50 to win and brings $200 of profit, the unit economics work."),
  E("ARPU", /\bARPU\b/, "Average revenue per user: how much one customer pays, usually per month.", "a music app with 1,000 users paying $10,000 a month has an ARPU of $10."),
  E("gross margin", /\bgross margins?\b/i, "The share of each dollar of sales left after the direct cost of making or delivering the product.", "a T-shirt sells for $20 and costs $8 to make, so the gross margin is 60%."),
  E("gross profit", /\bgross profit\b/i, "Sales minus the direct cost of making or delivering the product.", "selling a $20 T-shirt that cost $8 to make leaves $12 of gross profit."),
  E("churn", /\bchurn\b/i, "The share of customers who cancel in a given period.", "if 5 out of 100 subscribers cancel this month, monthly churn is 5%."),
  E("LTV", /\bLTV\b|lifetime value/i, "Lifetime value: all the gross profit one customer brings in before they leave.", "a customer who pays $10 of profit a month for 20 months has an LTV of $200."),
  E("CAC", /\bCAC\b/, "Customer acquisition cost: everything spent to win one new customer.", "spending $1,000 on ads to win 20 customers is a CAC of $50."),
  E("payback", /\bpayback\b/i, "How long a customer's gross profit takes to cover what it cost to win them.", "a $50 customer who brings $10 of profit a month pays back in 5 months."),
  E("cohort", /\bcohorts?\b/i, "A group of customers who started at the same time, tracked together.", "everyone who signed up in January is the January cohort."),
  E("discount rate", /\bdiscount rate\b/i, "The yearly rate used to work out what future money is worth today. A higher rate makes future money worth less now.", "at a 10% discount rate, $110 next year is worth $100 today."),
  E("cap table", /\bcap table\b|capitalization table/i, "A table of who owns how much of a company.", "founders 60%, investors 30%, employees 10%."),
  E("pre-money", /\bpre-money\b/i, "What a company is worth just before new investors put money in.", "a startup valued at $8 million before a $2 million investment has a pre-money value of $8 million."),
  E("post-money", /\bpost-money\b/i, "What a company is worth just after new money comes in: the pre-money value plus the new money.", "$8 million pre-money plus $2 million invested is $10 million post-money."),
  E("price per share", /\bprice per share\b/i, "What an investor pays for one share in a funding round.", "$2 million for 1 million shares is $2 a share."),
  E("option pool", /\boption pool\b/i, "Shares set aside to give to employees later as stock options.", "a startup sets aside 10% of its shares to attract engineers."),
  E("option pool shuffle", /\boption pool shuffle\b/i, "Adding to the option pool before a funding round, so the people who already own shares, and not the new investors, give up the extra slice.", "the new investor asks for a bigger pool before investing, so the founders' share shrinks instead of theirs."),
  E("dilution", /\bdilution\b|\bdiluted\b/i, "When a company issues new shares, each existing owner's slice gets smaller.", "you own 10 of 100 shares (10%); the company issues 25 more, and now you own 10 of 125 (8%)."),
  E("SAFE", /\bSAFEs?\b/, "Simple agreement for future equity: an early investment that turns into shares at the next funding round where shares get a price.", "an investor puts in $100,000 now and gets shares later, when the startup raises its first priced round."),
  E("valuation cap", /\bvaluation cap\b/i, "The highest company value at which a SAFE turns into shares. It protects early investors if the company's value jumps.", "with a $5 million cap, the SAFE converts as if the company were worth $5 million, even if the round values it at $20 million."),
  E("liquidation preference", /\bliquidation preference\b/i, "Investors' right to get their money back before other shareholders when the company is sold.", "an investor who put in $2 million gets the first $2 million of the sale price."),
];

const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Wraps the first mention of each glossary term in `html` (already
// formatted message HTML). Only text between tags is touched, never tag
// names or attributes. Longer terms win over shorter ones they contain
// (e.g. "terminal value" before "value", "gross margin" before "margin").
export const glossaryEntry = (term) => GLOSSARY.find((g) => g.term.toLowerCase() === String(term).toLowerCase()) || null;

// Splits plain text into pieces, marking the first mention of each glossary
// term (longest terms first, no overlaps). Terms already in \`used\` are
// skipped and new ones are added, so a page can mark each term only once.
// Returns [{ text, entry? }].
// Each term is marked in the first block that uses it. The block claims the
// term in `used` with its own text, so rendering the same block again (React
// renders every component twice in development) marks it the same way
// instead of finding the term taken: changing `used` without that made the
// browser's text differ from the server's (the Moat page's hydration error).
const claimKey = (term, owner) => `${term}\u0000${owner}`;
export function glossSegments(text, used = new Set()) {
  const s = String(text ?? "");
  const taken = [];
  for (const entry of [...GLOSSARY].sort((a, b) => b.term.length - a.term.length)) {
    if (used.has(entry.term) && !used.has(claimKey(entry.term, s))) continue;
    const re = new RegExp(entry.match.source, entry.match.flags.replace("g", "") + "g");
    for (const m of s.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (taken.some((t) => start < t.end && end > t.start)) continue;
      taken.push({ start, end, entry });
      used.add(entry.term);
      used.add(claimKey(entry.term, s));
      break;
    }
  }
  taken.sort((x, y) => x.start - y.start);
  const out = [];
  let pos = 0;
  for (const t of taken) {
    if (t.start > pos) out.push({ text: s.slice(pos, t.start) });
    out.push({ text: s.slice(t.start, t.end), entry: t.entry });
    pos = t.end;
  }
  if (pos < s.length) out.push({ text: s.slice(pos) });
  return out;
}

export function annotateGlossary(html) {
  const entries = [...GLOSSARY].sort((a, b) => b.term.length - a.term.length);
  const used = new Set();
  const parts = String(html).split(/(<[^>]+>)/);

  return parts.map((part) => {
    if (!part || part.startsWith("<")) return part;

    // Find non-overlapping matches, longest terms first.
    const taken = [];
    for (const entry of entries) {
      if (used.has(entry.term)) continue;
      const re = new RegExp(entry.match.source, entry.match.flags.replace("g", "") + "g");
      for (const m of part.matchAll(re)) {
        const start = m.index;
        const end = start + m[0].length;
        if (taken.some((t) => start < t.end && end > t.start)) continue;
        taken.push({ start, end, text: m[0], entry });
        used.add(entry.term);
        break;
      }
    }
    if (!taken.length) return part;
    taken.sort((x, y) => x.start - y.start);
    let out = "";
    let pos = 0;
    for (const t of taken) {
      out += part.slice(pos, t.start);
      out += `<span class="gloss" tabindex="0" data-def="${escapeAttr(t.entry.def)}">${t.text}</span>`;
      pos = t.end;
    }
    return out + part.slice(pos);
  }).join("");
}
