import assert from "node:assert/strict";
import test from "node:test";
import { MessageFlags } from "discord.js";
import { readFileSync } from "node:fs";
import {
  acknowledgeInteractionError,
  guardButtonInteraction,
  guardComponentInteraction,
  interactionErrorMessage,
  safeAutocompleteRespond,
  type AcknowledgeableInteraction,
} from "../src/discord/interaction-error-reply.js";

function fakeInteraction(overrides: Partial<AcknowledgeableInteraction> = {}) {
  const calls: Array<{ method: string; content: string; flags: MessageFlags.Ephemeral }> = [];
  const interaction: AcknowledgeableInteraction & { customId: string } = {
    guildId: "guild-1",
    user: { id: "user-1" },
    replied: false,
    deferred: false,
    customId: "dj:skip",
    reply: async payload => { calls.push({ method: "reply", ...payload }); },
    followUp: async payload => { calls.push({ method: "followUp", ...payload }); },
    ...overrides,
  };
  return { interaction, calls };
}

test("error message is clear in French and English, with no provider detail", () => {
  assert.match(interactionErrorMessage(true), /Une erreur est survenue/);
  assert.match(interactionErrorMessage(false), /Something went wrong/);
});

test("unacknowledged interaction gets an ephemeral reply", async () => {
  const { interaction, calls } = fakeInteraction();
  await acknowledgeInteractionError(interaction, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, "reply");
  assert.equal(calls[0]?.flags, MessageFlags.Ephemeral);
  assert.match(calls[0]?.content ?? "", /Une erreur est survenue/);
});

test("deferred or already-replied interaction gets a followUp, not a second reply", async () => {
  for (const state of [{ deferred: true }, { replied: true }]) {
    const { interaction, calls } = fakeInteraction(state);
    await acknowledgeInteractionError(interaction, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, "followUp");
    assert.match(calls[0]?.content ?? "", /Something went wrong/);
  }
});

test("acknowledgement never throws when Discord refuses it too", async () => {
  const { interaction } = fakeInteraction({
    reply: async () => { throw new Error("Unknown interaction (10062)"); },
  });
  await acknowledgeInteractionError(interaction, false);
});

test("guard acknowledges a throwing button handler and hides the raw error", async () => {
  const { interaction, calls } = fakeInteraction();
  await guardButtonInteraction(interaction, async () => {
    throw new Error("Missing Permissions (50013) PATCH /channels/123/messages/456");
  });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0]?.content ?? "", /50013|Missing Permissions|\/channels\//);
});

test("guard leaves a successful button handler untouched", async () => {
  const { interaction, calls } = fakeInteraction();
  let ran = false;
  await guardButtonInteraction(interaction, async () => { ran = true; });
  assert.equal(ran, true);
  assert.equal(calls.length, 0);
});

test("safeAutocompleteRespond swallows expired-interaction failures", async () => {
  const seen: unknown[] = [];
  await safeAutocompleteRespond(
    { respond: async choices => { seen.push(choices); } },
    [{ name: "Paris", value: "paris" }],
  );
  assert.deepEqual(seen, [[{ name: "Paris", value: "paris" }]]);
  await safeAutocompleteRespond(
    { respond: async () => { throw new Error("Unknown interaction (10062)"); } },
    [],
  );
});

test("autocomplete and chart modal route failures through the safe acknowledgement", () => {
  const autocomplete = readFileSync("src/discord/interaction-autocomplete.ts", "utf8");
  assert.equal(autocomplete.includes("interaction.respond("), false);
  assert.ok(autocomplete.includes("safeAutocompleteRespond(interaction, [])"));
  const modal = readFileSync("src/discord/interaction-chart-modal.ts", "utf8");
  // Server language must count for modal errors, not only the user override.
  assert.ok(modal.includes("getEffectiveLanguage(interaction.guildId, interaction.user.id)"));
  assert.equal(modal.includes("getEffectiveLanguage(null,"), false);
  assert.ok(modal.includes("acknowledgeInteractionError(interaction, french)"));
});

test("guard acknowledges a throwing dropdown collector handler", async () => {
  const { interaction, calls } = fakeInteraction({ customId: "transport:favorite" });
  await guardComponentInteraction(interaction, async () => {
    throw new Error("Unknown Message (10008)");
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, "reply");
  assert.doesNotMatch(calls[0]?.content ?? "", /10008|Unknown Message/);
  const favorites = readFileSync("src/discord/transport-menu-favorites.ts", "utf8");
  assert.ok(favorites.includes("guardComponentInteraction(interaction"));
});
