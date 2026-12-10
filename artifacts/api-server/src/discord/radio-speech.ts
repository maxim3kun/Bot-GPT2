// Parole par-dessus la radio (mixage TTS), pause pour la voix et lecture en cours.
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { type IncomingMessage } from "http";
import { buildRadioSpeechMixArgs } from "./voice-audio-policy.js";
import { createAudioResource, StreamType, AudioPlayerStatus, getVoiceConnection } from "@discordjs/voice";
import { logger } from "../lib/logger";
import { EmbedBuilder } from "discord.js";
import { radioStates } from "./radio-state.js";
import { RADIO_STATIONS, customStations } from "./radio-stations.js";
import { fetchStream } from "./radio-stream.js";
import { resumeRadioStation } from "./radio-voice-connection.js";

function waitForFirstAudioChunk(stream: Readable, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      stream.off("readable", onReadable);
      stream.off("end", onEnd);
      stream.off("error", onEnd);
      stream.off("close", onEnd);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ready);
    };
    const onReadable = () => {
      if (stream.readableLength > 0) finish(true);
    };
    const onEnd = () => finish(false);
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    stream.on("readable", onReadable);
    stream.once("end", onEnd);
    stream.once("error", onEnd);
    stream.once("close", onEnd);
    signal?.addEventListener("abort", onAbort, { once: true });
    onReadable();
  });
}

/**
 * Mix a live station under a short TTS reply. Returns null when there is no
 * active station; false means the mix failed before handoff, so callers must
 * leave the current music untouched rather than interrupt it as a fallback.
 */
export async function speakOverRadio(
  guildId: string,
  voiceAudio: Buffer,
  onSpeechStart?: () => void,
  signal?: AbortSignal,
): Promise<boolean | null> {
  if (signal?.aborted) return false;
  const state = radioStates.get(guildId);
  if (!state || !state.stationKey || state.paused || !state.activeResource || state.speechOverlayActive) return null;
  const stationKey = state.stationKey;
  const station = RADIO_STATIONS[stationKey] ?? customStations.get(stationKey);
  if (!station) return null;

  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let succeeded = false;
  let switchedToMixer = false;
  let prefetchedStream: IncomingMessage | undefined;
  let keepPrefetchedStream = true;
  const onAbort = () => {
    if (state.speechInterrupt) state.speechInterrupt();
    else if (child && child.exitCode === null) child.kill("SIGKILL");
  };
  signal?.addEventListener("abort", onAbort);
  try {
    const args = buildRadioSpeechMixArgs(station.url, state.volume);
    child = spawn("ffmpeg", args, { stdio: ["pipe", "pipe", "ignore"] });
    const stdout = child.stdout;
    const stdin = child.stdin;
    if (!stdout || !stdin) throw new Error("Radio speech mixer pipes are unavailable");

    const resource = createAudioResource(stdout, { inputType: StreamType.Raw });

    stdin.end(voiceAudio);
    if (!await waitForFirstAudioChunk(stdout, 5_000, signal)) {
      if (signal?.aborted) return false;
      throw new Error("Radio speech mixer produced no audio before handoff");
    }
    if (signal?.aborted) return false;
    if (radioStates.get(guildId) !== state || state.paused || state.stationKey !== stationKey) {
      throw new Error("Radio playback changed before speech handoff");
    }

    // Keep the original stream untouched until the replacement has actual PCM
    // ready. This prevents failed/slow FFmpeg starts from ducking or cutting it.
    state.speechOverlayActive = true;
    state.player.stop();
    state.activeResource = resource;
    switchedToMixer = true;
    state.speechInterrupt = () => {
      if (child && child.exitCode === null) child.kill("SIGKILL");
      state.player.stop(true);
    };
    void fetchStream(station.url).then((stream) => {
      if (keepPrefetchedStream) prefetchedStream = stream;
      else stream.destroy();
    }).catch(() => null);

    succeeded = await new Promise<boolean>((resolveMix) => {
      let settled = false;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        state.player.off(AudioPlayerStatus.Idle, onIdle);
        state.player.off(AudioPlayerStatus.Playing, onPlaying);
        state.player.off("error", onPlayerError);
      };
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveMix(result);
      };
      const onIdle = () => {
        if (state.activeResource === resource && state.player.state.status === AudioPlayerStatus.Idle) finish(true);
      };
      const onPlaying = () => {
        try {
          onSpeechStart?.();
        } catch {
          // Avatar animation is optional and must never affect radio playback.
        }
      };
      const onPlayerError = () => finish(false);
      const onChildError = () => finish(false);
      const onChildClose = (code: number | null) => {
        if (code !== 0) finish(false);
      };

      state.player.once(AudioPlayerStatus.Idle, onIdle);
      state.player.once(AudioPlayerStatus.Playing, onPlaying);
      state.player.once("error", onPlayerError);
      child?.once("error", onChildError);
      child?.once("close", onChildClose);
      stdin.once("error", onChildError);
      timer = setTimeout(() => finish(false), 120_000);
      state.player.play(resource);
    });
  } catch (error) {
    if (!signal?.aborted) {
      logger.warn({ guildId, errorName: error instanceof Error ? error.name : "Error" }, "Live radio speech mix failed");
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (child && child.exitCode === null) child.kill("SIGKILL");
    keepPrefetchedStream = false;
    if (switchedToMixer && radioStates.get(guildId) === state && state.stationKey === stationKey && !state.paused) {
      await resumeRadioStation(guildId, stationKey, false, prefetchedStream);
    } else {
      prefetchedStream?.destroy();
    }
    state.speechOverlayActive = false;
    state.speechInterrupt = null;
  }
  // If the mixer took over and then failed, do not pause a second time: the
  // radio has already been restored. A failure before handoff can safely use
  // the existing pause-and-speak fallback.
  return succeeded || switchedToMixer;
}

/** Pause a non-station music source while TTS speaks, then resume it. */
export function pauseRadioForSpeech(guildId: string): (() => void) | null {
  const state = radioStates.get(guildId);
  if (!state) return null;
  const wasPlaying = state.player.state.status === AudioPlayerStatus.Playing;
  if (wasPlaying) state.player.pause(true);
  return () => {
    if (
      radioStates.get(guildId) === state
      && wasPlaying
      && !state.paused
      && state.player.state.status === AudioPlayerStatus.Paused
    ) {
      getVoiceConnection(guildId)?.subscribe(state.player);
      state.player.unpause();
    }
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

export function isRadioActive(guildId: string): boolean {
  return radioStates.has(guildId);
}

export function nowPlaying(guildId: string): EmbedBuilder | null {
  const state = radioStates.get(guildId);
  if (!state) return null;

  if (state.stationKey) {
    const station = RADIO_STATIONS[state.stationKey] ?? customStations.get(state.stationKey);
    if (!station) return null;
    return new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle("📻 Now Playing — Radio")
      .setDescription(`${station.emoji} **${station.name}**`)
      .addFields(
        { name: "Genre", value: station.genre, inline: true },
        { name: "Switch", value: `\`!radio <key>\``, inline: true },
        { name: "Stop", value: "`!radio leave`", inline: true },
      );
  }

  if (state.youtubeTitle) {
    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle("▶️ Now Playing — YouTube")
      .setDescription(`**${state.youtubeTitle}**`);
    if (state.youtubeUrl) embed.setFooter({ text: state.youtubeUrl });
    if (state.queue.length > 0) {
      embed.addFields({ name: "Queue", value: `${state.queue.length} video${state.queue.length !== 1 ? "s" : ""} remaining`, inline: true });
      if (state.queueName) embed.addFields({ name: "Playlist", value: state.queueName, inline: true });
    }
    return embed;
  }

  return null;
}
