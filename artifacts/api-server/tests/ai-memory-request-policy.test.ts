import assert from "node:assert/strict";
import test from "node:test";
import { parseExplicitMemoryRequest } from "../src/discord/ai-memory-request-policy.js";

test("an explicit French memory request defaults to the author's private memory", () => {
  assert.deepEqual(parseExplicitMemoryRequest("mémorise que je préfère les réponses courtes"), {
    scope: "member",
    text: "je préfère les réponses courtes",
  });
  assert.deepEqual(parseExplicitMemoryRequest("  Souviens-toi que j'aime le foot  "), {
    scope: "member",
    text: "j'aime le foot",
  });
});

test("an explicit request can target shared server context", () => {
  assert.deepEqual(parseExplicitMemoryRequest("mémorise pour le serveur que le salon général est réservé au français"), {
    scope: "server",
    text: "le salon général est réservé au français",
  });
  assert.deepEqual(parseExplicitMemoryRequest("remember for the server that announcements are in #news"), {
    scope: "server",
    text: "announcements are in #news",
  });
});

test("ordinary discussion is not mistaken for a save instruction", () => {
  assert.equal(parseExplicitMemoryRequest("Est-ce que tu peux mémoriser mes préférences ?"), null);
  assert.equal(parseExplicitMemoryRequest("mémorise"), null);
  assert.equal(parseExplicitMemoryRequest("oublie cette information"), null);
});
