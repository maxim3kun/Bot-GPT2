// Démarrage et arrêt d’une station radio dans un salon vocal.
import { type Message, EmbedBuilder } from "discord.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { authorizeAudioStream } from "./audio-playback-state.js";
import { createAudioResource, StreamType, AudioPlayerStatus, getVoiceConnection } from "@discordjs/voice";
import { setPlayingTrackAuthorization } from "./audio-queue-access.js";
import { logger } from "../lib/logger";
import { RADIO_COMMAND_COPY, resolveStation, RADIO_STATIONS, customStations } from "./radio-stations.js";
import { ensureVoiceConnection } from "./radio-voice-connection.js";
import { radioStates, clearIdleTimer, _activityCallback, _channelNameCallback, startIdleTimer, clearAloneTimer } from "./radio-state.js";
import { fetchStream } from "./radio-stream.js";
import { buildRadioNpButtonRows } from "./radio-embeds.js";

export async function playRadio(message: Message, stationInput: string, authorize?: () => Promise<boolean>): Promise<void> {
  if (authorize && !await authorize()) return;
  const copy = RADIO_COMMAND_COPY[getEffectiveLanguage(message.guildId, message.author.id)];
  const resolved = resolveStation(stationInput);

  let stationKey: string;
  if ("key" in resolved) {
    stationKey = resolved.key;
  } else {
    if (resolved.suggestions.length === 0) {
      await message.reply(
        `❌ ${copy.missing} \`${stationInput}\`.\n${copy.fullList} : \`!radio list\`.`,
      );
    } else {
      const list = resolved.suggestions
        .map(k => `${RADIO_STATIONS[k]!.emoji} \`${k}\` — **${RADIO_STATIONS[k]!.name}**`)
        .join("\n");
      await message.reply(
        `❓ ${copy.suggestions}\n${list}\n\n${copy.fullList} : \`!radio list\``,
      );
    }
    return;
  }

  const station = RADIO_STATIONS[stationKey] ?? customStations.get(stationKey);
  if (!station) {
    await message.reply(`❌ ${copy.missing} \`${stationKey}\`. ${copy.fullList} : \`!radio list\`.`);
    return;
  }

  const ready = await ensureVoiceConnection(message, () => playRadio(message, stationInput, authorize));
  if (!ready) return;

  const guildId = message.guildId!;
  const state = radioStates.get(guildId)!;
  clearIdleTimer(state);
  state.stationKey = stationKey;
  state.youtubeTitle = null;
  state.youtubeUrl = null;
  state.queue = [];
  state.queueMessages = [];
  _activityCallback?.(null);
  _channelNameCallback?.(guildId, null);

  // Immediate feedback — user sees this while we open the TCP stream
  const loadMsg = await message.reply(`⏳ Connecting to **${station.name}**…`);

  try {
    const stream = await fetchStream(station.url);
    if (!await authorizeAudioStream(stream, authorize)) {
      if (radioStates.get(guildId) === state && state.stationKey === stationKey) {
        state.stationKey = null; state.player.stop(); startIdleTimer(guildId);
      }
      await loadMsg.edit("La lecture n’est plus autorisée. Aucune nouvelle lecture confirmée.");
      return;
    }
    const resource = createAudioResource(stream, { inputType: StreamType.Arbitrary, inlineVolume: true });
    resource.volume?.setVolume(state.volume ?? 1.0);
    state.activeResource = resource;
    setPlayingTrackAuthorization(state);
    state.player.play(resource);

    state.player.once(AudioPlayerStatus.Playing, async () => {
      state.paused = false;
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${station.emoji} Now playing — ${station.name}`)
        .addFields(
          { name: "Genre", value: station.genre, inline: true },
          { name: "Stop", value: "`!radio leave`", inline: true },
        )
        .setFooter({ text: "Switch station anytime with !radio <key>" });
      await loadMsg.edit({ content: "", embeds: [embed], components: buildRadioNpButtonRows(false) });
      state.nowPlayingMsg = loadMsg;
    });

    state.player.once("error", async (err) => {
      logger.error({ err, stationKey }, "Radio stream error");
      await loadMsg.edit(`❌ Stream error for **${station.name}**. Try another station with \`!radio list\`.`);
      radioStates.delete(guildId);
      getVoiceConnection(guildId)?.destroy();
    });

  } catch (err) {
    logger.error({ err, stationKey }, "Radio play error");
    await loadMsg.edit("❌ Failed to start the radio stream. Try another with `!radio list`.");
    radioStates.delete(guildId);
    getVoiceConnection(guildId)?.destroy();
  }
}

export async function stopRadio(message: Message): Promise<void> {
  const guildId = message.guildId!;
  const state = radioStates.get(guildId);

  if (!state) {
    await message.reply("❌ Nothing is currently playing.");
    return;
  }

  clearIdleTimer(state);
  clearAloneTimer(state);
  state.player.stop();
  radioStates.delete(guildId);
  getVoiceConnection(guildId)?.destroy();
  await message.reply("👋 Stopped and disconnected.");
}
