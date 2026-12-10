import { GuildMember } from "discord.js";
import { logger } from "../lib/logger";
import { playYoutube, consumePendingVoiceCmd, consumePendingSearch, navigateSearch } from "./radio";
import { saveArtist } from "./artist-cache";
import { canUsePendingSearch } from "./radio.js";
import type { ButtonInteraction } from "./interaction-context.js";

// YouTube search-result picker buttons (yt:) and the voice_ready
// command retry button.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleSearchPickerButtons(interaction: ButtonInteraction): Promise<boolean> {
// ── Search result picker buttons ─────────────────────────────────────────
if (interaction.customId.startsWith("yt:")) {
  const parts = interaction.customId.split(":");
  const subtype = parts[1] ?? "";
  const actor = { userId: interaction.user.id, guildId: interaction.guildId, channelId: interaction.channelId, messageId: interaction.message.id };
  const searchId = subtype === "nav" || subtype === "pick" ? parts[3] ?? "" : parts[2] ?? "";
  if (!canUsePendingSearch(searchId, actor)) {
    await interaction.reply({ content: "Cette recherche a expiré ou appartient à une autre personne.", ephemeral: true });
    return true;
  }

  // Navigation: yt:nav:prev:msgId / yt:nav:next:msgId
  if (subtype === "nav") {
    const dir = (parts[2] ?? "next") as "prev" | "next";
    const msgId = parts[3] ?? "";
    await interaction.deferUpdate();
    await navigateSearch(msgId, dir, actor);
    return true;
  }

  // Pick: yt:pick:N:msgId (new) or yt:N:msgId (old/compat)
  const localIdx = subtype === "pick" ? parseInt(parts[2] ?? "0", 10) : parseInt(subtype, 10);
  const msgId = subtype === "pick" ? (parts[3] ?? "") : (parts[2] ?? "");

  const pending = consumePendingSearch(msgId, localIdx, actor);
  if (!pending) {
    await interaction.reply({ content: "❌ Search expired. Use `!y` again.", ephemeral: true });
    return true;
  }
  await interaction.deferUpdate();
  if (pending.authorize && !await pending.authorize()) {
    await interaction.editReply({ content: "La lecture n’est plus autorisée.", embeds: [], components: [] });
    return true;
  }

  // Check voice channel from interaction (most up-to-date, handles bot leaving/rejoining)
  const pickMember = interaction.member instanceof GuildMember
    ? interaction.member
    : interaction.guild
      ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
      : null;
  const pickVoiceChannel = (pickMember as GuildMember | null)?.voice?.channel;
  if (!pickVoiceChannel) {
    await interaction.editReply({ content: "Rejoins un salon vocal puis relance la recherche.", embeds: [], components: [] });
    return true;
  }

  await interaction.editReply({ content: `Chargement de **${pending.pick.title}**… Lecture pas encore confirmée.`, embeds: [], components: [] });
  try {
    await playYoutube(pending.message, pending.pick.url, { title: pending.pick.title, duration: pending.pick.duration, thumbnail: pending.pick.thumbnail }, pending.authorize);
    // Artist cache learning: if query was 2 words and title is "Artist - Song", save the artist
    const queryWords = pending.originalQuery.trim().split(/\s+/).filter(w => w.length > 1);
    if (queryWords.length === 2) {
      const titleLower = pending.pick.title.toLowerCase();
      const dashIdx = titleLower.indexOf(" - ");
      if (dashIdx !== -1) {
        const artistPart = titleLower.slice(0, dashIdx);
        const word1 = (queryWords[0] ?? "").toLowerCase();
        if (artistPart.includes(word1)) {
          saveArtist(queryWords[0]!).catch(() => null);
        }
      }
    }
  } catch (err) {
    logger.error({ err }, "yt:pick play error");
    await interaction.followUp({ content: "❌ Failed to play. Try `!y` again.", ephemeral: true }).catch(() => null);
  }
  return true;
}
  return false;
}

export async function handleVoiceReadyButton(interaction: ButtonInteraction): Promise<boolean> {
if (!interaction.customId.startsWith("voice_ready")) return false;

try {
  const member = interaction.member instanceof GuildMember
    ? interaction.member
    : interaction.guild
      ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null)
      : null;

  const voiceChannel = (member as GuildMember | null)?.voice?.channel;
  if (!voiceChannel) {
    await interaction.reply({ content: "❌ Join a voice channel first, then click **✅ I'm ready!**", ephemeral: true });
    return true;
  }

  // Extract pending command key from customId: "voice_ready:<key>:<idx>"
  const parts = interaction.customId.split(":");
  const pendingKey = parts[1]; // undefined for legacy "voice_ready" format

  if (pendingKey && !pendingKey.startsWith("noop_")) {
    const fn = consumePendingVoiceCmd(pendingKey, interaction.user.id);
    if (fn) {
      await interaction.reply({ content: `✅ Got it! You're in **${voiceChannel.name}** — running your command now…`, ephemeral: true });
      await fn().catch(err => logger.error({ err }, "voice_ready auto-retry error"));
      return true;
    }
  }

  await interaction.reply({ content: `✅ You're in **${voiceChannel.name}** — now retry your command!`, ephemeral: true });
} catch (err) {
  logger.error({ err }, "voice_ready button error");
  await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
}
  return true;
}
