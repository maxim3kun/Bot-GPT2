import assert from "node:assert/strict";
import test from "node:test";
import { handleVoiceDirectMessageRequest, parseDirectMessagePlan } from "../src/discord/direct-message-request.js";

const shared = {
  requesterId: "100",
  botId: "101",
  prefix: "!",
};

test("Natural mention request prepares a message without sending it automatically", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: true,
    content: "<@101> Dis à <@102> de me donner des sushis",
    mentionIds: ["101", "102"],
  });
  assert.deepEqual(plan, {
    kind: "send",
    targetId: "102",
    body: "Tu peux me donner des sushis ?",
  });
});

test("Natural request syntax does not activate without addressing the bot", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: "Dis à <@102> de me donner des sushis",
    mentionIds: ["102"],
  });
  assert.equal(plan, null);
});

test("a conversational 'dis-moi' question mentioning only the bot is not mistaken for a DM", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: true,
    content: "Dis moi pour mon exposé sur quoi se basent les complotistes ? <@101>",
    mentionIds: ["101"],
  });
  assert.equal(plan, null);
});

test("Explicit !dm request preserves the requested text and neutralizes mentions", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: "!dm <@102> Salut @everyone, regarde <@103> et <#104>",
    mentionIds: ["102", "103"],
  });
  assert.deepEqual(plan, {
    kind: "send",
    targetId: "102",
    body: "Salut @[groupe], regarde [mention] et [salon]",
  });
});

test("Request requires exactly one recipient", () => {
  const plan = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: true,
    content: "<@101> Envoie à <@102> et <@103> salut",
    mentionIds: ["101", "102", "103"],
  });
  assert.deepEqual(plan, { kind: "invalid", reason: "one-target" });
});

test("Request requires a non-empty message within Discord size bounds", () => {
  const empty = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: "!dm <@102>",
    mentionIds: ["102"],
  });
  const tooLong = parseDirectMessagePlan({
    ...shared,
    naturalRequestAllowed: false,
    content: `!dm <@102> ${"a".repeat(1_501)}`,
    mentionIds: ["102"],
  });
  assert.deepEqual(empty, { kind: "invalid", reason: "empty" });
  assert.deepEqual(tooLong, { kind: "invalid", reason: "too-long" });
});

test("Voice DMs require an exact member match and a private confirmation", async () => {
  const targetMessages: string[] = [];
  const requester = {
    id: "requester",
    username: "Maxime",
    send: async (payload: any) => {
      previewPayload = payload;
      return preview;
    },
  };
  const target = {
    id: "target",
    displayName: "Alice",
    user: {
      id: "target",
      username: "alice",
      globalName: null,
      bot: false,
      send: async (payload: any) => { targetMessages.push(payload.content); },
    },
  };
  let previewPayload: any;
  let collectHandler: ((interaction: any) => Promise<void>) | undefined;
  let endHandler: ((collected: { size: number }) => Promise<void>) | undefined;
  const preview: any = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: any) => {
        if (event === "collect") collectHandler = handler;
        if (event === "end") endHandler = handler;
      },
    }),
    edit: async () => {},
  };
  const replies: any[] = [];
  const message: any = {
    guildId: "voice-dm-guild",
    guild: {
      id: "voice-dm-guild",
      members: {
        cache: new Map([[target.id, target]]),
        fetch: async () => target,
      },
    },
    member: { displayName: "Maxime" },
    author: requester,
    channel: {
      id: "text",
      isDMBased: () => false,
      isTextBased: () => true,
      isSendable: () => true,
    },
    mentions: { users: new Map() },
    reply: async (payload: any) => { replies.push(payload); },
  };

  await handleVoiceDirectMessageRequest(
    message,
    { kind: "member-dm", targetName: "Alice", content: "Je suis en retard." },
    "!",
    "bot",
    "fr",
    async () => false,
  );
  assert.equal(targetMessages.length, 0, "the voice request itself must never send the member DM");
  assert.match(previewPayload.content, /Aperçu du MP destiné à \*\*Alice\*\*/);
  assert.match(previewPayload.content, /Je suis en retard/);
  assert.ok(collectHandler, "the private preview must have a confirmation handler");

  const confirmId = previewPayload.components[0].components[0].data.custom_id;
  const updates: any[] = [];
  await collectHandler!({
    customId: confirmId,
    user: { id: requester.id },
    update: async (payload: any) => { updates.push(payload); },
  });
  assert.equal(targetMessages.length, 0, "changed voice consent must prevent sending");
  assert.match(updates[0].content, /consentement.*salon vocal/i);
  await endHandler?.({ size: 1 });
});

test("Voice recipient resolution rejects ambiguous names without a private preview", async () => {
  let previewSent = false;
  const member = (id: string) => ({
    id,
    displayName: "Alex",
    user: { id, username: "alex", globalName: null, bot: false },
  });
  const requester = { id: "requester", username: "Maxime", send: async () => { previewSent = true; } };
  const message: any = {
    guildId: "ambiguous-voice-dm",
    guild: {
      id: "ambiguous-voice-dm",
      members: {
        cache: new Map([["one", member("one")], ["two", member("two")]]),
        fetch: async () => null,
      },
    },
    member: { displayName: "Maxime" },
    author: requester,
    channel: {
      id: "text",
      isDMBased: () => false,
      isTextBased: () => true,
      isSendable: () => true,
    },
    mentions: { users: new Map() },
    reply: async () => {},
  };
  await handleVoiceDirectMessageRequest(
    message,
    { kind: "member-dm", targetName: "Alex", content: "Salut." },
    "!",
    "bot",
    "fr",
  );
  assert.equal(previewSent, false);
});
