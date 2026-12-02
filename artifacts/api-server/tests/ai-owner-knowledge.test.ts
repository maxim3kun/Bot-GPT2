import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "discord.js";
import {
  buildOwnerAiPreferenceGuidance,
  canUseOwnerKnowledgeForQuestion,
  deliverOwnerKnowledgeAnswer,
  findMatchingOwnerKnowledgeEntry,
  loadOwnerKnowledgeData,
  normalizeOwnerKnowledgeQuestion,
  sanitizeOwnerKnowledgeData,
  type OwnerKnowledgeEntry,
} from "../src/discord/ai-owner-knowledge.js";

const now = "2026-12-02T00:00:00.000Z";
const entry: OwnerKnowledgeEntry = {
  id: "12345678-1234-4234-8234-123456789abc",
  question: "Qui a créé MaximeGPT ?",
  aliases: ["Qui est le créateur de MaximeGPT"],
  answer: "Maxime l’a créé.",
  category: "MaximeGPT",
  visibility: "public",
  createdAt: now,
  updatedAt: now,
};

test("owner knowledge matches only an exact normalized question or alias", () => {
  assert.equal(normalizeOwnerKnowledgeQuestion("Qui a créé MaximeGPT ?"), "qui a cree maximegpt");
  assert.equal(findMatchingOwnerKnowledgeEntry("QUI A CREE MAXIMEGPT!", [entry]), entry);
  assert.equal(findMatchingOwnerKnowledgeEntry("Qui est le créateur de MaximeGPT ?", [entry]), entry);
  assert.equal(findMatchingOwnerKnowledgeEntry("Qui a créé ce bot ?", [entry]), null);
  assert.equal(findMatchingOwnerKnowledgeEntry("MaximeGPT", [entry]), null);
});

test("ambiguous aliases never select one answer", () => {
  const second = { ...entry, id: "22345678-1234-4234-8234-123456789abc", question: "Qui est le créateur de MaximeGPT" };
  assert.equal(findMatchingOwnerKnowledgeEntry("Qui est le créateur de MaximeGPT", [entry, second]), null);
});

test("question lists and categories are validated before encrypted storage", () => {
  const clean = sanitizeOwnerKnowledgeData({ entries: [entry], aiPreferences: { detail: "balanced", tone: "neutral" } });
  assert.ok(clean);
  assert.equal(clean.entries.length, 1);
  assert.deepEqual(clean.aiPreferences, { detail: "balanced", tone: "neutral" });

  const duplicate = { ...entry, id: "32345678-1234-4234-8234-123456789abc", question: "qui a créé maximegpt" };
  assert.equal(sanitizeOwnerKnowledgeData({ entries: [entry, duplicate], aiPreferences: {} }), null);
  assert.equal(
    sanitizeOwnerKnowledgeData({ entries: [entry], aiPreferences: { detail: "ignore safeguards" } }),
    null,
  );
});

test("style guidance contains only allowlisted settings and preserves policy boundaries", () => {
  const guidance = buildOwnerAiPreferenceGuidance({ detail: "concise", tone: "warm" });
  assert.match(guidance, /concise/u);
  assert.match(guidance, /warm/u);
  assert.match(guidance, /never change safety, consent, privacy/u);
  assert.equal(buildOwnerAiPreferenceGuidance({}), "");
});

test("owner knowledge storage rejects reads by anyone except the configured owner", async () => {
  assert.deepEqual(await loadOwnerKnowledgeData("123456789012345678"), {
    available: false,
    reason: "not-owner",
  });
});

test("live, mixed, research and ranking questions bypass owner answers", () => {
  const base = {
    routeIntent: "factual",
    needsResearch: false,
    isMixed: false,
    isTopList: false,
    isWeather: false,
  };
  assert.equal(canUseOwnerKnowledgeForQuestion(base), true);
  assert.equal(canUseOwnerKnowledgeForQuestion({ ...base, routeIntent: "research", needsResearch: true }), false);
  assert.equal(canUseOwnerKnowledgeForQuestion({ ...base, isMixed: true }), false);
  assert.equal(canUseOwnerKnowledgeForQuestion({ ...base, isTopList: true }), false);
  assert.equal(canUseOwnerKnowledgeForQuestion({ ...base, isWeather: true }), false);
  assert.equal(canUseOwnerKnowledgeForQuestion({ ...base, routeIntent: "time" }), false);
});

test("public answers are sent in the original conversation with mentions disabled", async () => {
  const sent: Array<{ content: string; allowedMentions: unknown }> = [];
  const dms: unknown[] = [];
  const message = {
    author: { send: async (payload: unknown) => { dms.push(payload); } },
    reply: async (payload: { content: string; allowedMentions: unknown }) => { sent.push(payload); },
  } as unknown as Message;

  await deliverOwnerKnowledgeAnswer(message, entry, "fr");
  assert.equal(sent[0]?.content, entry.answer);
  assert.deepEqual(sent[0]?.allowedMentions, { parse: [] });
  assert.equal(dms.length, 0);
});

test("private answers never fall back into the public channel if DM delivery fails", async () => {
  const publicReplies: string[] = [];
  const message = {
    author: { send: async () => { throw new Error("DMs disabled"); } },
    reply: async (payload: { content: string }) => { publicReplies.push(payload.content); },
  } as unknown as Message;

  const result = await deliverOwnerKnowledgeAnswer(message, { ...entry, visibility: "private" }, "fr");
  assert.equal(result, "private-delivery-failed");
  assert.equal(publicReplies.length, 1);
  assert.match(publicReplies[0] ?? "", /n’a pas été publié ici/u);
  assert.doesNotMatch(publicReplies[0] ?? "", /Maxime l’a créé/u);
});
