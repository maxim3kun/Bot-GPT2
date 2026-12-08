import assert from "node:assert/strict";
import test from "node:test";
import { parseVoiceMessageIntent, parseVoiceTimerIntent } from "../src/discord/voice-action-intent.js";

test("Voice timer requests preserve the duration and private label", () => {
  assert.deepEqual(parseVoiceTimerIntent("Lance un minuteur dans 20 minutes pour sortir le gâteau"), {
    kind: "create",
    duration: "20m",
    title: "sortir le gâteau",
  });
  assert.deepEqual(parseVoiceTimerIntent("Démarre un timer de 2 heures"), {
    kind: "create",
    duration: "2h",
    title: "Minuteur",
  });
});

test("Voice timer cancellation requires an exact timer ID", () => {
  assert.deepEqual(parseVoiceTimerIntent("Annule le minuteur A1B2C3"), {
    kind: "cancel",
    id: "A1B2C3",
  });
  assert.deepEqual(parseVoiceTimerIntent("Annule mon minuteur"), { kind: "invalid" });
});

test("Voice public messages use only the requested current or associated channel", () => {
  assert.deepEqual(parseVoiceMessageIntent("Envoie un message dans le salon courant : La réunion commence."), {
    kind: "channel",
    destination: "current",
    content: "La réunion commence.",
  });
  assert.deepEqual(parseVoiceMessageIntent("Publie une annonce dans le salon vocal disant Bonjour à tous."), {
    kind: "channel",
    destination: "voice",
    content: "Bonjour à tous.",
  });
  assert.deepEqual(parseVoiceMessageIntent("Écris un message dans le salon associé au vocal : Le test est terminé."), {
    kind: "channel",
    destination: "voice",
    content: "Le test est terminé.",
  });
});

test("Voice private messages distinguish the requester from a named member", () => {
  assert.deepEqual(parseVoiceMessageIntent("Envoie-moi un MP : Je suis en retard."), {
    kind: "self-dm",
    content: "Je suis en retard.",
  });
  assert.deepEqual(parseVoiceMessageIntent("Envoie un MP à Alice : Je serai en retard."), {
    kind: "member-dm",
    targetName: "Alice",
    content: "Je serai en retard.",
  });
  assert.deepEqual(parseVoiceMessageIntent("Écris-moi un message privé : J’arrive."), {
    kind: "self-dm",
    content: "J’arrive.",
  });
});

test("Unclear requests to send messages are rejected rather than guessed", () => {
  assert.deepEqual(parseVoiceMessageIntent("Envoie un message dans le salon courant"), { kind: "invalid" });
  assert.deepEqual(parseVoiceTimerIntent("Lance un minuteur de plusieurs heures"), { kind: "invalid" });
});
