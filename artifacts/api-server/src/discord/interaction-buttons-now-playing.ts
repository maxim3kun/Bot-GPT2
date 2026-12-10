import { Message, EmbedBuilder } from "discord.js";
import { logger } from "../lib/logger";
import { RADIO_STATIONS, getQueueEmbed, pauseToggle, skipCurrentTrack, stopForGuild, buildNpButtonRows, buildRadioNpButtonRows, radioStates, nextRadioStation, execSwitchRadioStation } from "./radio";
import { addLike, removeLike, isLiked } from "./likes-store";
import type { ButtonInteraction } from "./interaction-context.js";

// Now Playing buttons (np:): pause/resume, skip, like, dislike, stop
// and queue for radio and YouTube playback.
// Extracted from the button pipeline without behaviour changes; returns
// true when the button was handled, false to let the next stage run.

export async function handleNowPlayingButtons(interaction: ButtonInteraction): Promise<boolean> {
// ── Now Playing buttons ─────────────────────────────────────────────────
if (interaction.customId.startsWith("np:")) {
  const action = interaction.customId.split(":")[1];
  const guildId = interaction.guildId;
  if (!guildId) { await interaction.reply({ content: "❌ Guild not found.", ephemeral: true }); return true; }

  try {
    if (action === "pause" || action === "resume") {
      const result = pauseToggle(guildId);
      if (result === "not_playing") {
        await interaction.reply({ content: "❌ Nothing is playing right now.", ephemeral: true });
        return true;
      }
      const currentEmbed = interaction.message.embeds[0];
      const updatedEmbed = currentEmbed ? EmbedBuilder.from(currentEmbed) : new EmbedBuilder();
      const isRadioPause = !!(radioStates.get(guildId)?.stationKey);
      await interaction.update({ embeds: [updatedEmbed], components: isRadioPause ? buildRadioNpButtonRows(result === "paused") : buildNpButtonRows(result === "paused") });
      return true;
    }

    if (action === "skip") {
      const skipState = radioStates.get(guildId);
      if (skipState?.stationKey) {
        const nextKey = nextRadioStation(guildId);
        if (!nextKey) { await interaction.reply({ content: "❌ No next station found.", ephemeral: true }); return true; }
        await interaction.deferUpdate();
        await execSwitchRadioStation(guildId, nextKey, interaction.message as Message);
        return true;
      }
      const skipped = skipCurrentTrack(guildId);
      if (!skipped) {
        await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
        return true;
      }
      await interaction.reply({ content: `⏭️ Skipped **${skipped}**.`, ephemeral: true });
      return true;
    }

    if (action === "like") {
      const state = radioStates.get(guildId);
      const isRadio = !!(state?.stationKey);
      const title = isRadio ? (RADIO_STATIONS[state!.stationKey!]?.name ?? state!.stationKey!) : state?.youtubeTitle;
      const url = isRadio ? `radio:${state!.stationKey}` : state?.youtubeUrl;
      if (!title || !url) {
        await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
        return true;
      }
      if (isLiked(interaction.user.id, url)) {
        await removeLike(interaction.user.id, url);
        await interaction.reply({ content: `💔 Removed **${title}** from your likes.`, ephemeral: true });
      } else {
        await addLike(interaction.user.id, { title, url });
        await interaction.reply({ content: `❤️ Added **${title}** to your likes!\nUse \`!likes\` to see your list.`, ephemeral: true });
      }
      return true;
    }

    if (action === "dislike") {
      const state = radioStates.get(guildId);
      const isRadio = !!(state?.stationKey);
      if (isRadio) {
        const stationUrl = `radio:${state!.stationKey}`;
        if (isLiked(interaction.user.id, stationUrl)) await removeLike(interaction.user.id, stationUrl);
        const nextKey = nextRadioStation(guildId);
        if (!nextKey) { await interaction.reply({ content: "👎 Disliked.", ephemeral: true }); return true; }
        await interaction.deferUpdate();
        await execSwitchRadioStation(guildId, nextKey, interaction.message as Message);
      } else {
        const title = state?.youtubeTitle;
        const url = state?.youtubeUrl;
        if (!title || !url) { await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true }); return true; }
        if (isLiked(interaction.user.id, url)) await removeLike(interaction.user.id, url);
        await interaction.reply({ content: `👎 Disliked **${title}**.`, ephemeral: true });
      }
      return true;
    }

    if (action === "stop") {
      const stopped = stopForGuild(guildId);
      if (!stopped) {
        await interaction.reply({ content: "❌ Nothing is playing.", ephemeral: true });
        return true;
      }
      await interaction.reply({ content: "⏹️ Stopped and disconnected.", ephemeral: true });
      return true;
    }

    if (action === "queue") {
      const embed = getQueueEmbed(guildId);
      if (!embed) {
        await interaction.reply({ content: "📭 La queue est vide.", ephemeral: true });
        return true;
      }
      await interaction.reply({ embeds: [embed], ephemeral: true });
      return true;
    }
  } catch (err) {
    logger.error({ err }, "np button error");
    await interaction.reply({ content: "❌ Something went wrong.", ephemeral: true }).catch(() => null);
  }
  return true;
}
  return false;
}
