// Plain-English definitions for finance terms in Learn mode. In Learn mode
// the first mention of each term in a message gets a dotted underline that
// shows its definition on hover or tap.

export const GLOSSARY = [
  { term: "DCF", match: /\bDCF\b|discounted cash flow/i, def: "A way to value a business by forecasting its future cash and converting it into today's money." },
  { term: "EBITDA", match: /\bEBITDA\b/, def: "Earnings before interest, taxes, depreciation and amortization: a measure of operating profit from the core business." },
  { term: "EBIT", match: /\bEBIT\b/, def: "Earnings before interest and taxes: operating profit after depreciation and amortization." },
  { term: "D&A", match: /\bD&(?:amp;)?A\b|depreciation and amortization/i, def: "Depreciation and amortization: the accounting cost of equipment and other assets wearing out over time." },
  { term: "NOPAT", match: /\bNOPAT\b/, def: "Net operating profit after tax: operating profit once taxes are paid, ignoring debt." },
  { term: "CapEx", match: /\bCapEx\b|capital expenditure/i, def: "Capital expenditure: money spent on equipment, buildings and other long-lasting assets." },
  { term: "working capital", match: /\bworking capital\b|\bNWC\b/i, def: "Cash tied up running the business day to day, like unpaid customer invoices and inventory." },
  { term: "free cash flow", match: /\bfree cash flow\b|\bFCF\b/i, def: "The cash a business generates after paying its costs, taxes and investments, which could go to investors." },
  { term: "WACC", match: /\bWACC\b/, def: "Weighted average cost of capital: the yearly return investors and lenders expect, used to discount future cash." },
  { term: "discount factor", match: /\bdiscount factor\b/i, def: "The number you multiply a future amount by to get its value today." },
  { term: "present value", match: /\bpresent value\b/i, def: "What a future amount of money is worth today, after discounting." },
  { term: "terminal value", match: /\bterminal value\b/i, def: "The value of all cash flows after the forecast years, assuming steady growth forever." },
  { term: "terminal growth", match: /\bterminal growth\b/i, def: "The yearly growth rate assumed for cash flow forever after the forecast years." },
  { term: "enterprise value", match: /\benterprise value\b/i, def: "The value of the whole business, before subtracting debt or adding cash." },
  { term: "equity value", match: /\bequity value\b/i, def: "What the business is worth to its shareholders: enterprise value minus net debt." },
  { term: "net debt", match: /\bnet debt\b/i, def: "Total debt minus cash." },
  { term: "net cash", match: /\bnet cash\b/i, def: "More cash than debt: the opposite of net debt." },
  { term: "sensitivity", match: /\bsensitivity\b/i, def: "Rerunning a model with different inputs to see how much the answer changes." },
  { term: "margin", match: /\bmargins?\b/i, def: "Profit as a share of revenue." },
  { term: "LBO", match: /\bLBO\b|leveraged buyout/i, def: "Leveraged buyout: buying a company mostly with borrowed money that the company itself repays." },
  { term: "sponsor", match: /\bsponsor\b/i, def: "The investment firm that buys the company in a leveraged buyout." },
  { term: "multiple", match: /\bmultiples?\b/i, def: "A price expressed as a multiple of profit, for example 8 times EBITDA." },
  { term: "senior debt", match: /\bsenior debt\b/i, def: "Debt that gets repaid first if things go wrong, so it's cheaper." },
  { term: "sub debt", match: /\bsub(?:ordinated)? debt\b/i, def: "Subordinated debt: repaid after senior debt, so it's riskier and costs more." },
  { term: "cash sweep", match: /\bcash sweep\b|\bthe sweep\b/i, def: "Using spare cash each year to repay debt early." },
  { term: "sources and uses", match: /\bsources and uses\b/i, def: "A table showing where the money for a deal comes from and what it pays for." },
  { term: "MOIC", match: /\bMOIC\b/, def: "Multiple on invested capital: how many times the investor gets its money back." },
  { term: "IRR", match: /\bIRR\b/, def: "Internal rate of return: the yearly growth rate that turns the money invested into the money returned." },
  { term: "unit economics", match: /\bunit economics\b/i, def: "Whether a single customer is worth more than it costs to win them." },
  { term: "ARPU", match: /\bARPU\b/, def: "Average revenue per user: how much one customer pays, usually per month." },
  { term: "gross margin", match: /\bgross margins?\b/i, def: "The share of revenue left after the direct cost of delivering the product." },
  { term: "gross profit", match: /\bgross profit\b/i, def: "Revenue minus the direct cost of delivering the product." },
  { term: "churn", match: /\bchurn\b/i, def: "The share of customers who cancel in a given period." },
  { term: "LTV", match: /\bLTV\b|lifetime value/i, def: "Lifetime value: the total gross profit a customer brings in before they leave." },
  { term: "CAC", match: /\bCAC\b/, def: "Customer acquisition cost: everything spent to win one new customer." },
  { term: "payback", match: /\bpayback\b/i, def: "How long it takes a customer's gross profit to cover what it cost to win them." },
  { term: "cohort", match: /\bcohorts?\b/i, def: "A group of customers who started at the same time, tracked together." },
  { term: "discount rate", match: /\bdiscount rate\b/i, def: "The rate used to convert future money into today's value." },
  { term: "cap table", match: /\bcap table\b|capitalization table/i, def: "A table of who owns what share of a company." },
  { term: "pre-money", match: /\bpre-money\b/i, def: "What the company is worth just before new investment arrives." },
  { term: "post-money", match: /\bpost-money\b/i, def: "What the company is worth just after the new investment: pre-money plus the investment." },
  { term: "price per share", match: /\bprice per share\b/i, def: "What an investor pays for one share in a funding round." },
  { term: "option pool", match: /\boption pool\b/i, def: "Shares set aside to give employees as stock options." },
  { term: "option pool shuffle", match: /\boption pool shuffle\b/i, def: "Adding option pool shares before a round so existing owners, not new investors, absorb the dilution." },
  { term: "dilution", match: /\bdilution\b|\bdiluted\b/i, def: "When new shares are issued, each existing owner's percentage goes down." },
  { term: "SAFE", match: /\bSAFEs?\b/, def: "Simple agreement for future equity: an early investment that turns into shares at the next priced round." },
  { term: "valuation cap", match: /\bvaluation cap\b/i, def: "The maximum valuation at which a SAFE converts, protecting early investors." },
  { term: "liquidation preference", match: /\bliquidation preference\b/i, def: "Investors' right to get their money back before other shareholders when the company is sold." },
];

const escapeAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Wraps the first mention of each glossary term in `html` (already
// formatted message HTML). Only text between tags is touched, never tag
// names or attributes. Longer terms win over shorter ones they contain
// (e.g. "terminal value" before "value", "gross margin" before "margin").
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
