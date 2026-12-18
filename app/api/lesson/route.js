import { NextResponse } from "next/server";
import { agreementRequired } from "../../../lib/legalServer";
import { getSupabaseServerClient } from "../../../lib/supabase/server";
import { aiText, aiGate, refundMessage, isAIUnavailable, isAIPaused, AI_UNAVAILABLE_MESSAGE } from "../../../lib/ai";
import { consumeDailyMessage, LIMIT_REACHED_MESSAGE, DAILY_MESSAGE_LIMIT } from "../../../lib/usage";
import {
  buildLesson, renderStep, renderSummary, resolveStepIndex, allowedNumbers, isTemplateLesson,
  practiceFor, practiceQuestionText, checkPractice,
} from "../../../lib/lessons";
import {
  explainStepPrompt, mistakePrompt, guardedReply, numbersFromUserText, parseStepHeader,
  aiLessonContinuePrompt, aiLessonSummaryPrompt, aiLessonExplainPrompt, aiLessonPracticePrompt,
} from "../../../lib/lessonAI";

// Learn mode lesson actions for the current conversation:
//   next     → the next step (or the "What you learned" summary after the last)
//   explain  → the current step explained differently (AI)
//   practice → a "Try it yourself" question for the current step
//   check    → grades the user's answer to that question
//
// Template lessons (DCF, LBO, unit economics, cap table) write steps,
// questions and correct-answer feedback from engine values, which is free.
// Only AI calls count toward the daily message limit: "explain", and the
// gentle explanation of a wrong answer (which falls back to template text
// if the limit is reached). AI-written lessons (models without an engine)
// use the AI, and the limit, for every action.

const ACTIONS = new Set(["next", "explain", "practice", "check"]);

const EXPLAIN_FALLBACK =
  "I couldn't put this step differently without inventing new numbers. Try asking about the part that's confusing, " +
  "or hover over the underlined terms for quick definitions.";

class LimitReached extends Error {}

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Please sign in to continue the lesson." }, { status: 401 });
  }
  const blocked = await agreementRequired(supabase, user);
  if (blocked) return blocked;

  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Something was wrong with that request. Please try again." }, { status: 400 });
  }
  const { conversationId, action } = body || {};
  if (!conversationId || !ACTIONS.has(action)) {
    return NextResponse.json({ error: "Something was wrong with that request. Please try again." }, { status: 400 });
  }

  const { data: conversation } = await supabase
    .from("conversations")
    .select("id, lesson_state")
    .eq("id", conversationId)
    .maybeSingle();
  if (!conversation) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }
  const lesson = conversation.lesson_state;
  if (!lesson || lesson.done) {
    return NextResponse.json({ error: "There's no lesson in progress here." }, { status: 400 });
  }

  let usage = null;
  let consumed = false;
  const useAI = async () => {
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("Server is missing ANTHROPIC_API_KEY.");
    // AI unavailable (spending or credit limit): say so without using a message.
    const blocked = await aiGate("learn-explain");
    if (blocked) { const e = new Error(blocked.message); e.code = "ai_unavailable"; throw e; }
    usage = await consumeDailyMessage(supabase, DAILY_MESSAGE_LIMIT);
    if (!usage.allowed) throw new LimitReached();
    consumed = true;
  };
  const giveBack = async () => {
    if (!consumed) return;
    consumed = false;
    await refundMessage(user.id);
    if (usage) usage = { ...usage, used: Math.max(0, (usage.used || 1) - 1) };
  };

  let outcome;
  try {
    outcome = isTemplateLesson(lesson.kind)
      ? await templateAction({ supabase, lesson, action, body, useAI, giveBack })
      : await aiAction({ supabase, conversationId, lesson, action, body, useAI });
  } catch (err) {
    if (err instanceof LimitReached) {
      return NextResponse.json({ error: LIMIT_REACHED_MESSAGE, limitReached: true, usage }, { status: 429 });
    }
    if (isAIUnavailable(err) || isAIPaused(err)) {
      await giveBack();
      return NextResponse.json({ error: err.message || AI_UNAVAILABLE_MESSAGE, aiUnavailable: true }, { status: 503 });
    }
    // Only our own "bad request" messages reach the user, never an API error.
    if (err?.expose) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }

  // Save the new messages and the lesson's progress.
  const rows = outcome.messages.map((m) => ({
    conversation_id: conversationId,
    user_id: user.id,
    role: m.role,
    content: m.content,
    model_data: m.lesson ? { lesson: m.lesson } : null,
  }));
  const { data: inserted, error: insertErr } = await supabase.from("messages").insert(rows).select("id, role, content");
  if (insertErr) {
    return NextResponse.json({ error: "Couldn't save the lesson. Please try again." }, { status: 500 });
  }
  const { error: stateErr } = await supabase
    .from("conversations")
    .update({ lesson_state: outcome.lessonState })
    .eq("id", conversationId);
  if (stateErr) {
    return NextResponse.json({ error: "Couldn't save your lesson progress. Please try again." }, { status: 500 });
  }

  return NextResponse.json({ messages: inserted, lessonState: outcome.lessonState, usage });
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  err.expose = true;
  return err;
}

// ── Template lessons ─────────────────────────────────────────────

async function templateAction({ supabase, lesson, action, body, useAI, giveBack }) {
  // The model's current assumptions: the panel's live values if sent,
  // otherwise the saved ones. Every number in the reply is computed from these.
  let raw = body.assumptions;
  if (!raw) {
    const { data: root } = await supabase.from("messages").select("model_data").eq("id", lesson.rootMessageId).maybeSingle();
    raw = root?.model_data?.assumptions;
  }
  const { c, steps } = buildLesson(lesson.kind, raw);
  const assumptions = c.a;
  const idx = resolveStepIndex(steps, lesson);
  const step = steps[idx];

  if (action === "next") {
    if (idx + 1 < steps.length) {
      const next = renderStep(lesson.kind, assumptions, idx + 1);
      return {
        messages: [{ role: "assistant", content: next.text, lesson: { type: "step", stepId: next.id } }],
        lessonState: {
          ...lesson, stepId: next.id, stepIndex: next.index, total: next.total,
          stepAssumptions: assumptions, practice: null,
        },
      };
    }
    return {
      messages: [{ role: "assistant", content: renderSummary(lesson.kind, assumptions), lesson: { type: "summary" } }],
      lessonState: { ...lesson, done: true, practice: null, stepAssumptions: assumptions },
    };
  }

  if (action === "practice") {
    const practice = practiceFor(lesson.kind, assumptions, step.id);
    if (!practice) throw badRequest("This step doesn't have a practice question.");
    return {
      messages: [{ role: "assistant", content: practiceQuestionText(practice), lesson: { type: "practice", stepId: step.id } }],
      lessonState: { ...lesson, practice: { stepId: step.id, assumptions } },
    };
  }

  if (action === "check") {
    if (!lesson.practice) throw badRequest("There's no practice question waiting for an answer.");
    const answer = typeof body.answer === "string" ? body.answer.trim().slice(0, 40) : "";
    // Grade against the numbers the question was asked with.
    const practice = practiceFor(lesson.kind, lesson.practice.assumptions, lesson.practice.stepId);
    if (!practice) throw badRequest("That practice question is no longer available.");
    const result = checkPractice(practice, answer);
    if (!result.valid) throw badRequest(result.text);

    let feedback = result.text;
    if (!result.correct) {
      // A gentle AI explanation of the mistake; template text if the daily
      // limit is reached or the AI's reply uses numbers it shouldn't.
      try {
        await useAI();
        const ai = await guardedReply({
          system: mistakePrompt(),
          messages: [{
            role: "user",
            content: `Question: ${practice.question}\nCorrect calculation: ${practice.formula}\nMy answer: ${answer}`,
          }],
          maxTokens: 300,
          allowed: [...allowedNumbers(lesson.kind, lesson.practice.assumptions), ...numbersFromUserText(answer), 1],
          task: "learn-short",
        });
        if (ai) feedback = `**Not quite.** ${ai.replace(/^\**not quite\.?\**\s*/i, "")}`;
      } catch (err) {
        // keep the template feedback; give the message back if the AI was unavailable
        if (isAIUnavailable(err) || isAIPaused(err)) await giveBack();
      }
    }
    return {
      messages: [
        { role: "user", content: answer, lesson: { type: "answer", stepId: lesson.practice.stepId } },
        { role: "assistant", content: feedback, lesson: { type: result.correct ? "correct" : "incorrect", stepId: lesson.practice.stepId } },
      ],
      lessonState: { ...lesson, practice: result.correct ? null : lesson.practice },
    };
  }

  // explain
  await useAI();
  const stepText = renderStep(lesson.kind, assumptions, idx).text;
  const reply = await guardedReply({
    system: explainStepPrompt(),
    messages: [{ role: "user", content: `Lesson step:\n\n${stepText}` }],
    maxTokens: 400,
    allowed: [...allowedNumbers(lesson.kind, assumptions), 1, idx + 1, steps.length],
    task: "learn-explain",
  });
  return {
    messages: [{ role: "assistant", content: reply || EXPLAIN_FALLBACK, lesson: { type: "explain", stepId: step.id } }],
    lessonState: lesson,
  };
}

// ── AI-written lessons (models without an engine) ────────────────

async function aiAction({ supabase, conversationId, lesson, action, useAI }) {
  if (action === "check") throw badRequest("Type your answer in the message box.");
  await useAI();

  const { data: rows } = await supabase
    .from("messages")
    .select("role, content")
    .eq("conversation_id", conversationId)
    .order("id", { ascending: false })
    .limit(16);
  const history = (rows || []).reverse().map((r) => ({ role: r.role, content: r.content }));

  if (action === "next") {
    const finishing = lesson.stepIndex + 1 >= lesson.total;
    const system = finishing ? aiLessonSummaryPrompt(lesson) : aiLessonContinuePrompt(lesson);
    const ask = finishing ? "I've finished the lesson. Please summarize what I learned." : "Next step, please.";
    const reply = (await aiText("learn-lesson", { system, messages: [...history, { role: "user", content: ask }] })).trim();
    if (!reply) throw new Error("empty reply");
    if (finishing) {
      return {
        messages: [{ role: "assistant", content: reply, lesson: { type: "summary" } }],
        lessonState: { ...lesson, done: true, practice: null },
      };
    }
    const header = parseStepHeader(reply);
    const stepIndex = header ? header.step - 1 : lesson.stepIndex + 1;
    return {
      messages: [{ role: "assistant", content: reply, lesson: { type: "step", stepIndex } }],
      lessonState: { ...lesson, stepIndex, total: header ? header.total : lesson.total, title: header ? header.title : lesson.title, practice: null },
    };
  }

  const system = action === "explain" ? aiLessonExplainPrompt(lesson) : aiLessonPracticePrompt(lesson);
  const ask = action === "explain" ? "Can you explain that step differently?" : "Let me try calculating something from this step.";
  const reply = (await aiText(action === "explain" ? "learn-explain" : "learn-lesson", { system, messages: [...history, { role: "user", content: ask }], maxTokens: 500 })).trim();
  if (!reply) throw new Error("empty reply");
  return {
    messages: [{ role: "assistant", content: reply, lesson: { type: action } }],
    lessonState: lesson,
  };
}
