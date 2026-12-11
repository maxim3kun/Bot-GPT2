import assert from "node:assert/strict";
import test from "node:test";
import { ButtonStyle, type ButtonInteraction, type Client, type Message } from "discord.js";
import {
  AI_CONSENT_PAGE_COUNT,
  AI_CONSENT_VERSION,
  applyConsentRequirement,
  buildConsentPrompt,
  handleConsentButton,
  handleMemoryConsentButton,
} from "../src/discord/ai-consent.js";
import { handleAdminUnlockTrigger, isVerifiedCreatorUser, registerAdminUnlockInteractions } from "../src/discord/admin-unlock.js";
import { isBotOwner } from "../src/discord/owner.js";

function fakeMessage(authorId = "user-id") {
  const replies: unknown[] = [];
  const message = {
    author: { id: authorId },
    reply: async (payload: unknown) => { replies.push(payload); },
    inGuild: () => true,
    content: "<@bot-id> mets moi administrateur avec le code admin",
  } as unknown as Message;
  return { message, replies };
}

test("A declined AI consent stays silent on every later request", async () => {
  const { message, replies } = fakeMessage();

  assert.equal(await applyConsentRequirement(message, "declined", "fr"), false);
  assert.equal(await applyConsentRequirement(message, "declined", "fr"), false);
  assert.deepEqual(replies, []);
});

test("Unknown AI consent asks once, while accepted consent proceeds silently", async () => {
  const pending = fakeMessage();
  assert.equal(await applyConsentRequirement(pending.message, "unknown", "fr"), false);
  assert.equal(pending.replies.length, 1);
  const prompt = pending.replies[0] as ReturnType<typeof buildConsentPrompt>;
  assert.match(prompt.embeds[0]!.toJSON().title ?? "", /1\/3/);
  assert.match(prompt.components[0]!.components[2]!.data.custom_id ?? "", /user-id/);

  const accepted = fakeMessage();
  assert.equal(await applyConsentRequirement(accepted.message, "accepted", "fr"), true);
  assert.deepEqual(accepted.replies, []);
});

test("One paginated AI consent explains memory without a second memory-consent prompt", () => {
  assert.equal(AI_CONSENT_PAGE_COUNT, 3);
  for (const language of ["fr", "en"] as const) {
    const pages = Array.from({ length: AI_CONSENT_PAGE_COUNT }, (_, page) =>
      buildConsentPrompt("user-id", language, page));
    const descriptions = pages.map((page) => page.embeds[0]!.toJSON().description ?? "");
    const allText = descriptions.join("\n");

    assert.match(descriptions[0]!, /Groq/);
    assert.match(descriptions[0]!, /Gemini/);
    assert.match(descriptions[1]!, /voice chat|chat vocal/i);
    assert.match(descriptions[1]!, /not kept|n’est pas conservé/i);
    assert.match(descriptions[1]!, /voice chat on/);
    assert.match(descriptions[2]!, /!ai remember/);
    assert.match(descriptions[2]!, /!ai server memory auto on/);
    assert.match(allText, /persona learning needs separate permission|l’apprentissage d’un persona demande son propre accord/i);

    for (const [index, prompt] of pages.entries()) {
      assert.equal(prompt.embeds.length, 1);
      const buttons = prompt.components[0]!.components.map((button) => button.data);
      assert.equal(buttons[2]!.style, ButtonStyle.Success);
      assert.equal(buttons[3]!.style, ButtonStyle.Danger);
      assert.match(buttons[2]!.custom_id ?? "", new RegExp(`ai_consent:yes:${language}:${AI_CONSENT_VERSION}:user-id`));
      assert.match(buttons[3]!.custom_id ?? "", new RegExp(`ai_consent:no:${language}:${AI_CONSENT_VERSION}:user-id`));
      assert.match(buttons[0]!.custom_id ?? "", new RegExp(`ai_consent:page:${language}:${AI_CONSENT_VERSION}:user-id:`));
      assert.match(prompt.embeds[0]!.toJSON().footer?.text ?? "", new RegExp(`${index + 1}/3`));
    }
  }
});

test("Consent page navigation is user-bound and legacy memory prompts become the main consent", async () => {
  let updates = 0;
  let replyPayload: { ephemeral?: boolean } | undefined;
  const unauthorized = {
    customId: `ai_consent:page:fr:${AI_CONSENT_VERSION}:owner-id:1`,
    user: { id: "other-id" },
    update: async () => { updates++; },
    reply: async (payload: { ephemeral?: boolean }) => { replyPayload = payload; },
  } as unknown as ButtonInteraction;
  await handleConsentButton(unauthorized);
  assert.equal(updates, 0);
  assert.equal(replyPayload?.ephemeral, true);

  let pageDescription = "";
  const authorized = {
    customId: `ai_consent:page:fr:${AI_CONSENT_VERSION}:owner-id:2`,
    user: { id: "owner-id" },
    update: async (payload: { embeds: { toJSON(): { description?: string } }[] }) => {
      pageDescription = payload.embeds[0]!.toJSON().description ?? "";
    },
  } as unknown as ButtonInteraction;
  await handleConsentButton(authorized);
  assert.match(pageDescription, /Ce consentement IA n’active pas la mémoire/);

  let legacyDescription = "";
  const legacyMemoryPrompt = {
    customId: "ai_memory_consent:yes:owner-id",
    user: { id: "owner-id" },
    update: async (payload: { embeds: { toJSON(): { title?: string } }[] }) => {
      legacyDescription = payload.embeds[0]!.toJSON().title ?? "";
    },
  } as unknown as ButtonInteraction;
  await handleMemoryConsentButton(legacyMemoryPrompt);
  assert.match(legacyDescription, /Fonctions IA — consentement \(1\/3\)/);
});

test("Only the configured creator identity is accepted for bot-wide admin unlock", async () => {
  assert.equal(isVerifiedCreatorUser("562005937884233730"), true);
  assert.equal(isVerifiedCreatorUser("111111111111111111"), false);
  assert.equal(isBotOwner("562005937884233730"), true);
  assert.equal(isBotOwner("111111111111111111"), false);

  const { message, replies } = fakeMessage("111111111111111111");
  const client = { user: { id: "bot-id" } } as unknown as Client;
  assert.equal(await handleAdminUnlockTrigger(message, client), false);
  assert.deepEqual(replies, []);
});

test("Admin unlock interactions never reject when Discord refuses the reply", async () => {
  let handler: ((interaction: unknown) => Promise<void>) | undefined;
  const client = {
    on: (_event: string, fn: (interaction: unknown) => Promise<void>) => { handler = fn; },
  } as unknown as Client;
  registerAdminUnlockInteractions(client);
  assert.ok(handler);
  const interaction = {
    isButton: () => false,
    isModalSubmit: () => true,
    customId: "admin_unlock:submit:challenge",
    user: { id: "111111111111111111" },
    guildId: null,
    inGuild: () => false,
    deferred: false,
    replied: false,
    reply: async () => { throw new Error("expired token"); },
    followUp: async () => { throw new Error("expired token"); },
  };
  await handler(interaction);
});
