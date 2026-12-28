import { NextResponse } from "next/server";
import { sanitizeMessages, MAX_BODY_BYTES } from "../../../lib/chatLimits";
import { agreementRequired } from "../../../lib/legalServer";
import { getSupabaseServerClient } from "../../../lib/supabase/server";
import { aiText, aiCall, aiGate, refundMessage, AI_UNAVAILABLE_MESSAGE } from "../../../lib/ai";
import { chatTask } from "../../../lib/ai/route";
import {
  consumeDailyMessage, LIMIT_REACHED_MESSAGE, DAILY_MESSAGE_LIMIT,
  consumeSafetyScreen, SAFETY_SCREEN_DAILY_LIMIT,
} from "../../../lib/usage";
import { SAFETY_PROMPT_SECTION, buildSafetyScreenRequest, parseClassifierVerdict } from "../../../lib/safety";
import { routeFor } from "../../../lib/routing";
import { buildLesson, renderStep, resolveStepIndex, allowedNumbers, isTemplateLesson, newLessonState } from "../../../lib/lessons";
import {
  AI_LESSON_PROMPT, aiLessonQuestionPrompt, lessonQuestionPrompt, parseStepHeader,
  guardedReply, numbersFromUserText,
} from "../../../lib/lessonAI";
import { runChatPipeline } from "../../../lib/chatPipeline";
import { validateAssumptions, computeDCF } from "../../../lib/dcf";
import { validateAssumptions as validateLBOAssumptions, computeLBO } from "../../../lib/lbo";
import { validateAssumptions as validateUEAssumptions, computeUnitEconomics } from "../../../lib/unitEconomics";
import { validateAssumptions as validateCapTableAssumptions, computeCapTable } from "../../../lib/capTable";

const SYSTEM_PROMPT = `You are a world-class financial analyst and modeling expert. You specialize in:

- DCF (Discounted Cash Flow) analysis
- LBO (Leveraged Buyout) modeling
- Comparable company analysis (Comps)
- Revenue forecasting and scenario modeling
- Cap table modeling and dilution analysis
- Unit economics (LTV, CAC, payback period, contribution margin)
- Financial statement modeling (3-statement models)
- Sensitivity analysis and data tables
- Startup valuation (pre-revenue, seed, Series A+)
- Real estate financial modeling (NOI, cap rates, IRR)

Your responses are:
- Precise and numbers-driven. Always show formulas and calculations explicitly.
- Structured with clear sections (Assumptions, Model, Output, Interpretation).
- Formatted using markdown tables when presenting financial data.
- Practical, explaining what inputs the user needs and what the outputs mean.
- Direct, with no fluff or unnecessary disclaimers.

When a user asks for a model, you:
1. State key assumptions clearly
2. Show the model/calculations step by step
3. Present results in a clean table or structured format
4. Offer 2-3 sensitivity scenarios (bear/base/bull or low/mid/high)
5. Give a 1-2 sentence interpretation of what the numbers mean

Always ask clarifying questions if critical inputs are missing rather than making silent assumptions.

${SAFETY_PROMPT_SECTION}`;

// Used only for DCF requests. Claude extracts raw assumptions from the
// conversation — it never calculates anything; lib/dcf.js does all the math.
const DCF_ASSUMPTIONS_PROMPT = `You are a financial data extraction engine. Read the user's request and return ONLY a single raw JSON object (no markdown, no code fences, no commentary, no explanation) with exactly these fields:

{
  "companyName": string,
  "baseRevenue": number,          // most recent full-year revenue in dollars
  "revenueGrowth": [number, number, number, number, number], // YoY growth rate for each of the next 5 years, as decimals (0.6 means 60%)
  "ebitdaMargin": number,         // stabilized EBITDA margin, decimal
  "taxRate": number,              // decimal
  "daPct": number,                // D&A as a % of revenue, decimal
  "capexPct": number,             // CapEx as a % of revenue, decimal
  "nwcPct": number,               // change in net working capital as a % of revenue, decimal
  "wacc": number,                 // decimal
  "terminalGrowth": number,       // decimal
  "netDebt": number,              // dollars, 0 if none or unknown
  "sharesOutstanding": number     // if unknown, estimate a reasonable figure for a company of this size
}

Do not perform any calculations and do not include any derived figures — no revenue projections, EBITDA, free cash flow, enterprise value, terminal value, or share price. Only the raw input assumptions above, inferred or reasonably estimated from the user's request. If the user didn't specify a value, make a sensible estimate rather than omitting the field.`;

const INTERP_SYSTEM_PROMPT = `You are a financial analyst writing the interpretation section of a DCF model that has already been fully calculated by deterministic code. You will be given the exact computed outputs (enterprise value, equity value, implied share price, and key year-5 figures). Write a short interpretation — 2 to 4 sentences — of what these results mean for the business.

Use ONLY the numbers provided to you. Do not recalculate, round differently, estimate, or invent any figure that isn't given to you. Do not restate the raw assumptions. Be direct, with no fluff or disclaimers.`;


// Used only for LBO requests. Claude extracts raw assumptions from the
// conversation — it never calculates anything; lib/lbo.js does all the math.
const LBO_ASSUMPTIONS_PROMPT = `You are a financial data extraction engine. Read the user's request and return ONLY a single raw JSON object (no markdown, no code fences, no commentary, no explanation) with exactly these fields:

{
  "companyName": string,
  "entryRevenue": number,          // most recent full-year revenue in dollars, at entry
  "revenueGrowth": [number, number, number, number, number], // YoY growth rate for each of the next 5 years, as decimals (0.05 means 5%)
  "ebitdaMargin": number,          // stabilized EBITDA margin, decimal
  "daPct": number,                 // D&A as a % of revenue, decimal
  "capexPct": number,              // CapEx as a % of revenue, decimal
  "nwcPct": number,                // change in net working capital as a % of revenue, decimal
  "taxRate": number,               // decimal
  "entryMultiple": number,         // entry EV / EBITDA multiple
  "exitMultiple": number,          // exit EV / EBITDA multiple
  "holdingPeriod": number,         // years, 1-5, default 5 if not specified
  "feePct": number,                // transaction fees as a % of enterprise value, decimal
  "minCash": number,               // minimum cash balance held on the balance sheet, dollars
  "seniorDebt": { "multiple": number, "rate": number, "amortPct": number }, // x EBITDA, interest rate decimal, mandatory annual amortization % of original principal (decimal)
  "subDebt": { "multiple": number, "rate": number },  // x EBITDA, interest rate decimal — no amortization, bullet at exit
  "sweepPct": number               // % of excess free cash flow swept to pay down senior debt, decimal
}

Do not perform any calculations and do not include any derived figures — no sources & uses, debt schedule, free cash flow, enterprise value, MOIC, or IRR. Only the raw input assumptions above, inferred or reasonably estimated from the user's request. If the user didn't specify a value, make a sensible estimate rather than omitting the field.`;

const LBO_INTERP_SYSTEM_PROMPT = `You are a financial analyst writing the interpretation section of an LBO model that has already been fully calculated by deterministic code. You will be given the exact computed outputs (sources & uses, exit valuation, MOIC, and IRR). Write a short interpretation — 2 to 4 sentences — of what these results mean for the deal.

Use ONLY the numbers provided to you. Do not recalculate, round differently, estimate, or invent any figure that isn't given to you. Do not restate the raw assumptions. Be direct, with no fluff or disclaimers.`;


// Used only for unit economics requests. Claude extracts raw assumptions
// from the conversation — it never calculates anything; lib/unitEconomics.js
// does all the math.
const UE_ASSUMPTIONS_PROMPT = `You are a financial data extraction engine. Read the user's request and return ONLY a single raw JSON object (no markdown, no code fences, no commentary, no explanation) with exactly these fields:

{
  "companyName": string,
  "arpu": number,                  // average monthly revenue per customer, dollars
  "grossMargin": number,           // decimal (0.75 means 75%)
  "monthlyChurn": number,          // decimal (0.03 means 3% of customers lost per month)
  "cac": number,                   // fully-loaded customer acquisition cost, dollars
  "monthlyDiscountRate": number,   // decimal, default 0.01 if not specified
  "projectionMonths": number,      // default 36 if not specified
  "notes": string                  // explain any unit conversion you made, otherwise ""
}

If the user gives annual churn instead of monthly, convert it: monthlyChurn = 1 - (1 - annualChurn)^(1/12). If they give retention instead of churn, churn = 1 - retention (converting to monthly first if the retention figure is annual). If they give annual revenue instead of monthly ARPU, divide by 12. Whenever you convert a number, describe exactly what you converted and the resulting value in the "notes" field (e.g. "Converted 30% annual churn to 2.96% monthly churn"). If nothing needed converting, set "notes" to "".

Do not perform any calculations beyond those unit conversions — no LTV, CAC payback, or LTV/CAC ratio. Only the raw input assumptions above, inferred or reasonably estimated from the user's request. If the user didn't specify a value, make a sensible estimate rather than omitting the field.`;

const UE_INTERP_SYSTEM_PROMPT = `You are a financial analyst writing the interpretation section of a unit economics model that has already been fully calculated by deterministic code. You will be given the exact computed outputs (LTV, LTV/CAC, CAC payback period). Write a short interpretation — 2 to 4 sentences — of what these results mean for the business.

Use ONLY the numbers provided to you. Do not recalculate, round differently, estimate, or invent any figure that isn't given to you. Do not restate the raw assumptions. If a "notes" field describing a unit conversion is present, mention it briefly. Be direct, with no fluff or disclaimers.`;


// Used only for cap table requests. Claude extracts raw assumptions from the
// conversation — it never calculates anything; lib/capTable.js does all the math.
const CAPTABLE_ASSUMPTIONS_PROMPT = `You are a financial data extraction engine. Read the user's request and return ONLY a single raw JSON object (no markdown, no code fences, no commentary, no explanation) with exactly these fields:

{
  "companyName": string,
  "founders": [ { "name": string, "shares": number } ],
  "optionPoolShares": number,   // existing option pool share count, 0 if none
  "rounds": [
    {
      "name": string,                     // e.g. "Seed", "Series A"
      "preMoney": number,                 // dollars
      "investment": number,               // dollars
      "targetOptionPoolPct": number,      // decimal, target % of post-money fully-diluted cap the option pool should represent after this round; 0 if no pool refresh
      "liquidationPreference": number     // multiple, default 1 (1x non-participating) if not specified
    }
  ],
  "safes": [
    { "name": string, "amount": number, "cap": number, "discount": number }  // cap is a pre-money valuation cap in dollars, discount is a decimal (0.20 means 20%); omit entirely (empty array) if the user didn't mention any SAFEs
  ]
}

List rounds in chronological order. All SAFEs are assumed to convert in the first priced round. Do not perform any calculations and do not include any derived figures — no price per share, dilution, ownership percentages, or exit values. Only the raw input assumptions above, inferred or reasonably estimated from the user's request. If the user didn't specify a value, make a sensible estimate rather than omitting the field.`;

const CAPTABLE_INTERP_SYSTEM_PROMPT = `You are a financial analyst writing the interpretation section of a cap table model that has already been fully calculated by deterministic code. You will be given the exact computed outputs (price per share, dilution, and final ownership percentages). Write a short interpretation — 2 to 4 sentences — of what these results mean for the founders and investors.

Use ONLY the numbers provided to you. Do not recalculate, round differently, estimate, or invent any figure that isn't given to you. Do not restate the raw assumptions. Be direct, with no fluff or disclaimers.`;


function extractJSON(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

// Small, focused summary so the interpretation prompt only ever sees the
// final calculated numbers — never the raw assumptions it could "recompute".
function summarizeForInterpretation(assumptions, computed) {
  const lastYear = computed.years[computed.years.length - 1];
  return {
    companyName: assumptions.companyName,
    year5Revenue: round2(lastYear.revenue),
    year5Ebitda: round2(lastYear.ebitda),
    year5UnleveredFCF: round2(lastYear.ufcf),
    sumOfPVYear1to5: round2(computed.sumPV),
    terminalValue: computed.terminalValid ? round2(computed.terminalValue) : null,
    enterpriseValue: computed.terminalValid ? round2(computed.enterpriseValue) : null,
    netDebt: round2(assumptions.netDebt),
    equityValue: computed.terminalValid ? round2(computed.equityValue) : null,
    sharesOutstanding: assumptions.sharesOutstanding,
    impliedSharePrice: computed.terminalValid ? round2(computed.impliedSharePrice) : null,
    valuationNote: computed.terminalValid
      ? null
      : "WACC was not greater than the terminal growth rate, so enterprise/equity value and implied share price could not be calculated.",
  };
}

function round2(n) {
  return typeof n === "number" ? Math.round(n * 100) / 100 : n;
}

// Small, focused summary so the interpretation prompt only ever sees the
// final calculated LBO outputs — never the raw assumptions it could "recompute".
function summarizeLBOForInterpretation(assumptions, computed) {
  const exitYear = computed.years[assumptions.holdingPeriod - 1];
  return {
    companyName: assumptions.companyName,
    holdingPeriodYears: assumptions.holdingPeriod,
    entryEnterpriseValue: round2(computed.sourcesUses.entryEV),
    sponsorEquityAtEntry: round2(computed.sourcesUses.sponsorEquity),
    seniorDebtAtEntry: round2(computed.sourcesUses.seniorDebt),
    subDebtAtEntry: round2(computed.sourcesUses.subDebt),
    exitEbitda: round2(exitYear.ebitda),
    exitEnterpriseValue: round2(computed.exit.exitEV),
    exitNetDebt: round2(computed.exit.exitNetDebt),
    exitEquityValue: round2(computed.exit.exitEquityValue),
    sponsorProceeds: round2(computed.exit.sponsorProceeds),
    moic: computed.valid ? round2(computed.returns.moic) : null,
    irrPct: computed.valid ? round2(computed.returns.irr * 100) : null,
    dealNote: computed.valid
      ? null
      : "Sponsor equity was zero or negative at entry (the debt tranches plus fees exceeded the purchase price), so this capital structure doesn't work as specified.",
  };
}

// Small, focused summary so the interpretation prompt only ever sees the
// final calculated unit economics outputs — never the raw assumptions.
function summarizeUEForInterpretation(assumptions, computed) {
  return {
    companyName: assumptions.companyName,
    grossProfitPerMonth: round2(computed.grossProfitPerMonth),
    avgLifetimeMonths: computed.avgLifetimeMonths !== null ? round2(computed.avgLifetimeMonths) : null,
    ltv: round2(computed.simpleLTV),
    discountedLtv: round2(computed.discountedLTV),
    ltvToCac: computed.ltvToCac !== null ? round2(computed.ltvToCac) : null,
    cacPaybackMonths: computed.cacPaybackMonths !== null ? round2(computed.cacPaybackMonths) : null,
    paybackNote: computed.cacPaybackMonths === null
      ? `CAC is not recovered within the ${assumptions.projectionMonths}-month projection window.`
      : null,
    notes: assumptions.notes || null,
  };
}

// Small, focused summary so the interpretation prompt only ever sees the
// final calculated cap table outputs — never the raw assumptions.
function summarizeCapTableForInterpretation(assumptions, computed) {
  const lastRound = computed.rounds[computed.rounds.length - 1];
  return {
    companyName: assumptions.companyName,
    totalRaised: round2(computed.rounds.reduce((s, r) => s + r.investment, 0)),
    lastRoundName: lastRound?.name ?? null,
    lastRoundPricePerShare: lastRound ? round2(lastRound.pricePerShare) : null,
    lastRoundPostMoney: lastRound ? round2(lastRound.postMoney) : null,
    safeConversions: computed.rounds[0]?.safeConversions?.map((s) => ({ name: s.name, shares: Math.round(s.shares) })) ?? [],
    finalOwnershipPct: computed.finalOwnership.map((h) => ({ name: h.name, pct: round2(h.pct * 100) })),
  };
}

// Assumption extraction and interpretation for each deterministic engine.
// Claude only extracts raw assumptions; lib/*.js does every calculation.
const ENGINES = {
  dcf: {
    extractPrompt: DCF_ASSUMPTIONS_PROMPT, extractTokens: 700, validate: validateAssumptions,
    compute: computeDCF, summarize: summarizeForInterpretation, interpPrompt: INTERP_SYSTEM_PROMPT, label: "DCF",
  },
  lbo: {
    extractPrompt: LBO_ASSUMPTIONS_PROMPT, extractTokens: 800, validate: validateLBOAssumptions,
    compute: computeLBO, summarize: summarizeLBOForInterpretation, interpPrompt: LBO_INTERP_SYSTEM_PROMPT, label: "LBO",
  },
  unitEconomics: {
    extractPrompt: UE_ASSUMPTIONS_PROMPT, extractTokens: 600, validate: validateUEAssumptions,
    compute: computeUnitEconomics, summarize: summarizeUEForInterpretation, interpPrompt: UE_INTERP_SYSTEM_PROMPT, label: "unit economics",
  },
  capTable: {
    extractPrompt: CAPTABLE_ASSUMPTIONS_PROMPT, extractTokens: 900, validate: validateCapTableAssumptions,
    compute: computeCapTable, summarize: summarizeCapTableForInterpretation, interpPrompt: CAPTABLE_INTERP_SYSTEM_PROMPT, label: "cap table",
  },
};

function validateForKind(kind, raw) {
  return ENGINES[kind].validate(raw);
}

const LESSON_TITLES = { dcf: "DCF", lbo: "LBO", unitEconomics: "unit economics", capTable: "cap table" };

const LESSON_QUESTION_FALLBACK =
  "I can only use numbers from this model, and I couldn't answer that without inventing new ones. " +
  "To see a different number's effect, change that assumption in the Model panel and I'll explain what moved. " +
  "Or ask me what a term means, or press Next step when you're ready.";

// Answers a message typed during an active lesson.
async function answerLessonQuestion(messages, lesson, lessonAssumptions) {
  const question = messages[messages.length - 1].content;
  const history = messages.slice(Math.max(0, messages.length - 7), -1);

  if (lesson.kind === "ai") {
    const reply = await aiText("model-question", { system: aiLessonQuestionPrompt(lesson), messages });
    return { reply: reply || "No response generated.", aiLesson: parseStepHeader(reply) };
  }

  const { steps } = buildLesson(lesson.kind, lessonAssumptions);
  const idx = resolveStepIndex(steps, lesson);
  const soFar = steps.slice(0, idx + 1).map((_, i) => renderStep(lesson.kind, lessonAssumptions, i).text).join("\n\n---\n\n");
  const allowed = [
    ...allowedNumbers(lesson.kind, lessonAssumptions),
    ...numbersFromUserText(question),
    1, idx + 1, steps.length,
  ];
  const reply = await guardedReply({
    system: lessonQuestionPrompt(LESSON_TITLES[lesson.kind], idx + 1, steps.length),
    messages: [...history, { role: "user", content: `LESSON SO FAR:\n\n${soFar}\n\nMY MESSAGE: ${question}` }],
    maxTokens: 400,
    allowed,
    task: "model-question",
  });
  return { reply: reply || LESSON_QUESTION_FALLBACK, lessonQuestion: true };
}

// Runs the model pipeline.
//   Build mode, engine request:  { kind, assumptions, interpretation }
//   Learn mode, engine request:  { kind, assumptions, lessonStart: true }
//   Learn mode, anything else:   { reply, aiLesson } (an AI-written lesson step or a short answer)
//   Active lesson:               a lesson answer ({ reply, ... })
//   Build mode, anything else:   { reply }
// `savedOnly`: only from saved answers, for when AI is stopped. Null when
// this kind of request is never saved; throws when there's no saved answer.
async function generateResponse(messages, { learn, lesson, lessonAssumptions, savedOnly = false, owner = null }) {
  if (savedOnly && ((lesson && !lesson.done) || routeFor(messages) === "general")) return null;
  if (lesson && !lesson.done) return answerLessonQuestion(messages, lesson, lessonAssumptions);

  const kind = routeFor(messages);
  if (kind !== "general") {
    const engine = ENGINES[kind];
    // 1. Claude extracts raw assumptions only — no math. Haiku first; Sonnet
    //    when the reply isn't JSON the engine accepts. Same conversation,
    //    same answer: cached.
    const { text: assumptionsText } = await aiCall("engine-extract", {
      system: engine.extractPrompt, messages, maxTokens: engine.extractTokens, cache: true, owner, savedOnly,
      validate: (t) => { const j = extractJSON(t); if (!j) return false; engine.validate(j); return true; },
    });
    const assumptions = engine.validate(extractJSON(assumptionsText));

    // Learn mode: the lesson's first step is written from templates filled
    // with engine values, so no further AI call is needed.
    if (learn) return { kind, assumptions, lessonStart: true };

    // 2. lib/*.js performs every calculation deterministically.
    const computed = engine.compute(assumptions);

    // 3. Claude writes a short interpretation of the computed numbers only.
    const summary = engine.summarize(assumptions, computed);
    const interpretation = await aiText("engine-interpret", {
      system: engine.interpPrompt,
      messages: [{
        role: "user",
        content: `Here are the fully calculated ${engine.label} outputs. Write the interpretation using only these numbers:\n\n${JSON.stringify(summary, null, 2)}`,
      }],
      cache: true,
      owner,
      savedOnly,
    });
    return {
      kind,
      assumptions,
      interpretation: interpretation.trim() || "Model calculated. See the panel for the full breakdown.",
    };
  }

  // Learn: short questions on Haiku, lessons on Sonnet. Build: simple
  // questions on Haiku, models and questions about a model on Sonnet.
  const task = chatTask(messages, { learn });
  if (learn) {
    const reply = await aiText(task, { system: AI_LESSON_PROMPT, messages });
    return { reply: reply || "No response generated.", aiLesson: parseStepHeader(reply) };
  }

  const reply = await aiText(task, { system: SYSTEM_PROMPT, messages });
  return { reply: reply || "No response generated." };
}

const STRUCTURED_KINDS = ["dcf", "lbo", "unitEconomics", "capTable"];

// Only role + content ever reach Claude; anything else the client sends
// (e.g. the stored model assumptions) is dropped.
function titleFrom(text) {
  const firstLine = text.split("\n").find((l) => l.trim()) || "New conversation";
  const t = firstLine.trim();
  return t.length > 80 ? t.slice(0, 77) + "…" : t;
}

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Please sign in to send messages." }, { status: 401 });
  }
  const blocked = await agreementRequired(supabase, user);
  if (blocked) return blocked;

  if (Number(req.headers.get("content-length") || 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "That request is too large." }, { status: 413 });
  }
  let body;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: "That request is too large." }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Something was wrong with that request. Please try again." }, { status: 400 });
  }

  const checked = sanitizeMessages(body?.messages);
  if (checked.error) {
    return NextResponse.json({ error: checked.error }, { status: checked.status });
  }
  const messages = checked.messages;
  // "Learn" in the UI; stored as mode "simple" so older conversations keep working.
  const learn = !!body.simpleMode;

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "AI features aren't set up on this server." }, { status: 500 });
  }

  // If continuing a conversation, make sure it exists and is this user's
  // (RLS already hides other users' rows; this just gives a clean 404).
  let conversation = null;
  if (body.conversationId) {
    const { data } = await supabase
      .from("conversations")
      .select("id, title, mode, updated_at, lesson_state")
      .eq("id", body.conversationId)
      .maybeSingle();
    if (!data) {
      return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    }
    conversation = data;
  }

  // An active lesson: typed messages are questions about it. Template lessons
  // need the model's current assumptions (the panel's live values if sent,
  // otherwise the saved ones).
  const lesson = conversation?.lesson_state && !conversation.lesson_state.done ? conversation.lesson_state : null;
  let lessonAssumptions = null;
  if (lesson && isTemplateLesson(lesson.kind)) {
    let raw = body.lessonAssumptions;
    if (!raw) {
      const { data: root } = await supabase
        .from("messages")
        .select("model_data")
        .eq("id", lesson.rootMessageId)
        .maybeSingle();
      raw = root?.model_data?.assumptions;
    }
    lessonAssumptions = validateForKind(lesson.kind, raw);
  }

  const userText = messages[messages.length - 1].content;

  // Full safety check (keyword + AI) runs on every message BEFORE it is
  // routed to any engine. On a concern the user gets a caring reply instead
  // of modeling; it doesn't count against the daily limit and never ends or
  // locks the conversation. Then the daily limit, then the engine.
  const outcome = await runChatPipeline(messages, {
    // The AI screen runs on Claude Haiku (see lib/safety.js), capped per day.
    classify: async (msgs) => parseClassifierVerdict(await aiText("safety", buildSafetyScreenRequest(msgs))),
    // Spending or credit limit: a friendly message, no daily message used.
    gate: () => aiGate("build-model"),
    refund: () => refundMessage(user.id),
    consumeSafetyScreen: () => consumeSafetyScreen(supabase, SAFETY_SCREEN_DAILY_LIMIT),
    consumeUsage: () => consumeDailyMessage(supabase, DAILY_MESSAGE_LIMIT),
    generate: (msgs) => generateResponse(msgs, { learn, lesson, lessonAssumptions, owner: user.id }),
    // At a limit, a model asked for before still comes back from its saved answers.
    saved: (msgs) => generateResponse(msgs, { learn, lesson, lessonAssumptions, owner: user.id, savedOnly: true }),
  });

  if (outcome.status === "usage_error") {
    return NextResponse.json({ error: "Couldn't check your daily usage. Please try again." }, { status: 500 });
  }
  if (outcome.status === "limit") {
    return NextResponse.json(
      { error: LIMIT_REACHED_MESSAGE, limitReached: true, usage: outcome.usage },
      { status: 429 }
    );
  }
  if (outcome.status === "ai_unavailable") {
    return NextResponse.json({ error: outcome.message || AI_UNAVAILABLE_MESSAGE, aiUnavailable: true }, { status: 503 });
  }
  if (outcome.status === "generate_error") {
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }

  const safetyResponse = outcome.status === "crisis";
  const result = { ...outcome.result };
  const usage = outcome.usage;

  // A new Learn mode lesson: its first step is template text from the engine.
  if (result.lessonStart) {
    result.interpretation = renderStep(result.kind, result.assumptions, 0).text;
  }

  // Save the exchange. A save failure shouldn't throw away a good answer,
  // so we still return it and tell the client it wasn't saved.
  const isStructured = STRUCTURED_KINDS.includes(result.kind);
  let saved = false;
  let assistantMessageId = null;
  let lessonState;
  try {
    if (!conversation) {
      const { data, error } = await supabase
        .from("conversations")
        .insert({
          user_id: user.id,
          // Don't put a sensitive message in the sidebar title.
          title: safetyResponse ? "New conversation" : titleFrom(userText),
          mode: learn ? "simple" : "pro",
        })
        .select("id, title, mode, updated_at, lesson_state")
        .single();
      if (error) throw error;
      conversation = data;
    }
    const { data: rows, error } = await supabase
      .from("messages")
      .insert([
        { conversation_id: conversation.id, user_id: user.id, role: "user", content: userText },
        {
          conversation_id: conversation.id,
          user_id: user.id,
          role: "assistant",
          content: isStructured ? result.interpretation : result.reply,
          model_data: isStructured ? { kind: result.kind, assumptions: result.assumptions } : null,
        },
      ])
      .select("id, role");
    if (error) throw error;
    assistantMessageId = rows?.find((r) => r.role === "assistant")?.id ?? null;

    // Lesson progress, saved with the conversation.
    lessonState = nextLessonState(lesson, result, assistantMessageId);
    if (lessonState !== undefined) {
      const { error: lsErr } = await supabase
        .from("conversations")
        .update({ lesson_state: lessonState })
        .eq("id", conversation.id);
      if (lsErr) throw lsErr;
    }
    saved = true;
  } catch {
    saved = false;
  }

  delete result.lessonStart;
  delete result.aiLesson;
  delete result.lessonQuestion;
  return NextResponse.json({
    ...result,
    conversation: conversation
      ? { id: conversation.id, title: conversation.title, mode: conversation.mode, updated_at: new Date().toISOString() }
      : null,
    assistantMessageId,
    lessonState,
    saved,
    usage,
  });
}

// The conversation's lesson state after this reply, or undefined if unchanged.
function nextLessonState(lesson, result, assistantMessageId) {
  if (result.lessonStart && assistantMessageId) {
    return newLessonState(result.kind, assistantMessageId, result.assumptions);
  }
  const header = result.aiLesson;
  if (!header || !assistantMessageId) return undefined;
  if (!lesson) {
    // An AI-written lesson starts (Learn mode, model without an engine).
    return {
      v: 1, kind: "ai", rootMessageId: assistantMessageId, title: header.title,
      stepIndex: header.step - 1, total: header.total, done: false, practice: null,
    };
  }
  if (lesson.kind === "ai" && header.step - 1 > lesson.stepIndex) {
    // The user asked to continue in their own words.
    return { ...lesson, stepIndex: header.step - 1, total: header.total, title: header.title, practice: null };
  }
  return undefined;
}
