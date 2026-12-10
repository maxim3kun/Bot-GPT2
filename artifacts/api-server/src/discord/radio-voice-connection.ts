// Connexion vocale Discord et reprise de station après interruption.
import { type Message } from "discord.js";
import { getVoiceConnection, joinVoiceChannel, VoiceConnectionStatus, createAudioPlayer, NoSubscriberBehavior, AudioPlayerStatus, createAudioResource, StreamType } from "@discordjs/voice";
import { logger } from "../lib/logger";
import { enqueueAuthorizedTrack, setPlayingTrackAuthorization } from "./audio-queue-access.js";
import { type IncomingMessage } from "http";
import { registerPendingVoiceCmd, radioStates, _voiceCleanupHook, startIdleTimer, _activityCallback, _channelNameCallback, clearIdleTimer } from "./radio-state.js";
import { replyNotInVoice, disableNpButtonsForState } from "./radio-embeds.js";
import { RADIO_STATIONS, customStations } from "./radio-stations.js";
import { fetchStream } from "./radio-stream.js";
import { playNextFromQueue } from "./radio-queue-playback.js";

// ── Voice connection helper ───────────────────────────────────────────────────

export async function ensureVoiceConnection(message: Message, onReady?: () => Promise<void>): Promise<boolean> {
  const voiceChannel = message.member?.voice.channel;
  if (!voiceChannel) {
    if (onReady) {
      const key = `${message.author.id}_${Date.now()}`;
      registerPendingVoiceCmd(key, message.author.id, onReady);
      await replyNotInVoice(message, key);
    } else {
      await replyNotInVoice(message);
    }
    return false;
  }

  const guildId = message.guildId!;
  let connection = getVoiceConnection(guildId);

  if (!connection) {
    connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
      radioStates.delete(guildId);
    });
  }

  if (!radioStates.has(guildId)) {
    // Preserve the opted-in receiver; only stop an idle TTS player before radio
    // takes over the connection's playback subscription.
    _voiceCleanupHook?.(guildId);

    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    connection.subscribe(player);

    // Fires when stream ends — auto-reconnect radio, or advance YouTube queue
    player.on(AudioPlayerStatus.Idle, () => {
      const s = radioStates.get(guildId);
      if (!s) return;
      if (s.speechOverlayActive) return;

      if (s.stationKey) {
        // Radio stream dropped — reconnect with exponential backoff
        const key = s.stationKey;
        const station = RADIO_STATIONS[key] ?? customStations.get(key);
        if (!station) return;
        const MAX_ATTEMPTS = 6;
        const attempt = s.reconnectAttempt + 1;
        if (attempt > MAX_ATTEMPTS) {
          logger.warn({ key, attempt }, "Radio reconnect gave up after max attempts");
          s.stationKey = null;
          s.reconnectAttempt = 0;
          s.notifyChannel?.send(`📻 Stream for **${station.name}** is unavailable after ${MAX_ATTEMPTS} retries. Try another with \`!radio list\`.`).catch(() => null);
          startIdleTimer(guildId);
          return;
        }
        s.reconnectAttempt = attempt;
        const delayMs = Math.min(400 * Math.pow(2, attempt - 1), 30_000);
        if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
        s.reconnectTimer = setTimeout(async () => {
          const cur = radioStates.get(guildId);
          if (!cur || cur.stationKey !== key) return;
          cur.reconnectTimer = null;
          try {
            const stream = await fetchStream(station.url);
            const resource = createAudioResource(stream, { inputType: StreamType.Arbitrary });
            cur.player.play(resource);
            cur.reconnectAttempt = 0;
            logger.info({ key, attempt }, "Radio auto-reconnected after stream drop");
          } catch (err) {
            logger.error({ err, key, attempt }, "Radio reconnect failed");
          }
        }, delayMs);
        return;
      }

      if (s.isLive) {
        // Live stream ended
        s.youtubeTitle = null;
        s.youtubeUrl = null;
        s.youtubeStartTime = null;
        s.isLive = false;
        s.paused = false;
        _activityCallback?.(null);
        _channelNameCallback?.(guildId, null);
        disableNpButtonsForState(s).catch(() => null);
        s.notifyChannel?.send("📴 The live stream has ended.").catch(() => null);
        startIdleTimer(guildId);
        return;
      }

      if (s.queue.length > 0) {
        playNextFromQueue(guildId).catch((err) => logger.error({ err }, "Auto-queue error"));
        return;
      }

      // Soundboard resume — restart whatever was playing before the effect
      if (s.sbResume) {
        const resume = s.sbResume;
        s.sbResume = null;
        if ("stationKey" in resume) {
          resumeRadioStation(guildId, resume.stationKey).catch(() => null);
        } else {
          s.queue = [];
          enqueueAuthorizedTrack(s.queue, resume.youtubeUrl, resume.authorize);
          s.queueMessages = [null];
          playNextFromQueue(guildId).catch(() => null);
        }
        return;
      }

      // Nothing left to play — disable NP buttons and start idle timer
      s.youtubeTitle = null;
      s.youtubeUrl = null;
      s.youtubeStartTime = null;
      s.paused = false;
      _activityCallback?.(null);
      _channelNameCallback?.(guildId, null);
      disableNpButtonsForState(s).catch(() => null);
      startIdleTimer(guildId);
    });

    radioStates.set(guildId, {
      player,
      stationKey: null,
      youtubeTitle: null,
      youtubeUrl: null,
      youtubeStartTime: null,
      isLive: false,
      queue: [],
      queueMessages: [],
      queueName: null,
      notifyChannel: null,
      guildId,
      idleTimer: null,
      aloneTimer: null,
      reconnectTimer: null,
      reconnectAttempt: 0,
      nowPlayingMsg: null,
      paused: false,
      requestedBy: null,
      sbResume: null,
      volume: 1.0,
      speechOverlayActive: false,
      speechInterrupt: null,
      activeResource: null,
    });
  } else {
    connection.subscribe(radioStates.get(guildId)!.player);
  }

  return true;
}

// ── Resume radio station directly (no Message needed) ─────────────────────────
export async function resumeRadioStation(
  guildId: string,
  stationKey: string,
  notify = true,
  prefetchedStream?: IncomingMessage,
): Promise<void> {
  const state = radioStates.get(guildId);
  if (!state) return;
  const station = RADIO_STATIONS[stationKey] ?? customStations.get(stationKey);
  if (!station) return;

  clearIdleTimer(state);
  state.stationKey = stationKey;
  state.youtubeTitle = null;
  state.youtubeUrl = null;
  state.youtubeStartTime = null;
  state.queue = [];
  state.queueMessages = [];
  state.paused = false;

  try {
    const stream = prefetchedStream ?? await fetchStream(station.url);
    const resource = createAudioResource(stream, { inputType: StreamType.Arbitrary, inlineVolume: true });
    resource.volume?.setVolume(state.volume ?? 1.0);
    state.activeResource = resource;
    setPlayingTrackAuthorization(state);
    state.player.play(resource);
    if (notify) state.notifyChannel?.send(`📻 Resuming **${station.name}** ${station.emoji}`).catch(() => null);
  } catch (err) {
    logger.error({ err, stationKey }, "Failed to resume radio after soundboard effect");
    startIdleTimer(guildId);
  }
}
