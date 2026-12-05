import assert from "node:assert/strict";
import test from "node:test";
import {
  activeCorrections,
  canAccessPersonalCorrectionScope,
  canManageSharedCorrections,
  deleteCorrectionByNumber,
  extractExplicitCorrection,
  formatSharedCorrectionContext,
  selectCorrectionByNumber,
} from "../src/discord/ai-correction-memory-policy.js";

test("only a clear, unquoted factual correction becomes a memory candidate", () => {
  assert.equal(extractExplicitCorrection("Non, la date était le 12 février 2027, pas en 2003."), "la date était le 12 février 2027, pas en 2003.");
  assert.equal(extractExplicitCorrection("Tu t’es trompé, c’est 2027."), "c’est 2027.");
  assert.equal(extractExplicitCorrection("Correction : la capitale est Madrid."), "la capitale est Madrid.");

  for (const text of [
    "Tu es vraiment nul.",
    "Je préfère quand tu réponds plus court.",
    "Imagine que la date soit 2027.",
    "Il a dit « c’est 2027 », mais je ne sais pas.",
    "Non, il est né en 2003.",
    "Non, Gon est né en 2003.",
    "Selon Gon, la date est 2027.",
    "« Non, la capitale est Madrid. »",
    "Non, mon adresse est 12 rue Exemple.",
    "Correction : ma santé est meilleure.",
    "C’est faux ?",
  ]) {
    assert.equal(extractExplicitCorrection(text), null, text);
  }
});

test("correction entries are active only in the exact enabled-memory revision", () => {
  const entries = [
    { id: "current", text: "Claim", createdAt: "2026-12-05T10:00:00.000Z", memoryEpoch: "enabled-revision" },
    { id: "old", text: "Old claim", createdAt: "2026-12-05T09:00:00.000Z", memoryEpoch: "previous-revision" },
  ];
  assert.deepEqual(activeCorrections(entries, "enabled-revision").map((entry) => entry.id), ["current"]);
  assert.deepEqual(activeCorrections(entries, "disabled-revision"), []);
  assert.deepEqual(activeCorrections(entries, null), []);
});

test("personal correction access stays with the owner and server sharing needs Manage Server", () => {
  assert.equal(canAccessPersonalCorrectionScope("member-a", "member-a"), true);
  assert.equal(canAccessPersonalCorrectionScope("member-b", "member-a"), false);
  assert.equal(canManageSharedCorrections(true, true), true);
  assert.equal(canManageSharedCorrections(true, false), false);
  assert.equal(canManageSharedCorrections(false, true), false);
});

test("correction management selects only an existing numbered entry", () => {
  const entries = [{ id: "one" }, { id: "two" }];
  assert.equal(selectCorrectionByNumber(entries, "1")?.id, "one");
  assert.equal(selectCorrectionByNumber(entries, "2")?.id, "two");
  assert.equal(selectCorrectionByNumber(entries, "0"), null);
  assert.equal(selectCorrectionByNumber(entries, "3"), null);
  assert.equal(selectCorrectionByNumber(entries, "nope"), null);
});

test("deleting a correction removes it from subsequent memory context", async () => {
  const entries = [
    { id: "keep", text: "The meeting is on Friday", createdAt: "2026-12-05T10:00:00.000Z", memoryEpoch: "active" },
    { id: "delete", text: "It starts at 15:00", createdAt: "2026-12-05T09:00:00.000Z", memoryEpoch: "active" },
  ];
  const persisted = new Map(entries.map((entry) => [entry.id, entry]));
  const result = await deleteCorrectionByNumber(entries, "2", async (id) => persisted.delete(id));
  assert.deepEqual(result, { found: true, deleted: true });
  assert.deepEqual(activeCorrections([...persisted.values()], "active").map((entry) => entry.id), ["keep"]);
});

test("shared correction context shows server scope, source author, and unverified status", () => {
  const context = formatSharedCorrectionContext([{
    text: "The meeting is in 2027",
    authorId: "member-42",
    authorName: "Max",
    sourceUrl: "https://discord.com/channels/guild/channel/message",
  }]);
  assert.match(context, /server-shared corrections/);
  assert.match(context, /Max/);
  assert.match(context, /member-42/);
  assert.match(context, /https:\/\/discord\.com\/channels\/guild\/channel\/message/);
  assert.match(context, /unverified/);
});
