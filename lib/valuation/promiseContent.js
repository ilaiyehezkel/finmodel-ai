// Plain-English text for the management promise tracker's explanation page.
// The numbers in the rules come from RULES in ./promises.js, so the page and
// the code can never disagree.

import { RULES, TRACKER_YEARS, SCORE, MIN_MEASURABLE, EXTENDED_YEARS } from "./promises.js";
import { WHY, SHARE_FLAT } from "./capital.js";

const pct = (x) => `${+(x * 100).toFixed(1)}%`;
const pts = (x) => `${+(x * 100).toFixed(1)} percentage point${x * 100 === 1 ? "" : "s"}`;
const cents = (x) => `${Math.round(x * 100)} cent${Math.round(x * 100) === 1 ? "" : "s"}`;

export const TRACKER_EXPLAINER = {
  lead: "It lists what a company's management said it would do in its SEC filings, and shows whether it happened, with the evidence on both sides, so you can judge management yourself.",
  sections: [
    {
      title: "Where the promises come from",
      paras: [
        `The tracker reads the last ${TRACKER_YEARS} years of SEC filings: the management discussion (MD&A) in annual 10-K and quarterly 10-Q reports, the earnings press releases attached to 8-K filings, investor day presentations and shareholder letters furnished on 8-K, and proxy statements (DEF 14A).`,
        "From each filing it keeps only short passages about outlook, guidance, targets and plans. A small AI model drops passages that aren't specific promises, and a stronger one lists the promises: numeric guidance (revenue, margins, earnings per share, capital spending, buybacks, debt, cost savings), multi-year targets (\"high-teens net revenue growth through 2027\"), growth goals (new markets or countries, store or branch openings, customer or user counts, segment targets), launches, cost programs, deals expected to close and concrete strategic commitments. Legal boilerplate, risk language and vague statements such as \"we may\" are left out. Growth words are read as ranges: low-single-digit 1–3%, mid-single-digit 4–6%, high-single-digit 7–9%, low-, mid- and high-teens 11–13%, 14–16% and 17–19%, double-digit at least 10%.",
        "Proxy statements report the goals the board set for incentive pay (for example net revenue growth or earnings per share) and what was achieved. Each goal is listed with the result the proxy reports, and both figures must appear in the quote.",
        `The page splits promises into two groups, each with its own kept and missed counts: financial guidance (company-wide figures for a quarter or year) and growth and strategy goals (everything else, including multi-year targets and incentive pay goals). One score covers both.`,
        `When a company has fewer than ${MIN_MEASURABLE} measurable promises in ${TRACKER_YEARS} years, the tracker reads ${EXTENDED_YEARS} years; promises made before the last ${TRACKER_YEARS} years count half in the score. Promises made before the latest change of chief executive (found in 8-K Item 5.02 filings) are marked "made under the previous CEO".`,
        "Every quote is checked in code against the filing text, word for word. A promise whose quote doesn't match is dropped. Every number in a target comes from the quote itself; the AI never supplies a number. Rows from outlook tables are shown with the table's column labels in front, for example \"Business Outlook: Q3 2025 GAAP Non-GAAP | Gross margin 34.1% 36.0%\", so you can see which column a figure came from.",
        "A promise repeated in later filings (the same launch in a 10-K and the next 10-Q) is shown once, with the earliest quote, and the later filings listed as repeats.",
        "Guidance for the same figure and period (for example, full-year capital spending) is linked into one chain: the original guidance, then each revision, such as \"Guided $60–65B (Jan), raised to $64–72B (Apr), narrowed to $70–72B (Oct). Actual $72.2B.\" The result is judged against the last guidance given before the period ended, and the card shows the whole chain with a link to each filing. Restatements made after the period ended are not counted as guidance.",
      ],
    },
    {
      title: "How each promise is checked",
      paras: [
        "Numeric promises on figures we store from SEC filings (revenue, revenue growth, gross and operating margin, operating and net income, earnings per share, capital spending, share buybacks, total debt and debt reduction) are compared in code with the company's reported figure for that period. The AI is not involved in that step.",
        `Share buyback guidance "net of" the proceeds from stock issued to employees is compared with net repurchases (repurchases minus stock issued); other buyback guidance with gross repurchases. The card says which was used.`,
        "Promises on anything else, including adjusted or non-GAAP measures, organic growth, launches and figures defined differently from the reported line, are checked against passages from the company's later earnings releases, 10-Qs and 10-Ks, including the rows of their results tables, shown with the table's period labels. The AI picks the passages that show what happened and must quote them word for word; the same check drops any quote that doesn't match. If a later filing states the actual figure, that number (taken from the quote) is scored with the same numeric rules.",
      ],
    },
    {
      title: "What each status means",
      paras: ["Each promise gets exactly one status."],
      list: [
        `Kept. A range: the result landed inside it. A single target: the result was within ${pct(RULES.relative.kept)} of it (within ${pts(RULES.points.kept)} for percentages such as margins, and within ${cents(RULES.perShare.kept)} or ${pct(RULES.relative.kept)}, whichever is larger, for per-share figures). A single target said with "approximately", "about", "around" or "roughly": within ${pct(RULES.approx.kept)} (${pts(RULES.approxPoints.kept)} for percentages). "At least" or "at most": the result was on the right side of the line. Doing better than guided on a figure where higher is better (revenue, margins, earnings, buybacks, debt reduction) or lower is better (total debt, expenses) also counts as kept. Capital spending has no better side, so landing outside the range either way is not kept.`,
        `Partly kept. Close but outside: within ${pct(RULES.relative.partly)} of the range's nearer end or of the target (${pts(RULES.points.partly)} for percentages, ${cents(RULES.perShare.partly)} or ${pct(RULES.relative.partly)} for per-share figures; ${pct(RULES.approx.partly)}, or ${pts(RULES.approxPoints.partly)} for percentages, when the target was said "approximately"). For promises without a number, later filings show it happened only in part.`,
        "Missed. Further off than that, or, for promises without a number, later filings show it didn't happen (a lower figure, a delay, a cancellation).",
        "Too early. The deadline is after the latest period the company has reported results for.",
        "Can't verify. No reported figure for that period and no later passage that says clearly what happened. Silence in later filings is never counted as missed. Most are adjusted or non-GAAP figures that later filings report on a different basis; on the page they're collapsed into one group at the bottom.",
      ],
    },
    {
      title: "The track record summary",
      paras: [
        "When a missed or partly kept result is explained by a one-time item in the company's own filing (for example, \"absent the valuation allowance charge, our effective tax rate would have been 13%\"), the card shows that quote as a note and the summary counts it separately (\"missed due to a one-time item\"). The status itself doesn't change.",
        "The summary counts promises by status. For numeric guidance it also shows the average gap between what was guided and what happened, by metric: relative to the middle of a range (or to the target) for amounts, in percentage points for margins and growth rates, and in dollars per share for earnings per share. It also says how many results came in above and below, how often guidance was revised before the period ended (raised, lowered, narrowed or widened), and how far the guided midpoint moved from first to final guidance on average.",
        "These are facts about past statements, not a judgment of the people involved. Where a company has a record on revenue, margins or capital spending, the DCF shows that average gap next to its default assumption, so you can adjust it if management has tended to guide high or low.",
      ],
    },
    {
      id: "score",
      title: "The track record score",
      paras: [
        "The score (0 to 100) sums up the promises that have a result. It describes what management said and what happened; it is not a judgment of the people involved, and it says nothing about the stock.",
        `It is calculated in four steps, and the page shows each company's breakdown under "How the score is calculated". With fewer than ${SCORE.minResolved} promises that have a result, the page shows "Not enough data" instead of a score.`,
      ],
      list: [
        `Each promise with a result counts ${SCORE.values.kept} if kept, ${SCORE.values.partly} if partly kept and ${SCORE.values.missed} if missed. A miss the company explains with a one-time item in its own filing counts ${SCORE.values.missedOneTime}.`,
        "Each is weighted by importance: revenue, profit, earnings per share and margin guidance count three times; capital spending, buybacks, debt and launches twice; everything else once.",
        `And by recency: promises whose period ended in the last ${SCORE.recentYears} years count ${SCORE.recentWeight === 2 ? "twice" : `${SCORE.recentWeight} times`}, and promises made more than ${TRACKER_YEARS} years ago count half. The weighted average, times 100, is the starting point.`,
        `When guidance changed before the period ended, a numeric promise is judged ${Math.round(SCORE.finalWeight * 100)}% against the final guidance and ${Math.round(SCORE.originalWeight * 100)}% against the original, so a big cut still counts even when the lowered figure was met.`,
        `Guidance accuracy adds or takes away up to ${SCORE.accuracyMax} points, based on how close numeric results came to guidance in either direction: a result inside the guided range (or on the guided figure) scores +1, one at the edge of Partly kept scores 0, and one twice as far or more scores −1. Landing far above guidance counts the same as landing far below it, so guiding low and beating it doesn't raise the score. The average, times ${SCORE.accuracyMax}, is the adjustment.`,
        `Revisions can take away up to ${SCORE.revisionMax} points and never add any: ${SCORE.revisionMax} × cuts ÷ (raises + cuts), scaled down when there are fewer than five. Raising guidance doesn't raise the score; frequent cuts lower it.`,
        `The two adjustments together are capped at ${SCORE.adjustmentCap} points either way, and the score stays between 0 and 100.`,
        `${SCORE.bands[0].min} and above: ${SCORE.bands[0].label}. ${SCORE.bands[1].min} to ${SCORE.bands[0].min - 1}: ${SCORE.bands[1].label}. Below ${SCORE.bands[1].min}: ${SCORE.bands[2].label}.`,
      ],
    },
    {
      id: "capital",
      title: "Capital allocation",
      paras: [
        "The share count section compares the diluted share count in the latest fiscal year with the count five fiscal years earlier, from the XBRL data in the company's 10-K filings. Counts are put on today's basis when a stock split happened in between (found where a later 10-K restates an earlier year by a whole ratio).",
        `It also adds up five years of cash paid for buybacks and of stock-based compensation, both from the 10-K cash flow statements. A change of less than ${SHARE_FLAT * 100}% either way is described as about the same: the buybacks mostly offset the shares issued to employees and others.`,
        "Buyback prices: the dollars paid divided by the shares repurchased, both taken from the same note in the 10-K. When a company reports only the cash paid (which can include taxes paid on employees' vested shares) or no share count in a standard form, the average isn't calculated. Each year's average is compared with a FinModel estimate you saved during that fiscal year, if there is one: below, within or above its range.",
        WHY.shares,
      ],
    },
    {
      id: "insiders",
      title: "Insider trades",
      paras: [
        "From the Form 4 filings of the last 12 months: open-market purchases, sales, and shares the company withheld to pay taxes on vested stock or an option's exercise price, by officers and directors. Stock grants, option exercises and gifts aren't listed, and neither are large shareholders who aren't officers or directors.",
        "A sale is marked as made under a pre-planned 10b5-1 trading plan when the form's 10b5-1 box is checked or its footnote says so, and as covering taxes when its footnote says the shares were sold for tax withholding. Net insider purchases or sales = purchases − sales; withheld shares aren't sales on the market, so they're shown separately.",
        WHY.insiders,
      ],
    },
    {
      title: "Limits",
      list: [
        "Only SEC filings are read. Promises made on earnings calls or in interviews are not included, nor investor day material the company didn't file with the SEC, and many companies give most of their guidance on calls. When there isn't enough to score, the page says why.",
        "Some companies give little or no guidance in their filings, so there may be little or nothing to show.",
        "The AI can miss promises, and it decides which period a promise refers to (\"next quarter\", \"later this year\"). Quotes and numbers are checked; the choice of period and metric is not.",
        "Adjusted and non-GAAP measures can only be checked when a later filing states the result. Our stored figures are reported (GAAP) figures, and they are never compared with adjusted guidance.",
        "Our quarterly figures cover about the last two years; older quarterly guidance is checked against later filings instead.",
        "Companies sometimes change how a figure is defined, restate past results or make acquisitions and sales that change the comparison. The tracker doesn't adjust for these.",
        "A result that differs from guidance can have many causes outside management's control. Read the evidence before drawing conclusions.",
      ],
    },
    {
      title: "Your notes and view",
      paras: [
        "The main page shows the score, a headline and the most important promises kept and missed, one line each; tap one for the quote, the guidance history, the evidence and the sources. Promises that are too early or can't be verified are in the full list (\"See all promises\"), with filters.",
        "You can save your own notes and your own view of management (strong, mixed or weak) for each company, and a note on any promise. They're saved to your account and only you can see them.",
        "Running the tracker for a company uses one of your daily AI messages. The result is saved and shared until the company files something new; then anyone can update it.",
      ],
    },
  ],
};
