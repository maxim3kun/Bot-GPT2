import assert from "node:assert/strict";
import { ChannelType, type Message } from "discord.js";
import { collectServerMessages } from "../src/discord/ai-message-analysis.js";
import { parseMessageLookupRequest } from "../src/discord/ai-message-retrieval.js";

assert.deepEqual(
  parseMessageLookupRequest("montre les 10 derniers messages"),
  { kind: "recent", count: 10 },
);
assert.deepEqual(
  parseMessageLookupRequest("show me the last 4 messages"),
  { kind: "recent", count: 4 },
);
assert.deepEqual(
  parseMessageLookupRequest("récupère les 17 derniers messages"),
  { kind: "recent", count: 10 },
);
assert.equal(parseMessageLookupRequest("analyse les 10 derniers messages"), null);
assert.equal(parseMessageLookupRequest("dans quel salon ai-je parlé de GTA 6 ?"), null);
assert.deepEqual(
  parseMessageLookupRequest("cherche mes messages contenant GTA 6"),
  { kind: "search", count: 10, query: "GTA 6" },
);
assert.deepEqual(
  parseMessageLookupRequest("recherche mes messages « concert de Taylor Swift »"),
  { kind: "search", count: 10, query: "concert de Taylor Swift" },
);
assert.equal(parseMessageLookupRequest("cherche mes messages"), null);

const history = [
  { id: "105", author: { id: "member", bot: false }, content: "latest unrelated", createdTimestamp: 5 },
  { id: "104", author: { id: "member", bot: false }, content: "find me newest", createdTimestamp: 4 },
  { id: "103", author: { id: "member", bot: false }, content: "another unrelated", createdTimestamp: 3 },
  { id: "102", author: { id: "member", bot: false }, content: "find me older", createdTimestamp: 2 },
  { id: "101", author: { id: "member", bot: false }, content: "old unrelated", createdTimestamp: 1 },
];
const channel = {
  id: "channel",
  name: "general",
  type: ChannelType.GuildText,
  lastMessageId: "105",
  isTextBased: () => true,
  messages: {
    fetch: async ({ limit, before }: { limit: number; before?: string }) => {
      const start = before ? history.findIndex((item) => item.id === before) + 1 : 0;
      return { values: () => history.slice(start, start + limit)[Symbol.iterator]() };
    },
  },
};
const guild = {
  id: "guild",
  channels: {
    cache: new Map([[channel.id, channel]]),
    fetchActiveThreads: async () => ({ threads: new Map() }),
  },
  members: { me: { permissionsIn: () => ({ has: () => true }) } },
};
const requester = { permissionsIn: () => ({ has: () => true }) };
const invocation = {
  id: "request",
  guild,
  guildId: guild.id,
  channel,
  channelId: channel.id,
  member: requester,
} as unknown as Message;

const scan = await collectServerMessages(
  invocation,
  "member",
  2,
  new Set(),
  (content) => content.includes("find me"),
);
assert.deepEqual(scan.messages.map(({ message }) => message.id), ["102", "104"]);
assert.equal(scan.accessibleChannels, 1);

console.log("AI message retrieval parsing and filtered server scan tests passed.");
