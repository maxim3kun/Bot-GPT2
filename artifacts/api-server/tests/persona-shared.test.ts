import { test } from "node:test";
import assert from "node:assert/strict";
import type { AiPersonaRecord } from "../src/lib/db.js";
import {
  buildAdoptedPersona, galleryPage, normalizePersonaTone, publishPersonaRecord, recordAdoption,
  parisDateKey, personaOfTheDay, reportPersonaRecord, topSharedPersonas, unpublishPersonaRecord,
} from "../src/discord/ai-persona-shared-policy.js";

const source: AiPersonaRecord = {
  id: "source-id", ownerId: "creator", guildId: "guild-a", authorizedGuildIds: ["guild-a"],
  name: "Azumi", description: "Une amie drôle", profile: "Profil", visualDescription: "Cheveux bleus",
  visualSeed: 42, visibility: "public", avatarConsent: true, customAvatarBase64: "secret-avatar",
  generatedAvatarBase64: "generated", avatarCdnUrl: "https://example.invalid/a.png",
  knowledgeSummaries: ["secret"], knowledgeMemories: [{ messageId: "m1", summary: "secret", interestScore: 9, createdAt: "2026-01-01" }],
  learnedMessageIds: ["m1"], processedMessageIds: ["m1"],
  userLearning: [{ userId: "u1", learningConsent: true, knowledgeMemories: [], processedMessageIds: ["m1"], messagesAnalyzedTotal: 3, stylePreferences: {}, updatedAt: "2026-01-01" }],
  messagesAnalyzedTotal: 99, learningConsent: true, ttsVoiceId: "voice",
  createdAt: "2026-01-01", updatedAt: "2026-01-01",
};

test("publish is opt-in and unpublish keeps the persona", () => {
  assert.equal(source.shared, undefined);
  const published = publishPersonaRecord(source, "2026-12-11T00:00:00.000Z", "warm");
  assert.equal(published.shared?.publishedAt, "2026-12-11T00:00:00.000Z");
  assert.equal(published.shared?.tone, "warm");
  const unpublished = unpublishPersonaRecord(published, "2026-12-12T00:00:00.000Z");
  assert.equal(unpublished.shared, undefined);
  assert.equal(unpublished.name, "Azumi");
});

test("adoption copies only creative fields and resets private state", () => {
  const published = publishPersonaRecord(source, "2026-12-11T00:00:00.000Z", "warm");
  const adopted = buildAdoptedPersona(published, "adopter", "guild-b", "new-id", "2026-12-12T00:00:00.000Z", 7);
  assert.equal(adopted.ownerId, "adopter");
  assert.equal(adopted.guildId, "guild-b");
  assert.equal(adopted.visibility, "public");
  assert.equal(adopted.name, "Azumi");
  assert.equal(adopted.description, source.description);
  assert.equal(adopted.profile, source.profile);
  assert.equal(adopted.visualDescription, source.visualDescription);
  assert.equal(adopted.shared, undefined);
  assert.equal(adopted.customAvatarBase64, undefined);
  assert.equal(adopted.generatedAvatarBase64, undefined);
  assert.equal(adopted.avatarConsent, false);
  assert.equal(adopted.learningConsent, false);
  assert.deepEqual(adopted.knowledgeSummaries, []);
  assert.deepEqual(adopted.knowledgeMemories, []);
  assert.deepEqual(adopted.learnedMessageIds, []);
  assert.deepEqual(adopted.processedMessageIds, []);
  assert.deepEqual(adopted.userLearning, []);
  assert.equal(adopted.messagesAnalyzedTotal, 0);
  assert.equal(adopted.ttsVoiceId, undefined);
  assert.equal(adopted.authorizedGuildIds, undefined);
});

test("reports are deduplicated per reporter and require publication", () => {
  const unpublished = reportPersonaRecord(source, "u1", "spam", "2026-12-11T00:00:00.000Z");
  assert.equal(unpublished.added, false);
  const published = publishPersonaRecord(source, "2026-12-11T00:00:00.000Z");
  const first = reportPersonaRecord(published, "u1", "spam", "2026-12-11T01:00:00.000Z");
  assert.equal(first.added, true);
  const second = reportPersonaRecord(first.persona, "u1", "again", "2026-12-11T02:00:00.000Z");
  assert.equal(second.added, false);
  assert.equal(second.persona.shared?.reports?.length, 1);
});

test("gallery pagination is bounded", () => {
  const items = Array.from({ length: 12 }, (_, index) => index);
  assert.deepEqual(galleryPage(items, 0, 5).items, [0, 1, 2, 3, 4]);
  assert.deepEqual(galleryPage(items, 99, 5), { items: [10, 11], page: 2, pageCount: 3 });
  assert.deepEqual(galleryPage([], 3, 5), { items: [], page: 0, pageCount: 1 });
});

test("tone choices accept number, FR, EN and free text", () => {
  assert.equal(normalizePersonaTone("1"), "warm");
  assert.equal(normalizePersonaTone("Drôle"), "funny");
  assert.equal(normalizePersonaTone("calm"), "calm");
  assert.equal(normalizePersonaTone("mystérieux et doux"), "mystérieux et doux");
});

test("adoptions are counted retrocompatibly and top ranking sorts by adoptions", () => {
  const published = publishPersonaRecord(source, "2026-12-11T00:00:00.000Z");
  assert.equal(published.shared?.adoptions, 0);
  const once = recordAdoption(published, "2026-12-11T01:00:00.000Z");
  const twice = recordAdoption(once, "2026-12-11T02:00:00.000Z");
  assert.equal(twice.shared?.adoptions, 2);
  assert.equal(recordAdoption(source, "2026-12-11T01:00:00.000Z").shared, undefined);
  const other = { ...publishPersonaRecord({ ...source, id: "other", name: "B" }, "2026-12-10T00:00:00.000Z") };
  const top = topSharedPersonas([other, twice, source], 10);
  assert.deepEqual(top.map((persona) => persona.id), ["source-id", "other"]);
});

test("persona of the day is deterministic, order-independent and rotates", () => {
  const gallery = ["a", "b", "c", "d", "e"].map((id) =>
    publishPersonaRecord({ ...source, id, name: id.toUpperCase() }, "2026-12-11T00:00:00.000Z"));
  const pick = personaOfTheDay(gallery, "2026-12-11");
  assert.ok(pick);
  assert.equal(personaOfTheDay([...gallery].reverse(), "2026-12-11")?.id, pick.id);
  const picks = new Set(Array.from({ length: 14 }, (_, day) =>
    personaOfTheDay(gallery, `2026-12-${String(day + 1).padStart(2, "0")}`)?.id));
  assert.ok(picks.size > 1, "rotation should feature different personas over two weeks");
  assert.equal(personaOfTheDay([source], "2026-12-11"), null);
  assert.equal(personaOfTheDay([], "2026-12-11"), null);
  assert.match(parisDateKey(new Date("2026-12-11T23:30:00.000Z")), /^2026-12-12$/);
});
