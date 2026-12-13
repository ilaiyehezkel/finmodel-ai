// Which AI task (and so which model) answers a chat message. Pure, so the
// choice is tested. Which engine a message is for (DCF, LBO, unit economics,
// cap table) is decided by keywords in lib/routing.js, which costs nothing.
//
//   Build mode   engine request      → engine-extract (Haiku, Sonnet if the JSON fails)
//                                      then engine-interpret (Sonnet)
//                simple question     → chat-simple (Haiku)
//                question on a model → model-question (Sonnet)
//                anything else       → build-model (Sonnet: full models)
//   Learn mode   simple question     → learn-short (Haiku)
//                anything else       → learn-lesson (Sonnet: writes a lesson)
//   Active lesson, typed question    → model-question (Sonnet)

const BUILD_WORDS = /\b(build|create|make|model|models|modell?ing|project|projection|forecast|calculate|compute|valu(e|ation) of|spreadsheet|excel|three[- ]statement|3[- ]statement|scenario|sensitivity|table|walk me through|step by step|example)\b/i;
const QUESTION_START = /^(what|what's|whats|what is|what are|how|why|when|where|which|who|is|are|does|do|can|should|define|meaning|difference|explain)\b/i;
const MODEL_REF = /\b(my|this|the|our) (model|dcf|lbo|cap table|forecast|assumptions?|numbers|output|result|valuation)\b|\b(wacc|terminal (value|growth)|irr|moic|ebitda margin|discount rate|ltv|cac|churn|dilution|ownership)\b/i;

const lastUser = (messages) => [...messages].reverse().find((m) => m.role === "user")?.content || "";

// A short definitional question with no numbers and nothing to build.
export function isSimpleQuestion(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 160 || /\n/.test(t) || /\d/.test(t)) return false;
  if (BUILD_WORDS.test(t)) return false;
  return QUESTION_START.test(t) || t.endsWith("?");
}

// A question about a model already in the conversation.
export function isModelQuestion(messages) {
  const t = lastUser(messages);
  const earlierModel = messages.slice(0, -1).some((m) => m.role === "assistant" && /\b(enterprise value|implied share price|IRR|MOIC|LTV|post-money|ownership|terminal value)\b/i.test(m.content || ""));
  return earlierModel && MODEL_REF.test(t) && (QUESTION_START.test(t.trim()) || t.trim().endsWith("?"));
}

export function chatTask(messages, { learn = false, engine = "general", inLesson = false } = {}) {
  if (inLesson) return "model-question";
  if (engine !== "general") return "engine-extract";
  const text = lastUser(messages);
  if (learn) return isSimpleQuestion(text) ? "learn-short" : "learn-lesson";
  if (isModelQuestion(messages)) return "model-question";
  return isSimpleQuestion(text) ? "chat-simple" : "build-model";
}
