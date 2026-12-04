import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "discord.js";
import {
  handleBotReplyDeletionRequest,
  isBotReplyDeletionRequest,
  isEligibleBotReply,
} from "../src/discord/ai-bot-message-deletion.js";

test("Deletion request recognizes explicit reply and latest-answer wording", () => {
  assert.equal(isBotReplyDeletionRequest("Supprime cette réponse"), true);
  assert.equal(isBotReplyDeletionRequest("Supprime ça"), true);
  assert.equal(isBotReplyDeletionRequest("<@123>, tu peux effacer ton dernier message ?"), true);
  assert.equal(isBotReplyDeletionRequest("!delete your last reply"), true);
  assert.equal(isBotReplyDeletionRequest("Could you remove that message?"), true);
});

test("Deletion request rejects unrelated, quoted, negated, and user-message requests", () => {
  assert.equal(isBotReplyDeletionRequest("Je vais supprimer ton message"), false);
  assert.equal(isBotReplyDeletionRequest("\"supprime ton message\""), false);
  assert.equal(isBotReplyDeletionRequest("Ne supprime pas ton message"), false);
  assert.equal(isBotReplyDeletionRequest("Supprime mon message"), false);
  assert.equal(isBotReplyDeletionRequest("!help"), false);
});

test("Only the bot's own reply to this user's request in this channel is eligible", () => {
  const base = {
    candidateAuthorId: "bot-id",
    botId: "bot-id",
    candidateChannelId: "channel-a",
    sourceChannelId: "channel-a",
    sourceAuthorId: "requester-id",
    requesterId: "requester-id",
  };
  assert.equal(isEligibleBotReply(base), true);
  assert.equal(isEligibleBotReply({ ...base, candidateAuthorId: "other-bot" }), false);
  assert.equal(isEligibleBotReply({ ...base, sourceAuthorId: "other-user" }), false);
  assert.equal(isEligibleBotReply({ ...base, sourceChannelId: "channel-b" }), false);
});

test("Direct reply-to-message deletion removes only the linked bot reply", async () => {
  let deleted = 0;
  const replies: string[] = [];
  const source = { id: "source", channelId: "channel-a", author: { id: "requester-id" } };
  const target = {
    id: "bot-reply",
    channelId: "channel-a",
    author: { id: "bot-id" },
    reference: { messageId: source.id },
    fetchReference: async () => source,
    delete: async () => { deleted += 1; },
  };
  const request = {
    content: "Supprime cette réponse",
    author: { id: "requester-id", bot: false },
    channelId: "channel-a",
    channel: { isDMBased: () => false },
    mentions: { users: { has: () => false } },
    reference: { messageId: target.id },
    fetchReference: async () => target,
    reply: async (payload: string | { content?: string }) => { replies.push(typeof payload === "string" ? payload : payload.content ?? ""); },
  } as unknown as Message;
  const handled = await handleBotReplyDeletionRequest(request, "bot-id", "!", "fr");
  assert.equal(handled, true);
  assert.equal(deleted, 1);
  assert.match(replies.join("\n"), /supprimée/);
});

test("Mentioned latest-answer deletion scans only linked replies from the requester", async () => {
  let deleted = 0;
  const replies: string[] = [];
  const source = { id: "source", channelId: "channel-a", author: { id: "requester-id" } };
  const target = {
    id: "bot-reply",
    channelId: "channel-a",
    createdTimestamp: 200,
    author: { id: "123" },
    reference: { messageId: source.id },
    fetchReference: async () => source,
    delete: async () => { deleted += 1; },
  };
  const channel = {
    isDMBased: () => false,
    isTextBased: () => true,
    messages: { fetch: async () => new Map([[target.id, target]]) },
  };
  const request = {
    content: "<@123> supprime ta dernière réponse",
    author: { id: "requester-id", bot: false },
    channelId: "channel-a",
    channel,
    mentions: { users: { has: (id: string) => id === "123" } },
    reference: null,
    reply: async (payload: string | { content?: string }) => { replies.push(typeof payload === "string" ? payload : payload.content ?? ""); },
  } as unknown as Message;
  const handled = await handleBotReplyDeletionRequest(request, "123", "!", "fr");
  assert.equal(handled, true);
  assert.equal(deleted, 1);
  assert.match(replies.join("\n"), /supprimée/);
});
