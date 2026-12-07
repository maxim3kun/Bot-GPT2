import assert from "node:assert/strict";
import test from "node:test";
import type { Collection } from "mongodb";
import {
  isReservedCustomCommandName,
  normalizeCustomCommandName,
  normalizeCustomCommandResponse,
  parseCustomCommandAction,
  parseCustomCommandActionDefinition,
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
  enabled?: boolean;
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
    updateOne: async (filter: { _id: string }, update: { $set: Partial<TestDocument> }) => {
      const previous = documents.get(filter._id);
      if (previous) documents.set(filter._id, { ...previous, ...update.$set });
      else if ("encryptedData" in update.$set && update.$set.botKey && update.$set.commandKey) {
        documents.set(filter._id, { ...update.$set, _id: filter._id } as TestDocument);
      }
      return { acknowledged: true, matchedCount: previous ? 1 : 0, modifiedCount: 1, upsertedCount: previous ? 0 : 1, upsertedId: filter._id };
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
    type: "text",
    response: "Hello | welcome!",
    enabled: true,
  });
  assert.equal(parseCustomCommandDefinition("welcome"), null);
  assert.equal(isReservedCustomCommandName("admin"), true);
  assert.equal(isReservedCustomCommandName("welcome-custom"), false);
  assert.deepEqual(parseCustomCommandActionDefinition("welcome | minesweeper | easy"), {
    name: "welcome",
    type: "action",
    action: { kind: "game", game: "minesweeper", difficulty: "easy" },
    enabled: true,
  });
  assert.equal(parseCustomCommandActionDefinition("welcome | minesweeper | insane"), null);
  assert.equal(parseCustomCommandActionDefinition("welcome | play_shell | rm -rf /"), null);
  assert.equal(parseCustomCommandAction({ kind: "announcement", content: "Bonjour @everyone" })?.kind, "announcement");
  assert.equal(parseCustomCommandAction({ kind: "announcement", content: "", arbitrary: "value" }), null);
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
    type: "text",
    response: "Bonjour !",
    enabled: true,
  });
  assert.deepEqual(parseNaturalCustomCommandRequest("Peux-tu créer une nouvelle commande bienvenue qui dit Welcome!"), {
    name: "bienvenue",
    type: "text",
    response: "Welcome!",
    enabled: true,
  });
  assert.deepEqual(parseNaturalCustomCommandRequest("Crée une commande !demineur qui lance le démineur en facile"), {
    name: "demineur",
    type: "action",
    action: { kind: "game", game: "minesweeper", difficulty: "easy" },
    enabled: true,
  });
  assert.deepEqual(parseNaturalCustomCommandRequest("Crée une commande !annonce qui publie « Réunion à 18 h »"), {
    name: "annonce",
    type: "action",
    action: { kind: "announcement", content: "Réunion à 18 h" },
    enabled: true,
  });
  assert.equal(parseNaturalCustomCommandRequest("Crée une commande qui répond Bonjour"), null);
  assert.equal(parseNaturalCustomCommandRequest("Tu devrais créer une commande salut"), null);
  assert.equal(parseNaturalCustomCommandRequest("Crée une commande !run qui lance `!admin`"), null);
});

test("custom command replies are encrypted, persistent, and isolated by bot", async () => {
  const { store, documents } = createStoreFixture();
  assert.equal(await store.save("bot-a", { name: "welcome", response: "Welcome!" }), "saved");
  assert.equal([...documents.values()][0]!.encryptedData.includes("Welcome!"), false);
  assert.deepEqual(await store.get("bot-a", "WELCOME"), { name: "welcome", type: "text", response: "Welcome!", enabled: true });
  assert.equal(await store.get("bot-b", "welcome"), null);
  assert.deepEqual(await store.list("bot-a"), [{ name: "welcome", type: "text", response: "Welcome!", enabled: true }]);
  assert.equal(await store.remove("bot-a", "welcome"), true);
  assert.equal(await store.get("bot-a", "welcome"), null);
});

test("action definitions are encrypted and enable state changes take effect immediately", async () => {
  const { store, documents } = createStoreFixture();
  const action = {
    name: "announce",
    type: "action" as const,
    action: { kind: "announcement" as const, content: "Réunion dans dix minutes." },
  };
  assert.equal(await store.save("bot-a", action), "saved");
  const stored = [...documents.values()][0]!;
  assert.equal(stored.encryptedData.includes("Réunion"), false);
  assert.deepEqual(await store.get("bot-a", "announce"), {
    ...action,
    enabled: true,
  });
  assert.equal(await store.setEnabled("bot-a", "announce", false), "updated");
  assert.equal((await store.get("bot-a", "announce"))?.enabled, false);
  assert.equal(await store.setEnabled("bot-a", "missing", false), "missing");
  assert.equal(await store.setEnabled("bot-a", "announce", true), "updated");
  assert.equal((await store.get("bot-a", "announce"))?.enabled, true);
});

test("custom command store enforces its count limit and supports edits", async () => {
  const { store } = createStoreFixture();
  for (let index = 0; index < 50; index += 1) {
    assert.equal(await store.save("bot-a", { name: `cmd${index}`, response: `reply ${index}` }), "saved");
  }
  assert.equal(await store.save("bot-a", { name: "cmd0", response: "updated reply" }), "saved");
  assert.equal(await store.save("bot-a", { name: "extra", response: "one too many" }), "limit");
  assert.deepEqual(await store.get("bot-a", "cmd0"), {
    name: "cmd0", type: "text", response: "updated reply", enabled: true,
  });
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
