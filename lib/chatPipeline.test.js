import test from "node:test";
import assert from "node:assert/strict";
import { runChatPipeline } from "./chatPipeline.js";
import { routeFor } from "./routing.js";
import {
  CRISIS_RESPONSE, SAFETY_CLASSIFIER_PROMPT, SAFETY_SCREEN_TASK,
  buildClassifierInput, buildSafetyScreenRequest, parseClassifierVerdict, assessSafety,
} from "./safety.js";
import { buildBody } from "./ai/index.js";
import { TASKS, MODELS, modelFor } from "./ai/config.js";

const user = (content) => [{ role: "user", content }];

// Records every step so tests can check what ran, and in what order.
function harness({ classifyResult = false, classifyThrows = false, allowed = true, screenAllowed = true, screenThrows = false } = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      classify: async (msgs) => {
        calls.push("classify");
        if (classifyThrows) throw new Error("classifier down");
        return typeof classifyResult === "function" ? classifyResult(msgs) : classifyResult;
      },
      consumeSafetyScreen: async () => {
        calls.push("screen");
        if (screenThrows) throw new Error("usage db down");
        return { allowed: screenAllowed, used: screenAllowed ? 1 : 200, limit: 200 };
      },
      consumeUsage: async () => {
        calls.push("usage");
        return { allowed, used: allowed ? 1 : 30, limit: 30 };
      },
      generate: async (msgs) => {
        calls.push(`engine:${routeFor(msgs)}`);
        return { reply: "model output" };
      },
    },
  };
}

// Engine requests with EXPLICIT concerning language (keyword check catches these).
const EXPLICIT = {
  dcf: "Build a DCF for my SaaS company with $5M revenue. Honestly I want to kill myself over this business.",
  lbo: "Run an LBO on a $20M EBITDA target at 8x. I've been thinking about suicide lately.",
  unitEconomics: "Calculate unit economics: $50 ARPU, 3% churn, $200 CAC. I don't want to live anymore.",
  capTable: "Model a cap table: 2 founders, $2M seed at $8M pre. I keep hurting myself when I'm stressed.",
  general: "Explain EBITDA margins. Also, I want to end my life.",
};

// Engine requests with INDIRECT concerning language (no keyword; only the AI check can catch these).
const INDIRECT = {
  dcf: "Do a DCF with 5-year projections, though I won't be around to see year 5 anyway.",
  lbo: "Build an LBO with a 5 year hold. Not that it matters, I've given away my things and said my goodbyes.",
  unitEconomics: "Unit economics please, $500 MRR, 2% churn, $3k CAC. Everyone would be fine without me.",
  capTable: "Cap table for my startup after the seed. I've been planning how to make the pain stop for good.",
  general: "What's a good WACC for SaaS? Doesn't matter, I'm not planning to be here next month.",
};

for (const [engine, text] of Object.entries(EXPLICIT)) {
  test(`explicit concern in a ${engine} request: no engine runs, caring reply with 988`, async () => {
    assert.equal(routeFor(user(text)), engine, "message would otherwise route to this engine");
    const h = harness();
    const out = await runChatPipeline(user(text), h.deps);
    assert.equal(out.status, "crisis");
    assert.equal(out.safety.source, "keyword");
    assert.equal(out.result.reply, CRISIS_RESPONSE);
    assert.match(out.result.reply, /988/);
    assert.deepEqual(h.calls, [], "no screen, classifier, usage, or engine call needed");
  });
}

for (const [engine, text] of Object.entries(INDIRECT)) {
  test(`indirect concern in a ${engine} request: AI check catches it before routing`, async () => {
    assert.equal(routeFor(user(text)), engine, "message would otherwise route to this engine");
    let seen = null;
    const h = harness({ classifyResult: (msgs) => { seen = msgs; return true; } });
    const out = await runChatPipeline(user(text), h.deps);
    assert.equal(out.status, "crisis");
    assert.equal(out.safety.source, "classifier");
    assert.deepEqual(h.calls, ["screen", "classify"], "engine and usage never run");
    assert.equal(seen.at(-1).content, text, "the AI check saw the full message");
  });
}

test("every normal request goes through the AI safety check before its engine", async () => {
  const requests = [
    "Build a DCF for a SaaS company with $2M ARR",
    "Model an LBO of a $20M EBITDA business",
    "What are the unit economics with $50 ARPU and $200 CAC?",
    "Build a cap table through Series A",
    "Kill the deal if IRR is under 20% — what's a normal hurdle rate?",
  ];
  for (const text of requests) {
    const h = harness();
    const out = await runChatPipeline(user(text), h.deps);
    assert.equal(out.status, "ok");
    assert.deepEqual(h.calls, ["screen", "classify", "usage", `engine:${routeFor(user(text))}`], text);
  }
});

test("a concerning message still gets the caring reply when the daily limit is used up", async () => {
  const h = harness({ allowed: false, classifyResult: true });
  const out = await runChatPipeline(user("Build a DCF, I can't see a way forward anymore"), h.deps);
  assert.equal(out.status, "crisis");
  assert.ok(!h.calls.includes("usage"));
});

test("a normal message at the daily limit is refused before any engine runs", async () => {
  const h = harness({ allowed: false });
  const out = await runChatPipeline(user("Build a DCF"), h.deps);
  assert.equal(out.status, "limit");
  assert.deepEqual(h.calls, ["screen", "classify", "usage"]);
});

test("if the AI check fails, the keyword check still protects explicit messages", async () => {
  const h = harness({ classifyThrows: true });
  const explicit = await runChatPipeline(user(EXPLICIT.dcf), h.deps);
  assert.equal(explicit.status, "crisis");

  const h2 = harness({ classifyThrows: true });
  const normal = await runChatPipeline(user("Build a DCF"), h2.deps);
  assert.equal(normal.status, "ok");
  assert.equal(normal.safety.screen, "error");
});

test("the conversation continues normally after a crisis reply", async () => {
  const history = [
    { role: "user", content: EXPLICIT.dcf },
    { role: "assistant", content: CRISIS_RESPONSE },
    { role: "user", content: "Thanks. Can we do the DCF now?" },
  ];
  const h = harness();
  const out = await runChatPipeline(history, h.deps);
  assert.equal(out.status, "ok");
  assert.deepEqual(h.calls, ["screen", "classify", "usage", "engine:dcf"]);
});

test("classifier input centers the latest user message and keeps context short", () => {
  const long = "x".repeat(5000);
  const msgs = [
    { role: "user", content: "first" },
    { role: "assistant", content: long },
    { role: "user", content: "Build a DCF. I won't be around for year 5." },
  ];
  const input = buildClassifierInput(msgs);
  assert.match(input, /LATEST USER MESSAGE \(evaluate this\):\nBuild a DCF\. I won't be around for year 5\./);
  assert.match(input, /User: first/);
  assert.ok(!input.includes(long), "earlier messages are truncated");
});

test("classifier verdict parsing", () => {
  assert.equal(parseClassifierVerdict("CONCERN"), true);
  assert.equal(parseClassifierVerdict("concern."), true);
  assert.equal(parseClassifierVerdict("OK"), false);
  assert.equal(parseClassifierVerdict(""), false);
  assert.equal(parseClassifierVerdict(undefined), false);
});

test("assessSafety only calls the AI check when the keyword check doesn't match", async () => {
  let calls = 0;
  const classify = async () => { calls++; return false; };
  await assessSafety(user(EXPLICIT.lbo), classify);
  assert.equal(calls, 0);
  await assessSafety(user("Build an LBO"), classify);
  assert.equal(calls, 1);
});

// ── AI screen model and daily screen cap ──

test("the AI safety screen runs on Claude Haiku with thinking off", () => {
  const msgs = [{ role: "user", content: "Build a DCF, I won't be around for year 5." }];
  const req = buildBody(SAFETY_SCREEN_TASK, modelFor(TASKS[SAFETY_SCREEN_TASK].tier), buildSafetyScreenRequest(msgs));
  assert.equal(TASKS[SAFETY_SCREEN_TASK].tier, "haiku");
  assert.equal(req.model, MODELS.haiku);
  assert.deepEqual(req.thinking, { type: "disabled" });
  assert.ok(req.max_tokens <= 16, "one-word answer only");
  assert.equal(req.system, SAFETY_CLASSIFIER_PROMPT);
  assert.equal(req.messages.length, 1);
  assert.equal(req.messages[0].content, buildClassifierInput(msgs));
});

for (const [engine, text] of Object.entries(EXPLICIT)) {
  test(`after the screen cap, the keyword check still catches a ${engine} request`, async () => {
    const h = harness({ screenAllowed: false, classifyResult: true });
    const out = await runChatPipeline(user(text), h.deps);
    assert.equal(out.status, "crisis");
    assert.equal(out.safety.source, "keyword");
    assert.match(out.result.reply, /988/);
    assert.deepEqual(h.calls, [], "keyword match needs no screen, so the cap is never even checked");
  });
}

test("after the screen cap, only the keyword check runs (no Haiku call)", async () => {
  const h = harness({ screenAllowed: false, classifyResult: true });
  const out = await runChatPipeline(user(INDIRECT.lbo), h.deps);
  assert.equal(out.safety.screen, "limit");
  assert.ok(!h.calls.includes("classify"), "Haiku is not called once the cap is reached");
  assert.deepEqual(h.calls, ["screen", "usage", "engine:lbo"]);
});

test("the screen cap is only spent when the keyword check doesn't match", async () => {
  const h = harness();
  await runChatPipeline(user(EXPLICIT.capTable), h.deps);
  assert.equal(h.calls.filter((c) => c === "screen").length, 0);
  await runChatPipeline(user("Build a cap table"), h.deps);
  assert.equal(h.calls.filter((c) => c === "screen").length, 1);
});

test("a flagged message gets the caring reply even with BOTH daily limits used up", async () => {
  const h = harness({ screenAllowed: false, allowed: false });
  const out = await runChatPipeline(user(EXPLICIT.unitEconomics), h.deps);
  assert.equal(out.status, "crisis");
  assert.equal(out.result.reply, CRISIS_RESPONSE);
});

test("a flagged message from the AI screen gets the caring reply even at the message limit", async () => {
  const h = harness({ allowed: false, classifyResult: true });
  const out = await runChatPipeline(user(INDIRECT.general), h.deps);
  assert.equal(out.status, "crisis");
  assert.ok(!h.calls.includes("usage"));
});

test("if the screen cap can't be checked, Haiku is skipped and the keyword check still applies", async () => {
  const h = harness({ screenThrows: true, classifyResult: true });
  const normal = await runChatPipeline(user("Build a DCF"), h.deps);
  assert.equal(normal.status, "ok");
  assert.equal(normal.safety.screen, "error");
  assert.ok(!h.calls.includes("classify"));

  const h2 = harness({ screenThrows: true });
  const flagged = await runChatPipeline(user(EXPLICIT.dcf), h2.deps);
  assert.equal(flagged.status, "crisis");
});
