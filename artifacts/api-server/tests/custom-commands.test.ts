import assert from "node:assert/strict";
import test from "node:test";
import type { Collection } from "mongodb";
import {
  normalizeCustomCommandName,
  normalizeCustomCommandResponse,
  parseAiCustomCommandArgs,
  parseNaturalCustomCommandRequest,
  parseCustomCommandDefinition,
} from "../src/discord/custom-command-policy.js";
import { createCustomCommandStore } from "../src/discord/custom-command-store.js";

interface TestDocument {
  _id: string;
  botKey: string;
  commandKey: string;
  encryptedData: string;
  updatedAt: Date;
}

function createStoreFixture() {
  const documents = new Map<string, TestDocument>();
  const collection = {
    find: (filter: { botKey?: string }) => ({
      toArray: async () => [...documents.values()].filter((doc) => !filter.botKey || doc.botKey === filter.botKey),
    }),
    findOne: async (filter: { _id: string }) => documents.get(filter._id) ?? null,
    countDocuments: async (filter: { botKey: string }) =>
      [...documents.values()].filter((doc) => doc.botKey === filter.botKey).length,
    updateOne: async (filter: { _id: string }, update: { $set: Omit<TestDocument, "_id"> }) => {
      documents.set(filter._id, { ...update.$set, _id: filter._id });
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
    },
    deleteOne: async (filter: { _id: string }) => ({
      deletedCount: documents.delete(filter._id) ? 1 : 0,
    }),
  } as unknown as Collection<TestDocument>;
  const store = createCustomCommandStore({
    collection: () => collection,
    hash: (value) => `hash:${value}`,
    encrypt: (value) => Buffer.from(value).toString("base64"),
    decrypt: (value) => Buffer.from(value, "base64").toString("utf8"),
  });
  return { store, documents };
}

test("custom command names and response lengths are bounded", () => {
  assert.equal(normalizeCustomCommandName(" Hello-There "), "hello-there");
  assert.equal(normalizeCustomCommandName("not allowed"), null);
  assert.equal(normalizeCustomCommandName("with.dot"), null);
  assert.equal(normalizeCustomCommandName(""), null);
  assert.equal(normalizeCustomCommandResponse("  A fixed reply  "), "A fixed reply");
  assert.equal(normalizeCustomCommandResponse("x".repeat(1_501)), null);
  assert.deepEqual(parseCustomCommandDefinition("welcome | Hello | welcome!"), {
    name: "welcome",
    response: "Hello | welcome!",
  });
  assert.equal(parseCustomCommandDefinition("welcome"), null);
});

test("the AI command routes only explicit custom-command management requests", () => {
  assert.deepEqual(parseAiCustomCommandArgs(["command", "create", "welcome", "|", "Hi!"]), [
    "create", "welcome", "|", "Hi!",
  ]);
  assert.deepEqual(parseAiCustomCommandArgs(["create", "command", "welcome", "|", "Hi!"]), [
    "create", "welcome", "|", "Hi!",
  ]);
  assert.deepEqual(parseAiCustomCommandArgs(["commande"]), ["help"]);
  assert.equal(parseAiCustomCommandArgs(["create", "a", "song"]), null);
  assert.equal(parseAiCustomCommandArgs(["battle", "topic"]), null);
});

test("natural-language command creation requires a clear name and fixed reply", () => {
  assert.deepEqual(parseNaturalCustomCommandRequest("Crée une commande !salut qui répond « Bonjour ! »"), {
    name: "salut",
    response: "Bonjour !",
  });
  assert.deepEqual(parseNaturalCustomCommandRequest("Peux-tu créer une nouvelle commande bienvenue qui dit Welcome!"), {
    name: "bienvenue",
    response: "Welcome!",
  });
  assert.equal(parseNaturalCustomCommandRequest("Crée une commande qui répond Bonjour"), null);
  assert.equal(parseNaturalCustomCommandRequest("Tu devrais créer une commande salut"), null);
});

test("custom command replies are encrypted, persistent, and isolated by bot", async () => {
  const { store, documents } = createStoreFixture();
  assert.equal(await store.save("bot-a", { name: "welcome", response: "Welcome!" }), "saved");
  assert.equal([...documents.values()][0]!.encryptedData.includes("Welcome!"), false);
  assert.deepEqual(await store.get("bot-a", "WELCOME"), { name: "welcome", response: "Welcome!" });
  assert.equal(await store.get("bot-b", "welcome"), null);
  assert.deepEqual(await store.list("bot-a"), [{ name: "welcome", response: "Welcome!" }]);
  assert.equal(await store.remove("bot-a", "welcome"), true);
  assert.equal(await store.get("bot-a", "welcome"), null);
});

test("custom command store enforces its count limit and supports edits", async () => {
  const { store } = createStoreFixture();
  for (let index = 0; index < 50; index += 1) {
    assert.equal(await store.save("bot-a", { name: `cmd${index}`, response: `reply ${index}` }), "saved");
  }
  assert.equal(await store.save("bot-a", { name: "cmd0", response: "updated reply" }), "saved");
  assert.equal(await store.save("bot-a", { name: "extra", response: "one too many" }), "limit");
  assert.deepEqual(await store.get("bot-a", "cmd0"), { name: "cmd0", response: "updated reply" });
});

test("custom command storage fails explicitly when MongoDB is unavailable", async () => {
  const store = createCustomCommandStore({
    collection: () => null,
    hash: (value) => value,
    encrypt: (value) => value,
    decrypt: (value) => value,
  });
  assert.equal(await store.save("bot-a", { name: "hello", response: "Hi!" }), "unavailable");
  await assert.rejects(store.list("bot-a"), /unavailable/);
});
