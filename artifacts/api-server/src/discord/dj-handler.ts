import type { ButtonInteraction, Message } from "discord.js";
import { logger } from "../lib/logger.js";
import {
  radioStates,
  pauseToggle,
  skipCurrentTrack,
  stopForGuild,
  RADIO_STATIONS,
  playRadio,
  getQueueEmbed,
  buildNpButtonRows,
  buildRadioNpButtonRows,
  setVolume,
  getVolume,
  rewindCurrentTrack,
  setGuildFx,
  startVoteSkip,
} from "./radio.js";
import { addLike, isLiked } from "./likes-store.js";
import { enqueueAuthorizedTrack, removeAuthorizedTrack, playingTrackAuthorization } from "./audio-queue-access.js";
import { FX_PRESETS, guildActiveFxId, loopState, registerDjPendingAdd, setDjMode, toggleDjLoop } from "./dj-state.js";
import { buildDjConsolePayload } from "./dj-console.js";

// ── Handle DJ button interactions ─────────────────────────────────────────────


export async function handleDjButton(interaction: ButtonInteraction): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) {
    await interaction.reply({ content: "❌ Guild not found.", ephemeral: true });
    return;
  }

  const action = interaction.customId.replace("dj:", "");

  // ── Playback controls ──────────────────────────────────────────────────────
  if (action === "playpause") {
    const result = pauseToggle(guildId);
    if (result === "not_playing") {
      await interaction.reply({ content: "❌ Nothing is playing right now.", ephemeral: true });
      return;
    }
    await interaction.update(buildDjConsolePayload(guildId, result === "paused" ? "⏸️ Paused." : "▶️ Resumed."));
    return;
  }

  if (action === "rewind") {
    const rewound = await rewindCurrentTrack(guildId);
    if (!rewound) {
      await interaction.reply({ content: "❌ Rewind only works for YouTube tracks, not radio.", ephemeral: true });
      return;
    }
    await interaction.update(buildDjConsolePayload(guildId, "⏮️ Restarting track from the beginning…"));
    return;
  }

  if (action === "skip") {
    const state = radioStates.get(guildId);
    if (state?.stationKey) {
      const stationKeys = Object.keys(RADIO_STATIONS);
      const currentIdx = stationKeys.indexOf(state.stationKey);
      const nextKey = stationKeys[(currentIdx + 1) % stationKeys.length];
      if (!nextKey) {
        await interaction.reply({ content: "❌ No next station found.", ephemeral: true });
        return;
      }
      await interaction.deferUpdate();
      const fakeMsg = interaction.message as unknown as Message;
      const { execSwitchRadioStation } = await import("./radio.js");
      await execSwitchRadioStation(guildId, nextKey, fakeMsg);
      await interaction.editReply(buildDjConsolePayload(guildId, `📻 Switched to **${RADIO_STATIONS[nextKey]?.name ?? nextKey}**.`));
      return;
    }
    const skipped = skipCurrentTrack(guildId);
    if (!skipped) {
      await interaction.reply({ content: "❌ Nothing to skip.", ephemeral: true });
      return;
    }
    await interaction.update(buildDjConsolePayload(guildId, `⏭️ Skipped **${skipped}**.`));
    return;
  }

  if (action === "loop") {
    const state = radioStates.get(guildId);
    if (state?.youtubeUrl && state.youtubeTitle) {
      const nowOn = toggleDjLoop(guildId);
      if (nowOn) {
        enqueueAuthorizedTrack(state.queue, state.youtubeUrl, playingTrackAuthorization(state), true);
        state.queueMessages.unshift(null);
      } else {
        const idx = state.queue.indexOf(state.youtubeUrl);
        if (idx !== -1) { removeAuthorizedTrack(state.queue, idx); state.queueMessages.splice(idx, 1); }
      }
      await interaction.update(buildDjConsolePayload(guildId, nowOn ? "🔁 Loop **enabled** — track will repeat." : "🔁 Loop **disabled**."));
    } else {
      const nowOn = toggleDjLoop(guildId);
      await interaction.update(buildDjConsolePayload(guildId, nowOn ? "🔁 Loop **enabled**." : "🔁 Loop **disabled**."));
    }
    return;
  }

  if (action === "stop") {
    const stopped = stopForGuild(guildId);
    loopState.delete(guildId);
    if (!stopped) {
      await interaction.reply({ content: "❌ Nothing is playing.", ephemeral: true });
      return;
    }
    await interaction.update(buildDjConsolePayload(guildId, "⏹️ Stopped and disconnected."));
    return;
  }

  // ── Volume controls ────────────────────────────────────────────────────────
  if (action === "volup" || action === "voldown") {
    const current = getVolume(guildId);
    const step = 0.1;
    const next = action === "volup" ? current + step : current - step;
    const ok = setVolume(guildId, next);
    if (!ok) {
      await interaction.reply({ content: "❌ Nothing is playing.", ephemeral: true });
      return;
    }
    const newVol = getVolume(guildId);
    await interaction.update(buildDjConsolePayload(guildId, `${action === "volup" ? "🔊" : "🔉"} Volume: **${Math.round(newVol * 100)}%**`));
    return;
  }

  // ── Queue controls ─────────────────────────────────────────────────────────
  if (action === "add") {
    registerDjPendingAdd(guildId, interaction.user.id, interaction.channelId);
    await interaction.reply({
      content: "🎵 **Add a track** — type the song name or YouTube URL in this channel within **60 seconds**:",
      ephemeral: true,
    });
    return;
  }

  if (action === "queue") {
    const state = radioStates.get(guildId);
    if (!state || state.queue.length === 0) {
      await interaction.reply({ content: "📭 The queue is empty.", ephemeral: true });
      return;
    }
    const queueEmbed = getQueueEmbed(guildId);
    if (queueEmbed) {
      await interaction.reply({ embeds: [queueEmbed], ephemeral: true });
    } else {
      await interaction.reply({ content: "📭 The queue is empty.", ephemeral: true });
    }
    return;
  }

  if (action === "shuffle") {
    const state = radioStates.get(guildId);
    if (!state || state.queue.length < 2) {
      await interaction.reply({ content: "🔀 Not enough tracks to shuffle.", ephemeral: true });
      return;
    }
    for (let i = state.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.queue[i], state.queue[j]] = [state.queue[j]!, state.queue[i]!];
    }
    await interaction.update(buildDjConsolePayload(guildId, `🔀 Queue shuffled — **${state.queue.length} tracks** reordered.`));
    return;
  }

  if (action === "voteskip") {
    const fakeMsg = {
      ...interaction.message,
      reply: async (content: unknown) => {
        if (typeof content === "string") {
          await interaction.reply({ content, ephemeral: true });
        } else {
          await interaction.reply({ ...(content as object), ephemeral: true } as Parameters<typeof interaction.reply>[0]);
        }
      },
      guildId,
      author: interaction.user,
      member: interaction.member,
    } as unknown as Message;
    await startVoteSkip(fakeMsg);
    return;
  }

  if (action === "clear") {
    const state = radioStates.get(guildId);
    if (!state || state.queue.length === 0) {
      await interaction.reply({ content: "📭 The queue is already empty.", ephemeral: true });
      return;
    }
    const count = state.queue.length;
    state.queue = [];
    state.queueMessages = [];
    await interaction.update(buildDjConsolePayload(guildId, `🗑️ Cleared **${count} track${count !== 1 ? "s" : ""}** from the queue.`));
    return;
  }

  // ── Like ───────────────────────────────────────────────────────────────────
  if (action === "like") {
    const state = radioStates.get(guildId);
    const isRadio = !!(state?.stationKey);
    const title = isRadio
      ? (RADIO_STATIONS[state!.stationKey!]?.name ?? state!.stationKey!)
      : state?.youtubeTitle;
    const url = isRadio ? `radio:${state!.stationKey}` : state?.youtubeUrl;
    if (!title || !url) {
      await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
      return;
    }
    if (isLiked(interaction.user.id, url)) {
      await import("./likes-store.js").then(m => m.removeLike(interaction.user.id, url));
      await interaction.reply({ content: `💔 Removed **${title}** from your likes.`, ephemeral: true });
    } else {
      await addLike(interaction.user.id, { title, url });
      await interaction.reply({ content: `❤️ Liked **${title}**! Use \`!likes\` to see your list.`, ephemeral: true });
    }
    return;
  }

  // ── Info controls ──────────────────────────────────────────────────────────
  if (action === "nowplaying") {
    const { nowPlaying } = await import("./radio.js");
    const npEmbed = nowPlaying(guildId);
    if (!npEmbed) {
      await interaction.reply({ content: "❌ Nothing is currently playing.", ephemeral: true });
      return;
    }
    const state = radioStates.get(guildId);
    const isRadio = !!(state?.stationKey);
    await interaction.reply({
      embeds: [npEmbed],
      components: isRadio ? buildRadioNpButtonRows(state?.paused ?? false) : buildNpButtonRows(state?.paused ?? false),
      ephemeral: true,
    });
    return;
  }

  if (action === "refresh") {
    await interaction.update(buildDjConsolePayload(guildId, "🔄 Console refreshed."));
    return;
  }

  // ── Mode tabs ──────────────────────────────────────────────────────────────
  if (action === "tab:deck") {
    setDjMode(guildId, "deck");
    await interaction.update(buildDjConsolePayload(guildId, "🎚️ **Deck mode** — mixer & radio presets."));
    return;
  }

  if (action === "tab:synth") {
    setDjMode(guildId, "synth");
    await interaction.update(buildDjConsolePayload(guildId, "🎹 **Synth mode** — tap a pad to play a sound effect!"));
    return;
  }

  if (action === "tab:fx") {
    setDjMode(guildId, "fx");
    await interaction.update(buildDjConsolePayload(guildId, "🎛️ **FX mode** — pick an audio effect for your next track!"));
    return;
  }

  // ── FX preset buttons ──────────────────────────────────────────────────────
  if (action.startsWith("fx:")) {
    const fxId = action.replace("fx:", "");
    const preset = FX_PRESETS.find(p => p.id === fxId);
    if (!preset) {
      await interaction.reply({ content: "❌ Unknown FX preset.", ephemeral: true });
      return;
    }

    guildActiveFxId.set(guildId, fxId);
    setGuildFx(guildId, preset.filter);

    const state = radioStates.get(guildId);
    const isYtPlaying = !!(state?.youtubeTitle && state.youtubeTitle !== "Loading…" && !state.stationKey);
    const isRadioPlaying = !!(state?.stationKey);

    if (isRadioPlaying) {
      await interaction.update(buildDjConsolePayload(guildId,
        `🎛️ **${preset.label}** saved — FX apply to YouTube tracks. Switch to a YT track to hear it!`,
      ));
      return;
    }

    if (isYtPlaying) {
      await interaction.deferUpdate();
      await rewindCurrentTrack(guildId);
      await interaction.editReply(buildDjConsolePayload(guildId,
        fxId === "none"
          ? "✨ **FX off** — restarting clean."
          : `🎛️ **${preset.label}** ${preset.emoji} applied — restarting track with effect!`,
      ));
      return;
    }

    await interaction.update(buildDjConsolePayload(guildId,
      fxId === "none"
        ? "✨ **No FX** — next track will play clean."
        : `🎛️ **${preset.label}** ${preset.emoji} ready — will apply to the next YouTube track!`,
    ));
    return;
  }

  // ── Radio station buttons ──────────────────────────────────────────────────
  if (action.startsWith("radio:")) {
    const stationKey = action.replace("radio:", "");
    const station = RADIO_STATIONS[stationKey];
    if (!station) {
      await interaction.reply({ content: `❌ Unknown station: \`${stationKey}\``, ephemeral: true });
      return;
    }

    const member = interaction.member;
    const voiceChannel = (member as { voice?: { channel?: unknown } } | null)?.voice?.channel;
    if (!voiceChannel) {
      await interaction.reply({ content: "❌ Join a voice channel first!", ephemeral: true });
      return;
    }

    await interaction.deferUpdate();

    const fakeMsg = {
      ...interaction.message,
      reply: async (_: unknown) => interaction.message,
      edit:  async (_: unknown) => interaction.message,
      guildId,
      guild:  interaction.guild,
      member: interaction.member,
      author: interaction.user,
      channel: interaction.channel,
    } as unknown as Message;

    try {
      await playRadio(fakeMsg, stationKey);
      await interaction.editReply(buildDjConsolePayload(guildId, `${station.emoji} Now playing **${station.name}**!`));
    } catch (err) {
      logger.error({ err, stationKey }, "DJ radio switch error");
      await interaction.followUp({ content: `❌ Failed to start **${station.name}**. Try again.`, ephemeral: true }).catch(() => null);
    }
    return;
  }

  await interaction.reply({ content: "❓ Unknown action.", ephemeral: true });
}
