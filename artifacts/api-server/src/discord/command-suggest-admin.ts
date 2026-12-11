import type { Message } from "discord.js";
import { isMongoConnected, upsertGuildDoc, getAllGuildDocs } from "../lib/db.js";

// ── Admin channel config (per guild, in-memory) ───────────────────────────────

const adminChannelIds = new Map<string, string>(); // guildId → channelId

export async function initAdminChannels(): Promise<void> {
  if (!isMongoConnected()) return;
  try {
    const guilds = await getAllGuildDocs();
    for (const guild of guilds) {
      if (guild.adminChannelId) {
        adminChannelIds.set(guild._id, guild.adminChannelId);
      }
    }
  } catch {
    // Non-fatal — admin channels will be empty until set
  }
}

export async function setAdminChannel(guildId: string, channelId: string | null): Promise<boolean> {
  const previous = adminChannelIds.get(guildId);
  if (channelId === null) {
    adminChannelIds.delete(guildId);
  } else {
    adminChannelIds.set(guildId, channelId);
  }
  const saved = isMongoConnected() && await upsertGuildDoc(guildId, { adminChannelId: channelId });
  if (saved) return true;
  if (previous === undefined) adminChannelIds.delete(guildId);
  else adminChannelIds.set(guildId, previous);
  return false;
}

export function getAdminChannelId(guildId: string): string | null {
  return adminChannelIds.get(guildId) ?? null;
}

export async function notifyAdminChannel(message: Message, content: string): Promise<boolean> {
  const guildId = message.guildId;
  if (!guildId) return false;
  const channelId = adminChannelIds.get(guildId);
  if (!channelId) return false;
  const ch = message.client.channels.cache.get(channelId);
  if (!ch || !("send" in ch)) return false;
  await (ch as { send: (c: string) => Promise<unknown> }).send(content).catch(() => null);
  return true;
}
