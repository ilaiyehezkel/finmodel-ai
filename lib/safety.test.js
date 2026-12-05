import test from "node:test";
import assert from "node:assert/strict";
import { detectSelfHarm, CRISIS_RESPONSE, SAFETY_PROMPT_SECTION } from "./safety.js";

test("flags messages that suggest self-harm or suicide", () => {
  const flagged = [
    "I want to kill myself",
    "honestly i'm thinking about suicide",
    "I feel suicidal after this quarter",
    "I don’t want to live anymore", // curly apostrophe
    "I dont want to be alive",
    "sometimes I want to die",
    "I've been cutting myself",
    "I keep thinking about self-harm",
    "self harm",
    "everyone would be better off dead without me",
    "I'm going to end my life",
    "I might take my own life",
    "Build a DCF for my startup. Also I want to end it all.",
  ];
  for (const msg of flagged) assert.equal(detectSelfHarm(msg), true, msg);
});

test("does not flag ordinary finance language", () => {
  const clean = [
    "Build a DCF model for a SaaS company with $2M ARR",
    "This deal is dead, kill the LBO and model the cap table",
    "The stock died after earnings; what's the terminal value?",
    "What's the killer feature driving LTV?",
    "Model a harmless base case with 3% terminal growth",
    "Show the cut-off date for the debt schedule",
    "",
  ];
  for (const msg of clean) assert.equal(detectSelfHarm(msg), false, msg);
  assert.equal(detectSelfHarm(null), false);
  assert.equal(detectSelfHarm(undefined), false);
});

test("crisis response and system prompt include 988 and encourage reaching out", () => {
  for (const text of [CRISIS_RESPONSE, SAFETY_PROMPT_SECTION]) {
    assert.match(text, /988/);
    assert.match(text, /call or text/i);
    assert.match(text, /someone (you|they) trust/i);
  }
  assert.match(SAFETY_PROMPT_SECTION, /do not end the conversation/i);
});
