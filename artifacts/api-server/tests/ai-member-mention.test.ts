import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "discord.js";
import {
  explicitMentionTargetIds,
  handleExplicitMemberMention,
  isExplicitMemberMentionRequest,
} from "../src/discord/ai-member-mention.js";

test("Recognizes direct mention requests without sending them through the AI provider", () => {
  assert.equal(isExplicitMemberMentionRequest("Mentionne <@234> <@999>"), true);
  assert.equal(isExplicitMemberMentionRequest("<@999> peux-tu mentionner <@234> ?"), true);
  assert.equal(isExplicitMemberMentionRequest("S’il te plaît, ping <@234>"), true);
  assert.equal(isExplicitMemberMentionRequest("Que signifie le mot mentionner ?"), false);
});

test("Only explicitly mentioned human targets are eligible, never the requester or bot", () => {
  assert.deepEqual(
    explicitMentionTargetIds([
      { id: "target", bot: false },
      { id: "target", bot: false },
      { id: "requester", bot: false },
      { id: "bot", bot: true },
      { id: "other-bot", bot: true },
    ], "requester", "bot"),
    ["target"],
  );
});

test("Mention request sends a real ping only to the named target", async () => {
  const sent: Array<{ content: string; allowedMentions?: { users?: string[]; parse?: string[]; repliedUser?: boolean } }> = [];
  const users = new Map([
    ["target", { id: "target", bot: false }],
    ["bot", { id: "bot", bot: true }],
  ]);
  const message = {
    content: "Mentionne <@target> <@bot>",
    author: { id: "requester", bot: false },
    guildId: "guild",
    channelId: "channel",
    mentions: { users },
    reply: async (payload: { content: string; allowedMentions?: { users?: string[]; parse?: string[]; repliedUser?: boolean } }) => {
      sent.push(payload);
    },
  } as unknown as Message;
  const handled = await handleExplicitMemberMention(message, "bot", "fr");
  assert.equal(handled, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.content, "<@target>");
  assert.deepEqual(sent[0]?.allowedMentions, { users: ["target"], parse: [], repliedUser: false });
});
