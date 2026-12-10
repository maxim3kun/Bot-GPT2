// Lecture audio vocale : animation de bouche Activity, lecture TTS, chime d’activation et interruption.
import {
  createAudioResource,
  AudioPlayerStatus,
  getVoiceConnection,
  StreamType,
} from "@discordjs/voice";
import { spawn } from "node:child_process";
import {
  pauseRadioForSpeech,
  radioStates,
  speakOverRadio,
  interruptRadioSpeech,
} from "./radio.js";
import { Readable } from "stream";
import { logger } from "../lib/logger";
import { createVoiceActivationChime } from "./voice-audio-policy.js";
import {
  hasActivityAvatarListeners,
  publishActivityAvatarMode,
  publishActivityAvatarMouthLevel,
} from "./discord-activity-events.js";
import { pcm16leToMouthLevels } from "./voice-mouth-meter.js";
import { speakingGuilds, activeVoiceReplies, guildStates } from "./voice-state.js";

const ACTIVITY_MOUTH_FRAME_MS = 60;
const MAX_MOUTH_PCM_BYTES = 12 * 1024 * 1024;

export async function decodeSpeechMouthLevels(guildId: string, audio: Buffer): Promise<number[]> {
  if (!hasActivityAvatarListeners(guildId) || audio.length === 0) return [];
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("ffmpeg", [
        "-hide_banner",
        "-loglevel", "error",
        "-i", "pipe:0",
        "-f", "s16le",
        "-ac", "1",
        "-ar", "8000",
        "pipe:1",
      ], { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      resolve([]);
      return;
    }
    const stdout = child.stdout;
    const stdin = child.stdin;
    if (!stdout || !stdin) {
      child.kill("SIGKILL");
      resolve([]);
      return;
    }

    let settled = false;
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish([]);
    }, 1_500);
    const finish = (levels: number[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(levels);
    };

    stdout.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_MOUTH_PCM_BYTES) {
        child.kill("SIGKILL");
        finish([]);
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", () => finish([]));
    child.once("close", (code) => {
      if (code !== 0 || settled) {
        finish([]);
        return;
      }
      finish(pcm16leToMouthLevels(Buffer.concat(chunks), 8_000, ACTIVITY_MOUTH_FRAME_MS));
    });
    stdin.once("error", () => finish([]));
    stdin.end(audio);
  });
}

function startActivityMouthAnimation(guildId: string, levels: number[], elapsedMs = 0): () => void {
  if (!levels.length) return () => undefined;
  let index = Math.floor(elapsedMs / ACTIVITY_MOUTH_FRAME_MS);
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const step = () => {
    if (!active) return;
    const level = levels[index];
    if (level === undefined) {
      active = false;
      publishActivityAvatarMouthLevel(guildId, 0);
      return;
    }
    index += 1;
    publishActivityAvatarMouthLevel(guildId, level);
    timer = setTimeout(step, ACTIVITY_MOUTH_FRAME_MS);
  };
  step();
  return () => {
    if (!active) return;
    active = false;
    if (timer) clearTimeout(timer);
    publishActivityAvatarMouthLevel(guildId, 0);
  };
}

export async function playAudioBufferInVoice(
  guildId: string,
  audio: Buffer,
  mouthLevels: number[] | Promise<number[]> = [],
  signal?: AbortSignal,
  onPlaybackStart?: () => void,
): Promise<boolean> {
  const state = guildStates.get(guildId);
  const connection = getVoiceConnection(guildId);
  if (!state || !state.active || !connection || !audio.length || signal?.aborted) return false;

  let stopMouthAnimation: () => void = () => undefined;
  let playbackActive = false;
  let animationLoadStarted = false;
  let playbackStartNotified = false;
  let playbackStartedAt = 0;
  const notifyPlaybackStart = () => {
    if (playbackStartNotified) return;
    playbackStartNotified = true;
    try { onPlaybackStart?.(); } catch { /* Metrics cannot block audio playback. */ }
  };
  const beginMouthAnimation = () => {
    if (!playbackActive) {
      playbackActive = true;
      playbackStartedAt = performance.now();
      notifyPlaybackStart();
    }
    if (animationLoadStarted) return;
    animationLoadStarted = true;
    void Promise.resolve(mouthLevels).then((levels) => {
      if (!playbackActive || signal?.aborted || !levels.length) return;
      stopMouthAnimation();
      stopMouthAnimation = startActivityMouthAnimation(
        guildId, levels, Math.max(0, performance.now() - playbackStartedAt),
      );
    }).catch(() => undefined);
  };
  const stopAnimation = () => {
    playbackActive = false;
    stopMouthAnimation();
  };
  const mixedWithRadio = await speakOverRadio(guildId, audio, beginMouthAnimation, signal);
  if (mixedWithRadio !== null) {
    stopAnimation();
    return mixedWithRadio && !signal?.aborted;
  }
  if (signal?.aborted) return false;
  const resumeRadio = pauseRadioForSpeech(guildId);
  try {
    connection.subscribe(state.player);
    const resource = createAudioResource(Readable.from(audio), { inputType: StreamType.Arbitrary });
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        state.player.off(AudioPlayerStatus.Idle, onIdle);
        state.player.off(AudioPlayerStatus.Playing, onPlaying);
        state.player.off("error", onError);
        stopAnimation();
      };
      const finish = (success: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(success);
      };
      const onIdle = () => finish(true);
      const onError = () => finish(false);
      const onPlaying = () => beginMouthAnimation();
      const timer = setTimeout(() => {
        state.player.stop();
        finish(false);
      }, 240_000);
      state.player.once(AudioPlayerStatus.Idle, onIdle);
      state.player.once(AudioPlayerStatus.Playing, onPlaying);
      state.player.once("error", onError);
      state.player.play(resource);
    });
  } catch (error) {
    logger.error({ error, guildId }, "TTS playback failed");
    return false;
  } finally {
    stopAnimation();
    resumeRadio?.();
  }
}

export async function playVoiceActivationChime(guildId: string): Promise<boolean> {
  const state = guildStates.get(guildId);
  if (!state || !state.active || state.chatUsers.size === 0 || speakingGuilds.has(guildId)) return false;
  const radio = radioStates.get(guildId);
  // Avoid restarting a live radio stream for a confirmation sound lasting only
  // a fraction of a second; the text confirmation already signals activation.
  if (radio?.stationKey && !radio.paused) return false;
  speakingGuilds.add(guildId);
  state.botSpeaking = true;
  try {
    return await playAudioBufferInVoice(guildId, createVoiceActivationChime());
  } finally {
    state.botSpeaking = false;
    state.botSpeakingUntil = Date.now() + 400;
    speakingGuilds.delete(guildId);
  }
}

/** Stop only the current spoken reply; keep listening and radio playback enabled. */
export function interruptVoiceReply(guildId: string): boolean {
  const state = guildStates.get(guildId);
  const controller = activeVoiceReplies.get(guildId);
  if (!state || !controller || !speakingGuilds.has(guildId)) return false;
  state.speechSequence++;
  state.botSpeaking = false;
  state.botSpeakingUntil = 0;
  speakingGuilds.delete(guildId);
  controller.abort();
  interruptRadioSpeech(guildId);
  state.player.stop(true);
  publishActivityAvatarMode(guildId, state.chatUsers.size ? "listening" : "idle", true);
  return true;
}
