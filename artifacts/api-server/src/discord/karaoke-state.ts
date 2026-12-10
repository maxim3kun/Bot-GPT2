import type { Message } from "discord.js";
import { getVoiceConnection } from "@discordjs/voice";
import { radioStates } from "./radio";
import { isInVoice, resubscribeVoicePlayer } from "./voice";
import type { LrcLine } from "./karaoke-lyrics-search.js";

// ── Finish messages ───────────────────────────────────────────────────────────

const FINISH_MESSAGES = [
  "Absolutely nailed it! 🎯",
  "That was incredible! 🔥",
  "You're a superstar! ⭐",
  "Flawless performance! 💫",
  "The crowd goes wild! 🙌",
  "Pure talent right there! 🎶",
  "Outstanding vocals! 🎤",
  "You killed it! 🏆",
  "Broadway is calling! 🎭",
  "Legendary session! 🌟",
];

let _finishMsgIdx = Math.floor(Math.random() * FINISH_MESSAGES.length);

export function nextFinishMessage(): string {
  const msg = FINISH_MESSAGES[_finishMsgIdx % FINISH_MESSAGES.length]!;
  _finishMsgIdx = (_finishMsgIdx + 1) % FINISH_MESSAGES.length;
  return msg;
}

// ── Audio sync offset ─────────────────────────────────────────────────────────
// Discord buffers ~2 s of audio before playing it to clients.  If we start the
// lyrics counter exactly when AudioPlayerStatus.Playing fires, the lyrics will
// be ~2 s ahead of what the user hears.  This offset delays the lyrics clock so
// they stay in sync with the perceived audio.  Adjust with !karaoke offset <s>.
const DEFAULT_KARAOKE_OFFSET_MS = 2000;
const karaokeOffsets = new Map<string, number>(); // guildId → offset in ms

export function setKaraokeOffset(guildId: string, ms: number): void {
  karaokeOffsets.set(guildId, ms);
}

export function getKaraokeOffset(guildId: string): number {
  return karaokeOffsets.get(guildId) ?? DEFAULT_KARAOKE_OFFSET_MS;
}

// ── Session state ─────────────────────────────────────────────────────────────

export interface KaraokeSession {
  guildId: string;
  lines: LrcLine[];
  embedMessage: Message;
  startTime: number;
  intervalId: NodeJS.Timeout | null;
  stopped: boolean;
  songTitle: string;
  artistName: string;
  lastEditedIdx: number;
}

export const karaokeSessions = new Map<string, KaraokeSession>();

// ── Karaoke queue ─────────────────────────────────────────────────────────────

export interface KaraokeQueueEntry {
  query: string;
  message: Message;
}

export const karaokeQueues = new Map<string, KaraokeQueueEntry[]>();

// ── Per-guild karaoke audio source preference ──────────────────────────────

export type KaraokeAudioSource = "youtube" | "soundcloud";
const karaokeSourceStore = new Map<string, KaraokeAudioSource>();

export function getGuildKaraokeSource(guildId: string): KaraokeAudioSource {
  return karaokeSourceStore.get(guildId) ?? "youtube";
}

export function setGuildKaraokeSource(guildId: string, source: KaraokeAudioSource): void {
  karaokeSourceStore.set(guildId, source);
}

/** Safely tear down radio audio without killing a voice (!join) session. */
export function cleanupKaraokeAudio(guildId: string): void {
  const state = radioStates.get(guildId);
  if (state) {
    state.player.stop();
    radioStates.delete(guildId);
  }
  if (!isInVoice(guildId)) {
    getVoiceConnection(guildId)?.destroy();
  } else {
    // Voice session still active — re-subscribe its player so TTS/subtitles keep working
    resubscribeVoicePlayer(guildId);
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export function stopKaraokeSession(guildId: string): boolean {
  const s = karaokeSessions.get(guildId);
  if (!s) return false;
  s.stopped = true;
  if (s.intervalId) clearInterval(s.intervalId);
  karaokeSessions.delete(guildId);
  return true;
}

export function isKaraokeActive(guildId: string): boolean {
  return karaokeSessions.has(guildId);
}
