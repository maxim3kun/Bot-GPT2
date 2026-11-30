import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType, Collection, PermissionFlagsBits } from "discord.js";
import type { Client, Guild, Message } from "discord.js";
import {
  handleServerAdminDmCommand,
  parseNaturalServerAdminRequest,
} from "../src/discord/server-admin-dm.js";
import { DISCORD_OWNER_ID } from "../src/discord/owner.js";

function fakeMessage(options: { authorId?: string; isDm?: boolean } = {}) {
  const replies: string[] = [];
  const message = {
    author: { id: options.authorId ?? DISCORD_OWNER_ID },
    channel: { type: options.isDm === false ? ChannelType.GuildText : ChannelType.DM, isDMBased: () => options.isDm ?? true },
    reply: async (content: string) => {
      replies.push(content);
      return null;
    },
  };
  return { message: message as unknown as Message, replies };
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

test("each selected server rechecks the owner's Discord admin permission", async () => {
  let fetchedOwnerId = "";
  const guild = {
    id: "123456789012345678",
    name: "Las Nochas",
    members: {
      fetch: async (userId: string) => {
        fetchedOwnerId = userId;
        return { permissions: { has: () => false } };
      },
    },
  } as unknown as Guild;
  const client = {
    guilds: {
      cache: new Collection<string, Guild>([[guild.id, guild]]),
    },
  } as unknown as Client;
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "welcome", "status"]);
  assert.equal(fetchedOwnerId, DISCORD_OWNER_ID);
  assert.match(replies[0] ?? "", /Gérer le serveur/u);
});

test("an authorized owner may use only the explicitly selected guild", async () => {
  let permissionChecked = false;
  const guild = {
    id: "123456789012345678",
    name: "Las Nochas",
    members: {
      fetch: async (userId: string) => {
        assert.equal(userId, DISCORD_OWNER_ID);
        return {
          permissions: {
            has: (permission: bigint) => {
              permissionChecked ||= permission === PermissionFlagsBits.ManageGuild;
              return permission === PermissionFlagsBits.ManageGuild;
            },
          },
        };
      },
    },
  } as unknown as Guild;
  const client = {
    guilds: {
      cache: new Collection<string, Guild>([[guild.id, guild]]),
    },
  } as unknown as Client;
  const { message, replies } = fakeMessage();

  await handleServerAdminDmCommand(message, client, [guild.id, "unknown"]);
  assert.equal(permissionChecked, true);
  assert.match(replies[0] ?? "", /Réglages serveur en DM/u);
});
