import assert from "node:assert/strict";
import test from "node:test";
import { ChannelType } from "discord.js";
import type { Client, Message } from "discord.js";
import { canOpenOwnerPanel, openOwnerPanel } from "../src/discord/owner-panel.js";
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

test("owner panel presents memory, custom commands, server settings, and classified answers", async () => {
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
  assert.deepEqual(options, ["Ma mémoire", "Commandes personnalisées", "Réglages serveur", "Réponses classées"]);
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
