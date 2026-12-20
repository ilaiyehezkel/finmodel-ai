// Method names, one-line summaries and beginner explanations.
//
// Edit the text here: the methods screen and the explanation pages read it
// directly. Each explanation has three sections (what it is, why it helps,
// cons). Write for someone who has never heard of valuation: define every
// term the first time it appears, and never use words that sound like a
// recommendation (tests check for them).

export const METHODS = [
  {
    id: "dcf",
    name: "DCF",
    fullName: "Discounted cash flow (DCF)",
    summary: "Estimates value from the cash the company may produce in the future, converted into today's money.",
    usesAI: true,
    explanation: {
      whatItIs: [
        "Imagine a lemonade stand that you expect to bring in $100 of spare cash every year. A discounted cash flow, or DCF, asks: how much is all that future cash worth to you today?",
        "Cash flow means the money a business actually has left over after paying its bills and investing in itself (new juicers, a bigger table). Discounting means shrinking future money to today's value, because $100 next year is worth less than $100 in your hand now: you could have saved or invested it in the meantime.",
        "The method projects the company's cash flow for the next five years, adds an estimate of everything after that (called the terminal value), discounts it all back to today, and divides by the number of shares. One share is one small slice of ownership in the company.",
        "For a company whose revenue grew more than 8% a year over the last five years, the projection runs ten years instead, so its growth can slow gradually: first toward the typical growth of its industry, then to the long-term rate.",
        "The default discount rate comes from Aswath Damodaran's free industry data (NYU Stern, January 2026): the average for the company's industry, adjusted for how much the company itself has borrowed. Its source is linked next to the rate.",
        "Spending on equipment (capex) starts at the company's average share of sales over its last three years. In a ten-year projection it then eases toward depreciation (the yearly wear on what it owns), because spending settles once growth slows. After the forecast years, growing a little each year still takes some reinvestment: growth divided by the company's return on capital (capped at 25%), taken out of its after-tax operating profit.",
        "Working capital (stock on the shelves, bills customers haven't paid yet, minus bills the company hasn't paid yet) uses the company's own history: how much it grew for each extra dollar of sales over the last three to five years. For some businesses, such as warehouse clubs paid by members before they pay suppliers, it is negative: growing frees up cash.",
        "Pay in shares (stock-based compensation) is treated as a real cost. It is already subtracted in the profit margin and is not added back, because shares given to employees reduce what each existing share owns just as cash pay would reduce the cash.",
      ],
      whyItHelps: [
        "It focuses on the business itself rather than on what other people happen to pay for similar companies.",
        "It makes you write down your assumptions (how fast sales grow, how profitable the business is), so you can see exactly what you are betting on and change any of them.",
      ],
      cons: [
        "Small changes to the assumptions can move the answer a lot. The discount rate (how much less future money is worth) and the terminal value matter most.",
        "Nobody knows the future. Five-year forecasts are guesses, and the result is only as good as those guesses.",
        "It works poorly for companies with unpredictable or negative cash flow, such as young companies or banks.",
      ],
    },
  },
  {
    id: "reverse-dcf",
    name: "Reverse DCF",
    fullName: "Reverse discounted cash flow",
    summary: "Works backward from today's price to show how fast the company would need to grow to justify it.",
    usesAI: true,
    explanation: {
      whatItIs: [
        "A regular DCF starts with guesses about the future and works out a value. A reverse DCF does the opposite: it starts with today's share price and asks what growth would make that price add up.",
        "Think of someone paying $50,000 for your lemonade stand. You can work out how many cups a year it would need to serve for that price to make sense. The reverse DCF does the same with a company's sales growth.",
        "Revenue means the total money a company takes in from customers before any costs. The result is one number: the yearly revenue growth over the next ten years that the current price seems to assume.",
      ],
      whyItHelps: [
        "Instead of guessing the future yourself, you can judge whether the growth already built into the price seems easy, hard or unrealistic.",
        "Comparing that growth with the company's own history and with similar companies gives a quick reality check.",
      ],
      cons: [
        "It still depends on the other assumptions, such as profit margins and the discount rate. Change those and the required growth changes too.",
        "Growth is rarely steady year after year, while this method assumes one constant rate for simplicity.",
      ],
    },
  },
  {
    id: "pe",
    name: "Trailing P/E",
    fullName: "Trailing price-to-earnings (P/E)",
    summary: "Compares the price to the last twelve months of profit, using what similar companies trade at.",
    usesAI: false,
    explanation: {
      whatItIs: [
        "Earnings means profit: what a company keeps after paying all its costs, interest and taxes. The price-to-earnings ratio, or P/E, is the share price divided by the profit per share. Trailing means it uses the last twelve months of actual results.",
        "If a lemonade stand made $1,000 profit last year and someone paid $15,000 for it, it changed hands at 15 times earnings, a P/E of 15.",
        "This method looks at the P/Es of similar companies (its peers), takes a typical low, middle and high P/E, and applies them to this company's profit to estimate a range for its share price.",
      ],
      whyItHelps: [
        "It is quick, widely used, and based on real reported profit rather than forecasts.",
        "It shows what the market is paying for similar businesses right now.",
      ],
      cons: [
        "It can't be used when a company has no profit or a loss.",
        "One-time events, such as a large lawsuit cost or a one-off gain on the sale of a building, can make last year's profit unusually high or low, which distorts the P/E.",
        "If the whole group of peers is priced high or low, the estimate inherits that.",
      ],
    },
  },
  {
    id: "forward-pe",
    name: "Model Forward P/E",
    fullName: "Model forward price-to-earnings",
    summary: "Like P/E, but using FinModel's own projection of next year's profit instead of last year's.",
    usesAI: true,
    explanation: {
      whatItIs: [
        "A forward P/E divides the share price by next year's expected profit per share instead of last year's actual profit.",
        "Here, next year's profit comes from FinModel's own projection: the first year of the DCF model, after interest and taxes. It is not a forecast from professional analysts.",
        "As with the trailing P/E, typical low, middle and high P/Es from similar companies are applied to that projected profit to estimate a range.",
      ],
      whyItHelps: [
        "Prices tend to reflect what people expect next, so looking one year ahead can be more relevant than last year's results.",
        "It can smooth over a past year that was unusual.",
      ],
      cons: [
        "Next year's profit is a projection, which can be wrong.",
        "It inherits every assumption from the DCF projection behind it.",
        "Peer P/Es are based on past profit, so mixing them with a forecast is an approximation.",
      ],
    },
  },
  {
    id: "ev-ebitda",
    name: "EV/EBITDA",
    fullName: "Enterprise value to EBITDA",
    summary: "Compares the whole business, including its debt, to its operating profit, using similar companies.",
    usesAI: false,
    explanation: {
      whatItIs: [
        "Think of a house with a mortgage. The house's full value is what the owner's share is worth plus the mortgage still owed. Enterprise value, or EV, is the same idea for a company: the value of its shares plus its debt, minus the cash it holds and investments it could quickly turn into cash.",
        "EBITDA is profit from the main business before interest, taxes and two accounting costs for wear and tear on equipment and other assets (depreciation and amortization). It is a rough measure of how much the core business earns.",
        "This method takes the typical EV/EBITDA of similar companies, applies it to this company's EBITDA, then subtracts debt and adds back cash to get to the value of the shares.",
      ],
      whyItHelps: [
        "Because it includes debt, it compares companies fairly even when some borrow a lot and others borrow little, just as two identical houses are worth the same even if one has a bigger mortgage.",
        "It ignores differences in tax and accounting choices, which makes peers easier to compare.",
      ],
      cons: [
        "EBITDA leaves out real costs, like replacing equipment, so it can make capital-heavy businesses look better than they are.",
        "It doesn't work when EBITDA is negative, and it isn't used for banks and insurers, where debt is part of the business itself.",
      ],
    },
  },
  {
    id: "ev-sales",
    name: "EV/Sales",
    fullName: "Enterprise value to sales",
    summary: "Compares the whole business, including its debt, to its revenue, using similar companies.",
    usesAI: false,
    explanation: {
      whatItIs: [
        "Sales, or revenue, is all the money a company takes in from customers before paying any costs. EV/Sales divides the company's enterprise value (its shares plus debt, minus cash, like a house's value including the mortgage) by its sales.",
        "If similar lemonade stands are valued at about twice what they take in each year, a stand with $5,000 of sales might be worth about $10,000 as a whole business.",
        "The typical low, middle and high EV/Sales of similar companies are applied to this company's sales, then debt is subtracted and cash added back to reach a value per share.",
      ],
      whyItHelps: [
        "It works even when a company isn't profitable yet, because sales are positive when profit is not.",
        "Sales are harder to change with accounting choices than profit.",
      ],
      cons: [
        "It ignores profitability completely: a company keeping 2 cents of every dollar is treated like one keeping 30 cents.",
        "Peers with very different profit margins can give misleading comparisons.",
        "It isn't used for banks and insurers.",
      ],
    },
  },
  {
    id: "ddm",
    name: "DDM",
    fullName: "Dividend discount model (DDM)",
    summary: "Estimates value from the dividends the company may pay shareholders in the future, converted into today's money.",
    usesAI: true,
    explanation: {
      whatItIs: [
        "A dividend is cash a company pays its shareholders, usually a few times a year, out of its profit. Imagine you own a share of a lemonade stand that sends you $1 every year and raises it a little each summer. The dividend discount model, or DDM, asks: what is that stream of payments worth to you today?",
        "Like a DCF, it discounts future money, meaning it shrinks it to today's value, because money received later is worth less than money in your hand now. The rate used for this is the cost of equity: the yearly return shareholders expect for the risk of owning the shares.",
        "This version has two stages. In stage one, the dividend grows at one rate for five years. In stage two, it grows at a slower, steady rate forever. Adding up all those payments in today's money gives an estimate of what one share may be worth.",
        "The default cost of equity comes from Aswath Damodaran's free industry data (NYU Stern, January 2026): the average for the company's industry, adjusted for how much the company itself has borrowed. Its source is linked next to the rate.",
      ],
      whyItHelps: [
        "For companies that pay steady, growing dividends, such as many utilities, consumer staples, banks and insurers, dividends are a direct way to see what shareholders actually receive.",
        "It's simple: it needs only today's dividend, two growth rates and the cost of equity, so you can see exactly what drives the answer.",
      ],
      cons: [
        "It doesn't work for companies that pay no dividend, and it can understate companies that keep most of their profit to grow or return it in other ways, such as repurchasing their own shares.",
        "The answer is very sensitive to the gap between the cost of equity and long-term growth. If the cost of equity is at or below long-term growth, the formula breaks down entirely.",
        "Dividends can be cut, especially in a downturn, so past growth is no promise.",
      ],
    },
  },
  {
    id: "total-payout",
    name: "Total Payout Model",
    fullName: "Total payout model",
    summary: "Like the DDM, but counting all the cash returned to shareholders: dividends plus share buybacks.",
    usesAI: true,
    explanation: {
      whatItIs: [
        "Companies hand cash back to their owners in two ways. A dividend is a cash payment to every shareholder. A buyback is when the company uses its cash to purchase its own shares on the stock market, so each remaining share owns a slightly bigger slice of the business.",
        "Imagine a lemonade stand owned by ten friends. It can pay each friend $10, or spend $100 buying out one friend so the other nine each own more. Either way, $100 has gone back to the owners. The total payout model adds both together.",
        "It works like the dividend discount model. It starts from the cash returned per share each year (dividends plus buybacks, minus any new shares the company sold), lets that grow at one rate for five years and a slower rate forever after, and converts every future payment into today's money using the cost of equity: the yearly return shareholders expect.",
        "Buybacks jump around from year to year, so the starting point is the average over the last three years rather than a single year. When buybacks changed a lot over those years (for example, tripling), a plain average would lean on an older level, so the latest year counts for half, the year before for a third and the oldest for a sixth.",
        "The default cost of equity comes from Aswath Damodaran's free industry data (NYU Stern, January 2026): the average for the company's industry, adjusted for how much the company itself has borrowed. Its source is linked next to the rate.",
      ],
      whyItHelps: [
        "Many large companies, such as Apple and most big banks, now return more cash through buybacks than dividends. A dividend-only model misses most of that cash; this one counts it.",
        "Like the DDM, it needs only a starting payout, two growth rates and a cost of equity, so you can see exactly what drives the answer.",
      ],
      cons: [
        "Buybacks are easy to cut, and companies often cut them first in a downturn, so they are less dependable than dividends.",
        "A company can borrow to repurchase shares, which can make the payout look bigger than the business can sustain.",
        "Like the DDM, the answer is very sensitive to the gap between the cost of equity and long-term growth.",
      ],
    },
  },
  {
    id: "cycle-pe",
    name: "Cycle-average P/E",
    fullName: "Cycle-average price-to-earnings",
    summary: "Like P/E, but using profit at the company's average margin over ten years, to smooth out booms and slumps.",
    usesAI: false,
    explanation: {
      whatItIs: [
        "Some businesses have good years and bad years in a pattern, called a cycle. Think of an ice-cream stand: busy in summer, quiet in winter. Judging it by one week in July, or one week in January, would give a misleading picture.",
        "The profit margin is the share of each dollar of sales a company keeps as profit. This method takes the company's average profit margin over the last ten years, applies it to its sales over the last twelve months, and treats that as a typical year's profit.",
        "The price-to-earnings ratio, or P/E, is the share price divided by the profit per share. Here, the typical low, middle and high P/Es of similar companies are applied to that typical profit to estimate a range for the share price.",
      ],
      whyItHelps: [
        "For companies whose profits rise and fall with the economy, such as chip makers, carmakers, miners and oil producers, one year's profit can be unusually high or low. Averaging over a decade gives a steadier base.",
        "It uses only reported results, with no forecasts.",
      ],
      cons: [
        "It assumes the next ten years will look like the last ten. A business that has permanently improved or declined will be judged on an outdated average.",
        "It needs about ten years of history, so it doesn't work for young companies or recent spinoffs.",
        "Peer P/Es are based on each peer's latest profit, not its average, so the comparison is an approximation.",
      ],
    },
  },
  {
    id: "pb",
    name: "Price-to-book",
    fullName: "Price-to-book (P/B)",
    summary: "For banks and insurers: compares the price to the company's net worth, using similar companies.",
    usesAI: false,
    financialOnly: true,
    explanation: {
      whatItIs: [
        "Book value is a company's net worth on paper: everything it owns minus everything it owes. For a lemonade stand that owns $3,000 of equipment and owes $1,000, book value is $2,000.",
        "Price-to-book, or P/B, divides the company's total share value by its book value. The method applies the typical low, middle and high P/B of similar companies to this company's book value.",
      ],
      whyItHelps: [
        "For banks and insurers, most of what they own is money and investments that are valued close to their real worth, so book value is a meaningful starting point.",
      ],
      cons: [
        "Book value can lag behind reality, for example when loans go bad before they are written down.",
        "It says little about how profitable the company is with that net worth.",
      ],
    },
  },
  {
    id: "justified-pb",
    name: "Justified P/B",
    fullName: "Justified price-to-book (residual income)",
    summary: "For banks and insurers: works out the price-to-book a company has earned from its return on equity.",
    usesAI: true,
    financialOnly: true,
    explanation: {
      whatItIs: [
        "Book value is a company's net worth on paper: everything it owns minus everything it owes. Return on equity, or ROE, is the profit a company makes each year for every dollar of that net worth. A bank with $100 of net worth that earns $12 a year has an ROE of 12%.",
        "The justified price-to-book asks: given how much this company earns on its net worth, how many times its book value should one share be worth? The cost of equity is the yearly return shareholders expect. If a bank earns exactly that, it's worth about its book value (a price-to-book of 1); if it earns more, it's worth more than book; if it earns less, it's worth less.",
        "FinModel uses a residual income model: value = book value today + what the company earns above the cost of equity, converted into today's money. Unusually high or low returns tend to drift toward what the industry earns, so the return on equity starts at the company's five-year average and fades in a straight line over ten years to the industry's median five-year return on equity. After year ten the company is assumed to keep earning that industry-level return above the cost of equity forever, growing 2.5% a year. If the industry median is below the cost of equity, the return fades to the cost of equity instead and nothing is added after year ten.",
        "The range comes from moving the long-run return on equity 2 points either way and the cost of equity 1 point either way, the two things that matter most and are least certain.",
        "Here the ROE is the company's real average over the last five years, from its SEC filings. The default cost of equity is the average for the company's industry in Aswath Damodaran's free data (NYU Stern, January 2026). FinModel can suggest a cost of equity and growth rate instead (uses AI), with a reason for each, and you can change them.",
      ],
      whyItHelps: [
        "Unlike the plain price-to-book, it doesn't just compare with other banks: it explains why a bank deserves a higher or lower multiple, based on how profitable it is.",
        "It uses the company's own track record rather than a forecast of every line of its accounts.",
      ],
      cons: [
        "It starts from the five-year average ROE. A bank whose profits are recovering, or falling, starts from an outdated average.",
        "The ten-year fade to the industry median is a simple rule. A company with a lasting advantage may keep earning more than its industry, and one in decline may earn less.",
        "Book value can lag behind reality, for example when loans go bad before they are written down.",
      ],
    },
  },
];

export const METHOD_BY_ID = Object.fromEntries(METHODS.map((m) => [m.id, m]));

// Methods shown as cards on the methods screen (price-to-book is offered on
// the bank/insurer screens instead of the EV methods).
export const CARD_METHODS = METHODS.filter((m) => !m.financialOnly);

// Method fit labels, shown with a symbol so they never rely on color alone.
export const FIT_DISPLAY = {
  best: { symbol: "●", text: "Best fit" },
  caution: { symbol: "◐", text: "Use with caution" },
  no: { symbol: "○", text: "Doesn't fit" },
};
export const FIT_NOTE =
  "Labels show which methods suit this company's reported numbers, using fixed rules (profitability, dividends, how much profits swing with the economy, spending on equipment, growth and years of history). They say nothing about the share price.";

// Why a method is skipped for banks and insurers.
export const FINANCIAL_SKIP_REASON =
  "Banks and insurers borrow and lend as their main business, so debt and cash are part of the service they provide rather than just how they are financed. " +
  "Enterprise value, EBITDA and cash flow don't mean the same thing for them, so DCF, EV/EBITDA and EV/Sales aren't used. P/E and price-to-book are used instead.";
