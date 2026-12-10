// État radio par serveur : callbacks, filtres FX, commandes vocales en attente, timers et volume.
import { type AudioPlayer, getVoiceConnection } from "@discordjs/voice";
import { type Message, type TextChannel } from "discord.js";
import { type PlaybackAuthorization } from "./audio-queue-access.js";

// ── Activity callback — bot.ts registers this to update client presence ────────
export let _activityCallback: ((title: string | null) => void) | null = null;

export function setActivityCallback(cb: (title: string | null) => void): void {
  _activityCallback = cb;
}

// ── Channel-name callback — bot.ts registers this to rename the voice channel ──
export let _channelNameCallback: ((guildId: string, title: string | null) => void) | null = null;

export function setChannelNameCallback(cb: (guildId: string, title: string | null) => void): void {
  _channelNameCallback = cb;
}

// ── Per-guild audio FX filter ─────────────────────────────────────────────────

const guildFxFilter = new Map<string, string>();

export function setGuildFx(guildId: string, filter: string | null): void {
  if (filter) guildFxFilter.set(guildId, filter);
  else guildFxFilter.delete(guildId);
}

export function getGuildFx(guildId: string): string | null {
  return guildFxFilter.get(guildId) ?? null;
}

// ── Pending voice commands (auto-retry after joining voice) ───────────────────

const pendingVoiceCmds = new Map<string, {
  fn: () => Promise<void>;
  userId: string;
  expires: number;
}>();

// ── Bug 2 fix: periodic cleanup so expired closures don't accumulate forever ──
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of pendingVoiceCmds) {
    if (v.expires < now) pendingVoiceCmds.delete(k);
  }
}, 5 * 60 * 1000);

export function registerPendingVoiceCmd(key: string, userId: string, fn: () => Promise<void>): void {
  const now = Date.now();
  for (const [k, v] of pendingVoiceCmds) {
    if (v.expires < now) pendingVoiceCmds.delete(k);
  }
  pendingVoiceCmds.set(key, { fn, userId, expires: now + 60 * 1000 }); // 1-minute window
}

/** Auto-run: find and consume any pending command for a user (called on voiceStateUpdate). */
export function consumePendingVoiceCmdByUser(userId: string): (() => Promise<void>) | null {
  const now = Date.now();
  for (const [key, entry] of pendingVoiceCmds) {
    if (entry.expires < now) { pendingVoiceCmds.delete(key); continue; }
    if (entry.userId === userId) {
      pendingVoiceCmds.delete(key);
      return entry.fn;
    }
  }
  return null;
}

export function consumePendingVoiceCmd(key: string, userId: string): (() => Promise<void>) | null {
  const entry = pendingVoiceCmds.get(key);
  if (!entry) return null;
  if (entry.userId !== userId) return null;
  if (entry.expires < Date.now()) { pendingVoiceCmds.delete(key); return null; }
  pendingVoiceCmds.delete(key);
  return entry.fn;
}

// ── State ─────────────────────────────────────────────────────────────────────
export interface RadioState {
  player: AudioPlayer;
  stationKey: string | null;
  youtubeTitle: string | null;
  youtubeUrl: string | null;
  youtubeStartTime: number | null;
  isLive: boolean;
  queue: string[];
  queueMessages: (Message | null)[];
  queueName: string | null;
  notifyChannel: TextChannel | null;
  guildId: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  aloneTimer: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
  nowPlayingMsg: Message | null;
  paused: boolean;
  requestedBy: string | null;
  /** Set by soundboard: what to resume after the effect finishes */
  sbResume: { stationKey: string } | { youtubeUrl: string; authorize?: PlaybackAuthorization } | null;
  /** Current volume level (1.0 = 100%) */
  volume: number;
  speechOverlayActive: boolean;
  speechInterrupt: (() => void) | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  activeResource: any | null;
}

export const radioStates = new Map<string, RadioState>();

/** Interrupt the active radio/TTS mix while preserving the station for resume. */
export function interruptRadioSpeech(guildId: string): boolean {
  const state = radioStates.get(guildId);
  if (!state?.speechOverlayActive || !state.speechInterrupt) return false;
  state.speechInterrupt();
  return true;
}

// ── Auto-disconnect helpers ────────────────────────────────────────────────────

const IDLE_TIMEOUT_MS   = 2 * 60 * 1000;

const ALONE_TIMEOUT_MS  = 5 * 60 * 1000;

export function clearIdleTimer(state: RadioState): void {
  if (state.idleTimer) { clearTimeout(state.idleTimer); state.idleTimer = null; }
}

export function clearAloneTimer(state: RadioState): void {
  if (state.aloneTimer) { clearTimeout(state.aloneTimer); state.aloneTimer = null; }
}

function autoDisconnect(guildId: string, reason: string): void {
  const state = radioStates.get(guildId);
  if (!state) return;
  clearIdleTimer(state);
  clearAloneTimer(state);
  state.player.stop();
  radioStates.delete(guildId);
  getVoiceConnection(guildId)?.destroy();
  state.notifyChannel?.send(reason).catch(() => null);
}

export function startIdleTimer(guildId: string): void {
  const state = radioStates.get(guildId);
  if (!state || state.idleTimer) return;
  state.idleTimer = setTimeout(() => {
    const cur = radioStates.get(guildId);
    if (!cur || cur.stationKey || cur.queue.length > 0 || cur.youtubeTitle) return;
    autoDisconnect(guildId, "😴 Inactive for 2 minutes — leaving the voice channel.");
  }, IDLE_TIMEOUT_MS);
}

/** Called from bot.ts voiceStateUpdate — pass true when bot is alone, false when users are present. */
export function onVoiceAloneChange(guildId: string, isAlone: boolean): void {
  const state = radioStates.get(guildId);
  if (!state) return;
  if (isAlone) {
    if (!state.aloneTimer) {
      state.aloneTimer = setTimeout(() => {
        autoDisconnect(guildId, "😶 Alone in the channel for 5 minutes — disconnecting.");
      }, ALONE_TIMEOUT_MS);
    }
  } else {
    clearAloneTimer(state);
  }
}

// voice.ts registers a callback so radio can take over playback without
// shutting down an explicitly enabled voice-chat receiver.
export let _voiceCleanupHook: ((guildId: string) => void) | null = null;

export function setVoiceCleanupHook(fn: (guildId: string) => void): void {
  _voiceCleanupHook = fn;
}

/** Set playback volume for a guild. Level: 0.0–2.0 (1.0 = 100%). */
export function setVolume(guildId: string, level: number): boolean {
  const state = radioStates.get(guildId);
  if (!state) return false;
  const clamped = Math.max(0.1, Math.min(2.0, level));
  state.volume = clamped;
  state.activeResource?.volume?.setVolume(clamped);
  return true;
}

/** Get current volume for a guild (0.0–2.0). */
export function getVolume(guildId: string): number {
  return radioStates.get(guildId)?.volume ?? 1.0;
}
