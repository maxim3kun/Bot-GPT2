import test from "node:test";
import assert from "node:assert/strict";
import type { Message } from "discord.js";
import type OpenAI from "openai";
import { clarifyAmbiguousTransportRequest, isTransportTriageCandidate, triageTransportIntent } from "../src/discord/ai-intent-triage.js";

test("transport triage is limited to broad explicit requests", () => {
  for (const text of ["transport", "J’aime bien les transports", "I like the bus", "bus 601 Amiens",
    "Montre les horaires du métro à Paris", "Quel trajet de Dugommier à Créteil ?",
    '"Aide-moi avec les transports"', "Explique comment chercher des horaires"]) {
    assert.equal(isTransportTriageCandidate(text), false, text);
  }
  for (const text of ["Aide-moi avec les transports", "Can you help me with public transport?",
    "Parle-moi du transport", "How can I use the bus?"]) {
    assert.equal(isTransportTriageCandidate(text), true, text);
  }
});

test("triage uses a bounded classifier request and accepts only its closed intent schema", async () => {
  let request: Record<string, unknown> | undefined;
  const fake = {
    chat: { completions: { create: async (value: Record<string, unknown>) => {
      request = value;
      return { choices: [{ message: { content: '{"intent":"journey","confidence":"high"}' } }] };
    } } },
  } as unknown as OpenAI;
  assert.deepEqual(await triageTransportIntent(fake, "Aide-moi avec les transports"), {
    intent: "journey", confidence: "high",
  });
  assert.equal(request?.model, "openai/gpt-oss-20b");
  assert.equal(request?.max_completion_tokens, 70);
  assert.equal(request?.temperature, 0);
});

test("invalid classifier output becomes low-confidence clarification, never a tool selection", async () => {
  for (const content of [
    '{"intent":"start_game","confidence":"high"}',
    '{"intent":"timetable","confidence":"certain"}',
    "not json",
  ]) {
    const fake = {
      chat: { completions: { create: async () => ({ choices: [{ message: { content } }] }) } },
    } as unknown as OpenAI;
    assert.deepEqual(await triageTransportIntent(fake, "Can you help with transport?"), {
      intent: "uncertain", confidence: "low",
    });
  }
});

test("clarification uses authorization before sending text to Groq and asks for missing route details", async () => {
  let calls = 0;
  const fake = {
    chat: { completions: { create: async () => {
      calls++;
      return { choices: [{ message: { content: '{"intent":"journey","confidence":"high"}' } }] };
    } } },
  } as unknown as OpenAI;
  const replies: string[] = [];
  const message = { reply: async (value: { content: string }) => { replies.push(value.content); } } as unknown as Message;
  assert.equal(await clarifyAmbiguousTransportRequest(message, "Aide-moi avec les transports", fake, "fr",
    async () => false), true);
  assert.equal(calls, 0);
  assert.equal(replies.length, 0);

  assert.equal(await clarifyAmbiguousTransportRequest(message, "Aide-moi avec les transports", fake, "fr",
    async () => true), true);
  assert.equal(calls, 1);
  assert.match(replies.at(-1)!, /D’où pars-tu et où veux-tu aller/);
});
