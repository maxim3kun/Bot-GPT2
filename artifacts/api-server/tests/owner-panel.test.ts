import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, Collection } from "discord.js";
import type { Client, Message, MessageComponentInteraction } from "discord.js";
import { canOpenOwnerPanel, openOwnerPanel } from "../src/discord/owner-panel.js";
import { createOwnerAiSettingsPanel } from "../src/discord/owner-ai-settings-panel.js";
import { classifyUnansweredTopic, sanitizeOwnerLearningQuestions } from "../src/discord/ai-owner-learning.js";
import { createOwnerLearningPanel } from "../src/discord/owner-learning-panel.js";
import { canUseAdminSettingsCommand } from "../src/discord/admin-message-commands.js";
import { DISCORD_OWNER_ID } from "../src/discord/owner.js";

test("owner panel is available only to the configured owner in DMs", () => {
  assert.equal(canOpenOwnerPanel(DISCORD_OWNER_ID, true), true);
  assert.equal(canOpenOwnerPanel(DISCORD_OWNER_ID, false), false);
  assert.equal(canOpenOwnerPanel("123456789012345678", true), false);
});

test("the bot owner can use the legacy admin command without server admin permissions", () => {
  assert.equal(canUseAdminSettingsCommand(DISCORD_OWNER_ID, false), true);
  assert.equal(canUseAdminSettingsCommand("123456789012345678", false), false);
  assert.equal(canUseAdminSettingsCommand("123456789012345678", true), true);
});

test("owner panel presents memory, commands, AI, learning, server settings, and classified answers", async () => {
  const sent: Array<{ content: string; components: Array<{ toJSON: () => { components: Array<{ label?: string }> } }> }> = [];
  const panel = {
    createMessageComponentCollector: () => ({ on: () => undefined }),
    edit: async () => null,
  };
  const message = {
    author: { id: DISCORD_OWNER_ID },
    channel: { type: ChannelType.DM, isDMBased: () => true },
    reply: async (payload: { content: string; components: typeof sent[0]["components"] }) => {
      sent.push(payload);
      return panel;
    },
  } as unknown as Message;

  const handled = await openOwnerPanel(message, {} as Client);
  assert.equal(handled, true);
  const row = sent[0]?.components[0]?.toJSON() as {
    components: Array<{ options?: Array<{ label: string }> }>;
  };
  const options = row.components[0]?.options?.map((option) => option.label);
  assert.deepEqual(options, ["Ma mémoire", "Commandes personnalisées", "Réglages IA", "Améliorer le bot", "Réglages serveur", "Réponses classées"]);
});

test("owner command panel exposes safe text and action command management", async () => {
  type TestRow = { toJSON: () => { components: Array<{ custom_id?: string; options?: Array<{ label?: string }> }> } };
  const sent: Array<{ components: TestRow[] }> = [];
  const edits: Array<{ content?: string; components: TestRow[] }> = [];
  let collect: ((interaction: MessageComponentInteraction) => Promise<void>) | undefined;
  const panel = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (interaction: MessageComponentInteraction) => Promise<void>) => {
        if (event === "collect") collect = handler;
      },
    }),
    edit: async (payload: typeof edits[number]) => { edits.push(payload); return null; },
  };
  const message = {
    author: { id: DISCORD_OWNER_ID },
    channel: { type: ChannelType.DM, isDMBased: () => true },
    reply: async (payload: typeof sent[number]) => { sent.push(payload); return panel; },
  } as unknown as Message;
  await openOwnerPanel(message, {} as Client);
  const selectId = sent[0]?.components[0]?.toJSON().components[0]?.custom_id ?? "";
  const interaction = {
    user: { id: DISCORD_OWNER_ID },
    customId: selectId,
    values: ["category:commands"],
    isButton: () => false,
    isStringSelectMenu: () => true,
    update: async (payload: typeof edits[number]) => { edits.push(payload); },
  } as unknown as MessageComponentInteraction;
  assert.ok(collect);
  await collect(interaction);
  const labels = edits.at(-1)?.components[0]?.toJSON().components[0]?.options?.map((option) => option.label);
  assert.ok(labels?.includes("Créer une commande texte"));
  assert.ok(labels?.includes("Créer une commande action"));
  assert.ok(labels?.includes("Modifier une commande"));
  assert.ok(labels?.includes("Activer ou désactiver"));
  assert.ok(labels?.includes("Supprimer une commande"));
});

test("owner panel rejects non-owner DMs before creating a collector", async () => {
  const replies: string[] = [];
  const message = {
    author: { id: "123456789012345678" },
    channel: { type: ChannelType.DM, isDMBased: () => true },
    reply: async (content: string) => { replies.push(content); return null; },
  } as unknown as Message;

  const handled = await openOwnerPanel(message, {} as Client);
  assert.equal(handled, true);
  assert.match(replies[0] ?? "", /réservé au propriétaire/u);
});

test("AI settings explain Gemini's scope and expose personal controls", async () => {
  type SerializedRow = { components: Array<{ options?: Array<{ label?: string }> }> };
  const updates: Array<{ content: string; row?: { toJSON: () => SerializedRow } }> = [];
  const panel = createOwnerAiSettingsPanel({
    ownerId: "100000000000000001",
    selectId: "ai-settings",
    update: async (content, row) => { updates.push({ content, row }); },
    openStylePreferences: async () => undefined,
    returnHome: async () => undefined,
  });
  const interaction = {
    deferred: false,
    replied: false,
    deferUpdate: async () => undefined,
  } as unknown as MessageComponentInteraction;

  await panel.open(interaction);

  assert.match(updates[0]?.content ?? "", /Gemini ne reçoit que le texte de la demande actuelle/u);
  assert.match(updates[0]?.content ?? "", /Groq rédige toujours la réponse finale/u);
  const labels = updates[0]?.row?.toJSON().components[0]?.options?.map((option) => option.label);
  assert.ok(labels?.includes("Autoriser Gemini"));
  assert.ok(labels?.includes("Désactiver Gemini"));
  assert.ok(labels?.includes("Réinitialiser mon choix Gemini"));
  assert.ok(labels?.includes("Préférences de réponse"));
});

test("uncertainty questions store only generalized, allowlisted topics", () => {
  assert.equal(classifyUnansweredTopic("Combien de morts et de victimes ont été rapportées ?"), "statistics");
  assert.equal(classifyUnansweredTopic("Quel temps fera-t-il ?", true), "mixed");
  const valid = [{
    id: "123e4567-e89b-12d3-a456-426614174000",
    templateKey: "general:faq",
    question: "Quelle question fréquente mérite une réponse préparée et vérifiée ?",
    source: "general",
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }];
  assert.ok(sanitizeOwnerLearningQuestions(valid));
  assert.equal(sanitizeOwnerLearningQuestions([{ ...valid[0], question: "raw member text" }]), null);
  assert.equal(sanitizeOwnerLearningQuestions([{ ...valid[0], templateKey: "general:unknown" }]), null);
});

test("owner can select an improvement question and route it to the answer form", async () => {
  type SerializedMenu = {
    components: Array<{ options?: Array<{ label?: string; value?: string }> }>;
  };
  type TestRow = { toJSON: () => SerializedMenu };
  const updates: Array<{ content: string; row?: TestRow }> = [];
  const question = {
    id: "123e4567-e89b-12d3-a456-426614174001",
    templateKey: "general:faq",
    question: "Quelle question fréquente mérite une réponse préparée et vérifiée ?",
    source: "general" as const,
    status: "pending" as const,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  let answerRequest: { question: string; questionId: string } | null = null;
  const panel = createOwnerLearningPanel({
    ownerId: DISCORD_OWNER_ID,
    selectId: "learning-select",
    update: async (content, row) => { updates.push({ content, row }); },
    beginAnswer: async (_interaction, text, questionId) => {
      answerRequest = { question: text, questionId };
    },
    returnHome: async () => undefined,
    store: {
      ensureGeneral: async () => true,
      list: async () => ({ available: true, questions: [question] }),
      setStatus: async () => true,
    },
  });
  const interaction = {
    deferred: false,
    replied: false,
    values: [`learning:item:${question.id}`],
    deferUpdate: async () => undefined,
  } as unknown as MessageComponentInteraction;

  await panel.open(interaction);
  assert.match(updates[0]?.content ?? "", /message d’origine et l’identité du membre ne sont pas conservés/u);
  await panel.handleSelect(interaction, `learning:item:${question.id}`);
  assert.match(updates.at(-1)?.content ?? "", /Quelle question fréquente/u);
  await panel.handleSelect(interaction, `learning:answer:${question.id}`);
  assert.deepEqual(answerRequest, { question: question.question, questionId: question.id });
});

test("memory menu keeps classified answers separate but one selection away", async () => {
  type SerializedMenu = {
    components: Array<{ custom_id?: string; options?: Array<{ label?: string; value?: string }> }>;
  };
  type TestRow = { toJSON: () => SerializedMenu };
  const sent: Array<{ components: TestRow[] }> = [];
  const edits: Array<{ content: string; components: TestRow[] }> = [];
  let collect: ((interaction: MessageComponentInteraction) => Promise<void>) | undefined;
  const panel = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (interaction: MessageComponentInteraction) => Promise<void>) => {
        if (event === "collect") collect = handler;
      },
    }),
    edit: async (payload: typeof edits[number]) => { edits.push(payload); return null; },
  };
  const message = {
    author: { id: DISCORD_OWNER_ID },
    channel: { type: ChannelType.DM, isDMBased: () => true },
    reply: async (payload: typeof sent[number]) => { sent.push(payload); return panel; },
  } as unknown as Message;
  await openOwnerPanel(message, {} as Client);
  const selectId = sent[0]?.components[0]?.toJSON().components[0]?.custom_id ?? "";
  const interaction = {
    user: { id: DISCORD_OWNER_ID },
    customId: selectId,
    values: ["category:memory"],
    isButton: () => false,
    isStringSelectMenu: () => true,
    update: async (payload: typeof edits[number]) => { edits.push(payload); },
  } as unknown as MessageComponentInteraction;

  assert.ok(collect);
  await collect(interaction);
  const labels = edits.at(-1)?.components[0]?.toJSON().components[0]?.options?.map((option) => option.label);
  assert.ok(labels?.includes("Gérer les questions/réponses"));
  assert.ok(labels?.includes("Ajouter un souvenir"));
});

test("selected server menu exposes its existing configuration tools", async () => {
  type SerializedMenu = {
    components: Array<{ custom_id?: string; options?: Array<{ label?: string; value?: string }> }>;
  };
  type TestRow = { toJSON: () => SerializedMenu };
  const sent: Array<{ components: TestRow[] }> = [];
  const edits: Array<{ content: string; components: TestRow[] }> = [];
  let collect: ((interaction: MessageComponentInteraction) => Promise<void>) | undefined;
  const panel = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (interaction: MessageComponentInteraction) => Promise<void>) => {
        if (event === "collect") collect = handler;
      },
    }),
    edit: async (payload: typeof edits[number]) => { edits.push(payload); return null; },
  };
  const guild = { id: "123456789012345678", name: "Serveur test" };
  const guilds = new Collection([[guild.id, guild as never]]);
  const client = {
    guilds: {
      cache: guilds,
      fetch: async (target?: string | { guild?: string }) =>
        typeof target === "object" ? guild as never : guilds,
    },
  } as unknown as Client;
  const message = {
    author: { id: DISCORD_OWNER_ID },
    channel: { type: ChannelType.DM, isDMBased: () => true },
    reply: async (payload: typeof sent[number]) => { sent.push(payload); return panel; },
  } as unknown as Message;
  await openOwnerPanel(message, client);
  const selectId = sent[0]?.components[0]?.toJSON().components[0]?.custom_id ?? "";

  const interact = (values: string[]) => ({
    user: { id: DISCORD_OWNER_ID },
    customId: selectId,
    values,
    deferred: false,
    replied: false,
    isButton: () => false,
    isStringSelectMenu: () => true,
    deferUpdate: async () => undefined,
    update: async (payload: { components: typeof edits[number]["components"] }) => {
      edits.push({ components: payload.components });
    },
  }) as unknown as MessageComponentInteraction;

  assert.ok(collect);
  await collect(interact(["category:servers"]));
  const guildOption = edits.at(-1)?.components[0]?.toJSON().components[0]?.options?.find((option) => option.value?.startsWith("guild:"));
  assert.ok(guildOption?.value);
  await collect(interact([guildOption.value]));
  const labels = edits.at(-1)?.components[0]?.toJSON().components[0]?.options?.map((option) => option.label);
  assert.ok(labels?.includes("Langue du serveur"));
  assert.ok(labels?.includes("Changer le préfixe"));
  assert.ok(labels?.includes("Voix principale du bot"));
  assert.ok(labels?.includes("Salons du sélecteur vocal"));
  assert.ok(labels?.includes("Salon d’alertes administratives"));
  assert.ok(labels?.includes("Mémoire collective"));

  await collect(interact(["server:tts-voice"]));
  const voiceOptions = edits.at(-1)?.components[0]?.toJSON().components[0]?.options?.map((option) => option.label);
  assert.ok(voiceOptions?.includes("Voix clonée ElevenLabs"));
  assert.ok(voiceOptions?.includes("Gilles, voix locale"));
  assert.ok(voiceOptions?.includes("Réglage par défaut"));
  assert.match(edits.at(-1)?.content ?? "", /Voix active/u);

  await collect(interact(["server:menu"]));
  await collect(interact(["server:language"]));
  const languageOptions = edits.at(-1)?.components[0]?.toJSON().components[0]?.options;
  assert.ok(languageOptions?.some((option) => option.value === "server:lang:fr"));

  await collect(interact(["server:memory"]));
  const memoryOptions = edits.at(-1)?.components[0]?.toJSON().components[0]?.options?.map((option) => option.label);
  assert.ok(memoryOptions?.includes("Activer pour tout le serveur"));
  assert.ok(memoryOptions?.includes("Désactiver et effacer"));
});

test("failed panel actions name the action and keep a recovery button", async () => {
  const sent: Array<{ content: string; components: Array<{ toJSON: () => { components: Array<{ custom_id?: string }> } }> }> = [];
  const edits: Array<{ content: string; components: Array<{ toJSON: () => { components: Array<{ label?: string }> } }> }> = [];
  let collect: ((interaction: MessageComponentInteraction) => Promise<void>) | undefined;
  const panel = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (interaction: MessageComponentInteraction) => Promise<void>) => {
        if (event === "collect") collect = handler;
      },
    }),
    edit: async (payload: typeof edits[number]) => { edits.push(payload); return null; },
  };
  const message = {
    author: { id: DISCORD_OWNER_ID },
    channel: { type: ChannelType.DM, isDMBased: () => true },
    reply: async (payload: typeof sent[number]) => { sent.push(payload); return panel; },
  } as unknown as Message;

  await openOwnerPanel(message, {} as Client);
  assert.ok(collect);
  const menu = sent[0]?.components[0]?.toJSON();
  const customId = menu?.components[0]?.custom_id;
  assert.ok(customId?.endsWith(":select"));
  const panelId = customId.slice(0, -":select".length);
  let deferred = false;
  const interaction = {
    user: { id: DISCORD_OWNER_ID },
    customId: `${panelId}:back`,
    deferred: false,
    replied: false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    update: async () => { throw new Error("simulated panel update failure"); },
    deferUpdate: async () => { deferred = true; },
  } as unknown as MessageComponentInteraction;

  await collect(interaction);

  assert.equal(deferred, true);
  const fallback = edits.at(-1);
  assert.match(fallback?.content ?? "", /« back » a échoué/u);
  assert.equal(fallback?.components.length, 1);
});
