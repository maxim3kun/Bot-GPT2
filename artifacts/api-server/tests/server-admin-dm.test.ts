import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, Collection, PermissionFlagsBits, TextChannel } from "discord.js";
import type { Client, Guild, Message } from "discord.js";
import {
  getBotGuilds,
  handleServerAdminDmCommand,
  parseNaturalServerAdminRequest,
} from "../src/discord/server-admin-dm.js";
import { DISCORD_OWNER_ID } from "../src/discord/owner.js";

function fakeMessage(options: { authorId?: string; isDm?: boolean } = {}) {
  const replies: string[] = [];
  const message = {
    author: { id: options.authorId ?? DISCORD_OWNER_ID },
    channel: { type: options.isDm === false ? ChannelType.GuildText : ChannelType.DM, isDMBased: () => options.isDm ?? true },
    reply: async (content: string | { content?: string }) => {
      replies.push(typeof content === "string" ? content : content.content ?? "");
      return null;
    },
  };
  return { message: message as unknown as Message, replies };
}

function fakeGuild(options: {
  id: string;
  name?: string;
  canSend?: boolean;
  canEmbed?: boolean;
  onFetchOwner?: () => void;
}) {
  const botMember = { id: "999999999999999999" };
  const channelId = "777777777777777777";
  const channel = Object.assign(Object.create(TextChannel.prototype), {
    id: channelId,
    guildId: options.id,
    name: "annonces",
    permissionsFor: () => ({
      has: (permission: bigint) => permission === PermissionFlagsBits.SendMessages
        ? options.canSend ?? true
        : permission === PermissionFlagsBits.EmbedLinks
          ? options.canEmbed ?? true
          : false,
    }),
  }) as TextChannel;
  const guild = {
    id: options.id,
    name: options.name ?? "Las Nochas",
    preferredLocale: "fr",
    members: {
      fetch: async () => {
        options.onFetchOwner?.();
        throw new Error("The owner need not be a guild member");
      },
      fetchMe: async () => botMember,
    },
    channels: {
      fetch: async (id?: string) => id
        ? (id === channelId ? channel : null)
        : new Collection([[channel.id, channel]]),
    },
  } as unknown as Guild;
  return { guild, channel, channelId, botMember };
}

function fakeClient(guilds: Guild[]) {
  const collection = new Collection<string, Guild>(guilds.map((guild) => [guild.id, guild]));
  return {
    guilds: {
      cache: collection,
      fetch: async (target?: string | { guild?: string }) => {
        const id = typeof target === "string" ? target : target?.guild;
        return id ? collection.get(id) ?? null : collection;
      },
    },
  } as unknown as Client;
}

test("natural DM request accepts an explicit welcome status lookup", () => {
  assert.deepEqual(
    parseNaturalServerAdminRequest("Sur le serveur Las Nochas, affiche la configuration de bienvenue"),
    { guildName: "Las Nochas", args: ["welcome", "status"] },
  );
});

test("natural DM request converts a scheduled daily message into a bounded command", () => {
  assert.deepEqual(
    parseNaturalServerAdminRequest("Sur le serveur Las Nochas, planifie un message tous les jours à 18:30 dans le salon 123456789012345678 : Salut tout le monde"),
    {
      guildName: "Las Nochas",
      args: ["schedule", "daily", "18:30", "<#123456789012345678>", "Salut tout le monde"],
    },
  );
});

test("natural DM parser ignores vague or unsupported requests", () => {
  assert.equal(parseNaturalServerAdminRequest("Peux-tu gérer mon serveur ?"), null);
  assert.equal(parseNaturalServerAdminRequest("Sur le serveur Las Nochas, donne-moi le rôle admin"), null);
});

test("server settings are rejected outside DMs", async () => {
  const { message, replies } = fakeMessage({ isDm: false });
  const handled = await handleServerAdminDmCommand(message, {} as Client, ["list"]);
  assert.equal(handled, true);
  assert.match(replies[0] ?? "", /message privé/u);
});

test("server settings are restricted to the bot owner", async () => {
  const { message, replies } = fakeMessage({ authorId: "123456789012345678" });
  const handled = await handleServerAdminDmCommand(message, {} as Client, ["list"]);
  assert.equal(handled, true);
  assert.match(replies[0] ?? "", /réservée au propriétaire/u);
});

test("owner server settings help lists the additional supported tools", async () => {
  const { message, replies } = fakeMessage();
  await handleServerAdminDmCommand(message, {} as Client, ["help"]);
  const help = replies.join("\n");
  assert.match(help, /language <code>/u);
  assert.match(help, /prefix <préfixe/u);
  assert.match(help, /voicechannels/u);
  assert.match(help, /admin-channel/u);
  assert.match(help, /memory status\|auto on\|off/u);
});

test("owner can access a selected server without being a member or admin", async () => {
  let ownerMemberFetches = 0;
  let botPresenceChecks = 0;
  const { guild } = fakeGuild({
    id: "123456789012345678",
    onFetchOwner: () => { ownerMemberFetches += 1; },
  });
  guild.members.fetchMe = async () => {
    botPresenceChecks += 1;
    return { id: "999999999999999999" } as never;
  };
  const client = fakeClient([guild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "welcome", "status"]);
  assert.equal(ownerMemberFetches, 0);
  assert.equal(botPresenceChecks, 1);
  assert.match(replies[0] ?? "", /Bienvenue/u);
});

test("owner can inspect the server language without admin membership", async () => {
  const { guild } = fakeGuild({ id: "333333333333333333" });
  const client = fakeClient([guild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "language", "status"]);

  assert.match(replies[0] ?? "", /Langue du serveur/u);
});

test("invalid server language and prefix are rejected before any update", async () => {
  const { guild } = fakeGuild({ id: "333333333333333333" });
  const client = fakeClient([guild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "language", "xx"]);
  await handleServerAdminDmCommand(message, client, [guild.id, "prefix", "trop-long"]);

  assert.match(replies[0] ?? "", /langue prise en charge/u);
  assert.match(replies[1] ?? "", /1 à 3 caractères/u);
});

test("owner memory setting rejects an unsupported action instead of changing the server", async () => {
  const { guild } = fakeGuild({ id: "333333333333333333" });
  const client = fakeClient([guild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "memory", "auto", "maybe"]);

  assert.match(replies[0] ?? "", /memory status.*memory auto on\|off/u);
});

test("owner listing includes every server fetched for the bot", async () => {
  const first = fakeGuild({ id: "123456789012345678", name: "Premier" }).guild;
  const second = fakeGuild({ id: "234567890123456789", name: "Deuxième" }).guild;
  const client = fakeClient([first, second]);
  const guilds = await getBotGuilds(client);
  assert.deepEqual(guilds.map((guild) => guild.id), [first.id, second.id]);

  const { message, replies } = fakeMessage();
  await handleServerAdminDmCommand(message, client, ["list"]);
  assert.match(replies[0] ?? "", /Premier/u);
  assert.match(replies[0] ?? "", /Deuxième/u);
});

test("owner list includes every server and splits long lists into Discord-safe messages", async () => {
  const records = Array.from({ length: 401 }, (_, index) => ({
    id: (123456789012345678n + BigInt(index)).toString(),
    name: `Serveur ${index + 1}`,
  })) as Guild[];
  const client = fakeClient(records);

  const guilds = await getBotGuilds(client);
  assert.equal(guilds.length, 401);
  assert.equal(new Set(guilds.map((guild) => guild.id)).size, 401);
  assert.equal(guilds.at(-1)?.name, "Serveur 401");

  const { message, replies } = fakeMessage();
  await handleServerAdminDmCommand(message, client, ["list"]);
  assert.ok(replies.length > 1);
  assert.ok(replies.every((reply) => reply.length <= 2000));
  assert.match(replies.at(-1) ?? "", /Serveur 401/u);
});

test("owner can schedule only where the bot can send and can cancel in that same server", async () => {
  const { guild, channelId } = fakeGuild({ id: "888888888888888888" });
  const otherGuild = fakeGuild({ id: "555555555555555555", name: "Autre serveur" }).guild;
  const client = fakeClient([guild, otherGuild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [
    guild.id, "schedule", "set", "23:59", `<#${channelId}>`, "Test owner schedule",
  ]);
  const scheduledId = /ID: `([A-Z0-9]+)`/u.exec(replies[0] ?? "")?.[1];
  assert.ok(scheduledId, "schedule should be created for the explicitly selected server");
  assert.match(replies[0] ?? "", /Message planifié/u);

  await handleServerAdminDmCommand(message, client, [otherGuild.id, "schedule", "list"]);
  assert.match(replies[1] ?? "", /Aucun message planifié/u);

  await handleServerAdminDmCommand(message, client, [guild.id, "schedule", "cancel", scheduledId!]);
  assert.match(replies[2] ?? "", /annulé/u);
});

test("bot channel permission failure prevents the owner schedule from being saved", async () => {
  const { guild, channelId } = fakeGuild({
    id: "666666666666666666",
    canSend: false,
  });
  const client = fakeClient([guild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [
    guild.id, "schedule", "set", "23:59", `<#${channelId}>`, "Must not be saved",
  ]);
  assert.match(replies[0] ?? "", /permission d’écrire/u);
  assert.doesNotMatch(replies[0] ?? "", /Message planifié/u);

  await handleServerAdminDmCommand(message, client, [guild.id, "schedule", "list"]);
  assert.match(replies[1] ?? "", /Aucun message planifié/u);
});

test("server settings fail closed when the bot is no longer a guild member", async () => {
  const { guild } = fakeGuild({ id: "444444444444444444" });
  guild.members.fetchMe = async () => { throw new Error("bot was removed"); };
  const client = fakeClient([guild]);
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "welcome", "status"]);
  assert.match(replies[0] ?? "", /ne suis plus membre/u);
  assert.doesNotMatch(replies[0] ?? "", /Bienvenue/u);
});

test("regular owner commands still require real Discord server permissions", async () => {
  const { message, replies } = fakeMessage();
  const { handleWelcomeCommand } = await import("../src/discord/welcome.js");
  const routedMessage = {
    guildId: "123456789012345678",
    guild: { preferredLocale: "fr" },
    author: message.author,
    member: null,
    reply: async (content: string) => { replies.push(content); },
  } as unknown as Message;
  await handleWelcomeCommand(routedMessage, ["msg", "No override"]);
  assert.match(replies[0] ?? "", /réservée aux administrateurs/u);
});
