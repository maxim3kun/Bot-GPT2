import test from "node:test";
import assert from "node:assert/strict";
import {
  buildQuestEmbed, initQuestStore, showQuestList, showQuestProfile, showQuestStats, addQuestWithCoach, startQuestSetup,
  createQuestReminderSchedule, getQuestReminderWeekKey, runQuestReminderCycle, handleQuestReminderButton,
  getUserQuestData, MAX_WEEKLY_QUEST_REMINDERS, normalizeGeneratedQuest, buildQuestCommandHelp,
  handleQuestProposalButton, negotiateQuests, improveActiveQuests, parseNaturalQuestRequest,
} from "../src/discord/quests.js";
import type { Message } from "discord.js";
import { questFixture as f } from "./fixtures/quest-language.js";

test("Quest UI inherits French server language, preserves goals/XP, and follows explicit personal language", async () => {
  await initQuestStore();
  const replies: any[] = [], channels: any[] = [], edits: any[] = [];
  let reactionFilter: ((reaction: any, user: any) => boolean) | undefined;
  const sent = {
    react: async () => null,
    edit: async (payload: any) => { edits.push(payload); return sent; },
    createReactionCollector: (opts: any) => { reactionFilter = opts.filter; return { on() {} }; },
  };
  const message = {
    author: { id: "user", username: "Test" }, guildId: "fr-guild", channelId: "channel",
    channel: {
      guildId: "fr-guild", isTextBased: () => true, isSendable: () => true,
      send: async (payload: any) => { channels.push(payload); return sent; },
      awaitMessages: async () => ({ size: 0 }),
    },
    reply: async (payload: any) => { replies.push(payload); return sent; },
  } as unknown as Message;
  await showQuestList(message);
  const questEmbed = replies.pop().embeds[0].toJSON();
  const list = JSON.stringify(questEmbed);
  assert.match(list, /Quêtes de Test/);
  assert.match(questEmbed.author?.name ?? "", /MAXIMEGPT.*QUÊTES/);
  assert.equal(questEmbed.color, 0x3b82f6);
  assert.match(list, /Niveau/);
  assert.match(list, /Apprenti/);
  assert.match(list, /Objectif conservé/);
  assert.match(list, /Description/);
  assert.match(list, /150 pts/);
  assert.equal(reactionFilter!({ emoji: { name: "1️⃣" } }, { id: "other", bot: false }), false);
  assert.equal(reactionFilter!({ emoji: { name: "1️⃣" } }, { id: "user", bot: false }), true);
  await showQuestProfile(message);
  assert.match(JSON.stringify(replies.pop().embeds[0].toJSON()), /Profil de Test/);
  await showQuestStats(message);
  assert.match(JSON.stringify(replies.pop().embeds[0].toJSON()), /Cette semaine/);
  await startQuestSetup(message, null);
  assert.match(replies.pop(), /création de quêtes/);
  await addQuestWithCoach(message, "", null);
  assert.match(replies.pop(), /objectif/);
  f.personal = "en";
  await showQuestList(message);
  assert.match(replies.pop().embeds[0].toJSON().title, /Quests/);
  f.personal = null;
  await showQuestList({ ...message, guildId: null } as Message);
  assert.match(replies.pop().embeds[0].toJSON().title, /Quests/); // DM does not inherit an old server.
  assert.equal(f.profile.totalPoints, 150);
  assert.equal(f.profile.quests[0].title, "Objectif conservé");
});

test("quest embeds keep user-provided names harmless and stay within Discord text limits", () => {
  const profile = {
    ...f.profile,
    username: "@everyone\n" + "J".repeat(90),
    totalPoints: 150,
    quests: Array.from({ length: 9 }, (_, index) => ({
      id: index + 1,
      title: `Objectif ${index + 1} @everyone`,
      description: "Lire un texte précis ".repeat(20),
      difficulty: "medium" as const,
      points: 25,
      completed: false,
    })),
  };
  const embed = buildQuestEmbed(profile, "fr").toJSON();
  assert.doesNotMatch(embed.title ?? "", /@everyone/);
  assert.doesNotMatch(embed.description ?? "", /@everyone/);
  assert.ok((embed.description?.length ?? 0) < 4096);
  assert.ok((embed.fields?.length ?? 0) <= 25);
  const total = (embed.title?.length ?? 0)
    + (embed.description?.length ?? 0)
    + (embed.author?.name.length ?? 0)
    + (embed.footer?.text.length ?? 0)
    + (embed.fields?.reduce((sum, field) => sum + field.name.length + field.value.length, 0) ?? 0);
  assert.ok(total <= 6000);
});

test("Quest creation prompts the AI in the server language, with French setup and timeout messages", async () => {
  const replies: any[] = [], sends: any[] = [];
  const sent = { edit: async () => sent, react: async () => null, createReactionCollector: () => ({ on() {} }), awaitReactions: async () => null };
  const message = {
    author: { id: "new-user", username: "Nouveau" }, guildId: "fr-guild", channelId: "channel",
    reply: async (payload: any) => { replies.push(payload); return sent; },
    channel: { isTextBased: () => true, isSendable: () => true,
      send: async (payload: any) => { sends.push(payload); return sent; },
      awaitMessages: async () => ({ size: 0 }),
    },
  } as unknown as Message;
  await startQuestSetup(message, {} as any);
  assert.match(JSON.stringify(replies[0].embeds[0].toJSON()), /Création des quêtes/);
  assert.match(sends[0], /Aucune réponse/);
  assert.match(JSON.stringify(buildQuestEmbed({ ...f.profile, quests: [], totalPoints: 0 }, "fr").toJSON()), /Aucune quête/);
  const calls: any[] = [];
  const model = { chat: { completions: { create: async (params: any) => {
    calls.push(params);
    return { choices: [{ message: { content: JSON.stringify([
      { title: "Lire chaque jour", description: "Lire dix minutes.", difficulty: "easy", points: 10 },
    ]) } }] };
  } } } };
  const generatedMessage = {
    ...message, guildId: "en-guild", author: { id: "generated-user", username: "Test" },
    channel: { ...message.channel,
      isTextBased: () => true, isSendable: () => true,
      send: async () => sent,
      awaitMessages: async () => ({ size: 1, first: () => ({ content: "Je veux lire davantage" }) }),
    },
  } as unknown as Message;
  await startQuestSetup(generatedMessage, model as any);
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /Write all user-visible text in French/);
  assert.match(calls[0].messages[0].content, /one clear action and a checkable completion result/);
});

test("Generated quests keep difficulty rewards bounded and never alter existing quest data", () => {
  assert.deepEqual(
    normalizeGeneratedQuest({ title: "  Lire   plus ", description: "Lire dix pages.", difficulty: "easy", points: 9999 }, 2, "Lire davantage", "fr"),
    { id: 2, title: "Lire plus", description: "Lire dix pages.", difficulty: "easy", points: 10, completed: false },
  );
  const invalid = normalizeGeneratedQuest({ title: "", description: "", difficulty: "impossible", points: -30 }, 3, "Faire une promenade", "fr");
  assert.equal(invalid.title, "Faire une promenade");
  assert.equal(invalid.description, "Faire une promenade");
  assert.equal(invalid.difficulty, "medium");
  assert.equal(invalid.points, 25);
  assert.ok(buildQuestCommandHelp("fr", "??").includes("`??quest add <objectif(s)>`"));
  assert.match(buildQuestCommandHelp("fr", "??"), /jusqu’à trois par semaine/);
  const priorPoints = f.profile.totalPoints;
  const priorQuest = structuredClone(f.profile.quests[0]);
  normalizeGeneratedQuest({ title: "Test", description: "Test", difficulty: "hard", points: 50 }, 4, "Test", "fr");
  assert.equal(f.profile.totalPoints, priorPoints);
  assert.deepEqual(f.profile.quests[0], priorQuest);
});

test("natural quest requests recognize direct add/edit requests without treating questions as actions", () => {
  assert.deepEqual(
    parseNaturalQuestRequest("Crée-moi une quête pour lire 10 pages chaque soir"),
    { action: "add", text: "lire 10 pages chaque soir" },
  );
  assert.deepEqual(
    parseNaturalQuestRequest("Crée-moi plusieurs quêtes : lire 10 pages et marcher 20 minutes"),
    { action: "add", text: "lire 10 pages et marcher 20 minutes" },
  );
  assert.deepEqual(
    parseNaturalQuestRequest("Add me two quests: read and exercise"),
    { action: "add", text: "read and exercise" },
  );
  assert.deepEqual(
    parseNaturalQuestRequest("Peux-tu modifier ma quête 1 pour lire 15 pages ?"),
    { action: "edit", text: "1 pour lire 15 pages" },
  );
  assert.deepEqual(
    parseNaturalQuestRequest("Améliore toutes mes quêtes actives"),
    { action: "improve", text: "Améliore toutes mes quêtes actives" },
  );
  assert.deepEqual(
    parseNaturalQuestRequest("Improve all my active quests"),
    { action: "improve", text: "Improve all my active quests" },
  );
  assert.equal(parseNaturalQuestRequest("Comment créer une quête ?"), null);
  assert.equal(parseNaturalQuestRequest("Imagine que tu modifies ma quête"), null);
});

test("One quest request can preview and confirm several separate goals together", async () => {
  const before = structuredClone(f.profile);
  await initQuestStore();
  const replies: any[] = [];
  const sent = { id: "batch-proposal", edit: async () => sent };
  const message = {
    author: { id: "user", username: "Test" }, guildId: "fr-guild", channelId: "channel",
    client: { user: { id: "bot" } }, mentions: { users: new Map() },
    channel: { isTextBased: () => true, isSendable: () => true },
    reply: async (payload: any) => { replies.push(payload); return sent; },
  } as unknown as Message;
  const model = {
    chat: { completions: { create: async () => ({
      choices: [{ message: { content: JSON.stringify({
        action: "ready",
        quests: [
          { title: "Lecture", description: "Lire 10 pages aujourd'hui.", difficulty: "easy" },
          { title: "Marche", description: "Marcher 20 minutes aujourd'hui.", difficulty: "medium" },
        ],
      }) } }],
    }) } },
  };
  await addQuestWithCoach(message, "Lire 10 pages et marcher 20 minutes", model as any);
  assert.equal(f.profile.quests.length, before.quests.length);
  const preview = replies[0];
  const previewText = JSON.stringify(preview.embeds[0].toJSON());
  assert.match(previewText, /Lecture/);
  assert.match(previewText, /Marche/);
  const confirmId = preview.components[0].components[0].data.custom_id as string;
  let saved: any;
  await handleQuestProposalButton({
    customId: confirmId,
    guildId: "fr-guild",
    user: { id: "user" },
    update: async (payload: any) => { saved = payload; },
  } as any);
  assert.deepEqual(f.profile.quests.slice(-2).map(quest => quest.title), ["Lecture", "Marche"]);
  assert.deepEqual(f.profile.quests.slice(-2).map(quest => quest.id), [2, 3]);
  assert.equal(f.profile.totalPoints, before.totalPoints);
  assert.match(saved.content, /Tes quêtes sont enregistrées/);
  Object.assign(f.profile, before);
  await initQuestStore();
});

test("AI quest creation asks for missing detail and waits for owner confirmation before saving", async () => {
  const before = structuredClone(f.profile);
  await initQuestStore();
  const replies: any[] = [];
  const sent = { id: "proposal-message", edit: async () => sent };
  const message = {
    author: { id: "user", username: "Test" }, guildId: "fr-guild", channelId: "channel",
    client: { user: { id: "bot" } }, mentions: { users: new Map() },
    channel: { isTextBased: () => true, isSendable: () => true },
    reply: async (payload: any) => { replies.push(payload); return sent; },
  } as unknown as Message;

  const unclearModel = {
    chat: { completions: { create: async () => ({
      choices: [{ message: { content: '{"action":"clarify","question":"Combien de pages veux-tu lire ?"}' } }],
    }) } },
  };
  await addQuestWithCoach(message, "Lire davantage", unclearModel as any, { allowFollowup: false });
  assert.match(replies[0], /Combien de pages/);
  assert.deepEqual(f.profile.quests, before.quests);
  assert.equal(f.profile.totalPoints, before.totalPoints);

  const clearModel = {
    chat: { completions: { create: async () => ({
      choices: [{ message: { content: '{"action":"ready","quest":{"title":"Lecture du soir","description":"Lire 10 pages chaque soir.","difficulty":"easy"}}' } }],
    }) } },
  };
  await addQuestWithCoach(message, "Lire 10 pages chaque soir", clearModel as any, { allowFollowup: false });
  const confirmationRow = replies[1].components[0].components;
  const confirmId = confirmationRow[0].data.custom_id as string;
  assert.equal(f.profile.quests.length, before.quests.length);
  assert.equal(f.profile.totalPoints, before.totalPoints);

  const denied: any[] = [];
  await handleQuestProposalButton({
    customId: confirmId,
    guildId: "fr-guild",
    user: { id: "other-member" },
    reply: async (payload: any) => { denied.push(payload); },
  } as any);
  assert.match(denied[0].content, /Seule la personne/);
  assert.equal(f.profile.quests.length, before.quests.length);

  let saved: any;
  await handleQuestProposalButton({
    customId: confirmId,
    guildId: "fr-guild",
    user: { id: "user" },
    update: async (payload: any) => { saved = payload; },
  } as any);
  assert.equal(f.profile.quests.length, before.quests.length + 1);
  assert.equal(f.profile.quests.at(-1)?.title, "Lecture du soir");
  assert.equal(f.profile.quests.at(-1)?.points, 10);
  assert.equal(f.profile.totalPoints, before.totalPoints);
  assert.deepEqual(saved.components, []);
  Object.assign(f.profile, before);
  await initQuestStore();
});

test("quest setup previews in the member's language and saves only after confirmation", async () => {
  await initQuestStore();
  const replies: any[] = [];
  const sent = { edit: async () => sent, react: async () => null, createReactionCollector: () => ({ on() {} }) };
  const message = {
    author: { id: "setup-user", username: "Nouveau" }, guildId: "en-guild", channelId: "channel",
    channel: {
      isTextBased: () => true, isSendable: () => true,
      send: async () => sent,
      awaitMessages: async () => ({ size: 1, first: () => ({ content: "Je veux lire davantage" }) }),
    },
    reply: async (payload: any) => { replies.push(payload); return sent; },
  } as unknown as Message;
  const model = {
    chat: { completions: { create: async (params: any) => {
      assert.match(params.messages[0].content, /Write all user-visible text in French/);
      return { choices: [{ message: { content: JSON.stringify({
        action: "ready",
        quests: [{ title: "Lire chaque jour", description: "Lire dix minutes.", difficulty: "easy", points: 10 }],
      }) } }] };
    } } },
  };

  await startQuestSetup(message, model as any);
  assert.equal(getUserQuestData("setup-user")?.activeCount, 0);
  const proposal = replies.at(-1);
  assert.match(proposal.embeds[0].data.title, /Plan de quêtes/);
  const confirmId = proposal.components[0].components[0].data.custom_id as string;
  let saved: any;
  await handleQuestProposalButton({
    customId: confirmId,
    guildId: "en-guild",
    user: { id: "setup-user" },
    update: async (payload: any) => { saved = payload; },
  } as any);
  assert.equal(getUserQuestData("setup-user")?.activeCount, 1);
  assert.match(saved.content, /Tes quêtes sont enregistrées/);
  assert.equal(getUserQuestData("setup-user")?.totalPoints, 0);
});

test("quest edits refuse unsupported changes and preserve completed quests and earned XP", async () => {
  const before = structuredClone(f.profile);
  const completedQuest = {
    id: 2, title: "Déjà terminée", description: "Ne pas modifier", difficulty: "hard" as const,
    points: 50, completed: true, completedAt: "2026-12-01T12:00:00Z",
  };
  Object.assign(f.profile, {
    ...before,
    quests: [
      { id: 1, title: "Objectif conservé", description: "Description", difficulty: "medium" as const, points: 25, completed: false },
      completedQuest,
    ],
    totalPoints: 175,
    completedCount: 1,
  });
  await initQuestStore();
  const replies: any[] = [];
  const sent = { id: "edit-proposal", edit: async () => sent };
  const message = {
    author: { id: "user", username: "Test" }, guildId: "fr-guild", channelId: "channel",
    client: { user: { id: "bot" } }, mentions: { users: new Map() },
    channel: { isTextBased: () => true, isSendable: () => true },
    reply: async (payload: any) => { replies.push(payload); return sent; },
  } as unknown as Message;

  const refusal = {
    chat: { completions: { create: async () => ({
      choices: [{ message: { content: '{"action":"cannot_change","message":"Je ne peux modifier que tes quêtes actives."}' } }],
    }) } },
  };
  await negotiateQuests(message, refusal as any, "Modifie la quête terminée", "", false);
  assert.match(replies[0], /quêtes actives/);
  assert.deepEqual(f.profile.quests[1], completedQuest);
  assert.equal(f.profile.totalPoints, 175);

  const editor = {
    chat: { completions: { create: async () => ({
      choices: [{ message: { content: '{"action":"proposal","message":"Précision du critère","updatedQuests":[{"id":1,"title":"Lecture régulière","description":"Lire 15 pages chaque soir.","difficulty":"hard"},{"id":2,"title":"Ne pas toucher","description":"Modifié par erreur","difficulty":"easy"}]}' } }],
    }) } },
  };
  await negotiateQuests(message, editor as any, "Modifie la quête 1 pour lire 15 pages chaque soir", "", false);
  assert.equal(f.profile.quests[0]?.title, "Objectif conservé");
  assert.equal(f.profile.totalPoints, 175);
  const confirmId = replies[1].components[0].components[0].data.custom_id as string;
  await handleQuestProposalButton({
    customId: confirmId,
    guildId: "fr-guild",
    user: { id: "user" },
    update: async () => undefined,
  } as any);
  assert.equal(f.profile.quests[0]?.title, "Lecture régulière");
  assert.equal(f.profile.quests[0]?.points, 50);
  assert.deepEqual(f.profile.quests[1], completedQuest);
  assert.equal(f.profile.totalPoints, 175);
  assert.equal(f.profile.completedCount, 1);
  Object.assign(f.profile, before);
  await initQuestStore();
});

test("improving active quests uses the request language and previews text-only changes", async () => {
  const before = structuredClone(f.profile);
  const completedQuest = {
    id: 2, title: "Déjà terminée", description: "Ne pas modifier", difficulty: "hard" as const,
    points: 50, completed: true, completedAt: "2026-12-01T12:00:00Z",
  };
  Object.assign(f.profile, {
    ...before,
    quests: [
      { id: 1, title: "Objectif conservé", description: "Description", difficulty: "medium" as const, points: 25, completed: false },
      completedQuest,
    ],
    totalPoints: 175,
    completedCount: 1,
  });
  await initQuestStore();
  const replies: any[] = [];
  const message = {
    content: "@MaximeGPT améliore mes quêtes",
    author: { id: "user", username: "Test" }, guildId: "en-guild", channelId: "channel",
    channel: { isTextBased: () => true, isSendable: () => true },
    reply: async (payload: any) => { replies.push(payload); return { id: "improve-proposal" }; },
  } as unknown as Message;
  const calls: any[] = [];
  const model = {
    chat: { completions: { create: async (params: any) => {
      calls.push(params);
      return { choices: [{ message: { content: JSON.stringify({
        action: "proposal",
        message: "Critère plus précis",
        updatedQuests: [{
          id: 1, title: "Lire régulièrement", description: "Lire 15 pages chaque soir.", difficulty: "hard",
        }],
      }) } }] };
    } } },
  };

  await improveActiveQuests(message, model as any);
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[0].content, /user-visible text in French/i);
  assert.equal(f.profile.quests[0]?.title, "Objectif conservé");
  assert.equal(f.profile.quests[0]?.difficulty, "medium");
  assert.equal(f.profile.totalPoints, 175);
  assert.deepEqual(f.profile.quests[1], completedQuest);
  assert.ok(replies[0]?.embeds, `Expected a proposal, got ${JSON.stringify(replies)}`);
  assert.match(replies[0].embeds[0].toJSON().fields[0].value, /Lire 15 pages/);

  const confirmId = replies[0].components[0].components[0].data.custom_id as string;
  await handleQuestProposalButton({
    customId: confirmId,
    guildId: "en-guild",
    user: { id: "user" },
    update: async () => undefined,
  } as any);
  assert.equal(f.profile.quests[0]?.title, "Lire régulièrement");
  assert.equal(f.profile.quests[0]?.difficulty, "medium");
  assert.equal(f.profile.quests[0]?.points, 25);
  assert.deepEqual(f.profile.quests[1], completedQuest);
  assert.equal(f.profile.totalPoints, 175);
  Object.assign(f.profile, before);
  await initQuestStore();
});

test("Quest reminders vary across the week, stay under the weekly cap, persist across restarts, and only the recipient can disable them", async () => {
  const scheduleStart = new Date("2026-11-09T06:00:00.000Z");
  const schedule = createQuestReminderSchedule(scheduleStart, () => 0.99);
  assert.equal(getQuestReminderWeekKey(scheduleStart), "2026-11-09");
  assert.equal(schedule.length, MAX_WEEKLY_QUEST_REMINDERS);
  assert.equal(new Set(schedule.map(slot => new Date(slot).getUTCDay())).size, schedule.length);
  for (const slot of schedule) {
    const date = new Date(slot);
    assert.ok(date > scheduleStart);
    assert.ok(date.getUTCHours() >= 8 && date.getUTCHours() <= 21);
    assert.equal(getQuestReminderWeekKey(date), "2026-11-09");
  }
  const alternatives = [
    createQuestReminderSchedule(scheduleStart, () => 0.1),
    createQuestReminderSchedule(scheduleStart, () => 0.55),
  ];
  assert.notDeepEqual(alternatives[0], alternatives[1]);

  f.profile.notifyChannelId = "channel";
  f.profile.remindersDisabled = false;
  f.profile.reminderHours = [10, 15, 18]; // Legacy settings remain readable but do not control delivery.
  f.profile.reminderScheduleWeek = "2026-11-09";
  f.profile.reminderSchedule = schedule;
  f.profile.reminderAttemptedSlots = [];
  await initQuestStore();
  assert.equal(getUserQuestData("user")?.reminderActive, true);

  const sent: any[] = [];
  const channel = {
    isTextBased: () => true,
    send: async (payload: any) => { sent.push(payload); return {}; },
  };
  const client = { channels: { fetch: async () => channel } } as any;
  for (const slot of schedule) {
    await runQuestReminderCycle(client, null, new Date(Date.parse(slot) + 60_000));
  }
  assert.equal(sent.length, MAX_WEEKLY_QUEST_REMINDERS);
  for (const payload of sent) {
    const button = payload.components[0].components[0].data;
    assert.equal(button.custom_id, "quest_reminder_disable:user");
    assert.equal(button.emoji.name, "❌");
    assert.equal(payload.allowedMentions.users[0], "user");
  }

  const lastDeliveryTime = new Date(Date.parse(schedule.at(-1)!) + 60_000);
  await initQuestStore(); // Simulate a restart, reloading the persisted attempted slots.
  await runQuestReminderCycle(client, null, lastDeliveryTime);
  assert.equal(sent.length, MAX_WEEKLY_QUEST_REMINDERS);

  const deniedReplies: any[] = [];
  await handleQuestReminderButton({
    customId: "quest_reminder_disable:user",
    guildId: "fr-guild",
    user: { id: "someone-else" },
    reply: async (payload: any) => { deniedReplies.push(payload); },
    message: { edit: async () => { throw new Error("unauthorized click must not edit the reminder"); } },
  } as any);
  assert.match(deniedReplies[0].content, /Seule la personne concernée/);
  assert.equal(getUserQuestData("user")?.reminderActive, true);

  const ownerReplies: any[] = [], edits: any[] = [];
  await handleQuestReminderButton({
    customId: "quest_reminder_disable:user",
    guildId: "fr-guild",
    user: { id: "user" },
    reply: async (payload: any) => { ownerReplies.push(payload); },
    message: { edit: async (payload: any) => { edits.push(payload); } },
  } as any);
  assert.match(ownerReplies[0].content, /rappels de quêtes sont désactivés/);
  assert.deepEqual(edits[0].components, []);
  await initQuestStore();
  assert.equal(getUserQuestData("user")?.reminderActive, false);

  const missingProfileReplies: any[] = [];
  await handleQuestReminderButton({
    customId: "quest_reminder_disable:missing",
    user: { id: "missing" },
    reply: async (payload: any) => { missingProfileReplies.push(payload); },
  } as any);
  assert.match(missingProfileReplies[0].content, /profil de quêtes/);
});
