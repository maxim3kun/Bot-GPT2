// État vocal par serveur : sessions, verrous de parole, handler de tour de chat et requêtes d’état.
import {
  createAudioPlayer,
  NoSubscriberBehavior,
  getVoiceConnection,
  type VoiceConnection,
} from "@discordjs/voice";
import { type Message, type TextChannel } from "discord.js";
import { setVoiceCleanupHook } from "./radio.js";
import { logger } from "../lib/logger";

export const speakingGuilds = new Set<string>();
/** PCM bytes of speech needed to barge in over the bot (default 16 000,
 *  about 80 ms). Lower interrupts faster but risks echo triggers;
 *  bounded 4 000–64 000 via VOICE_INTERRUPTION_PCM_BYTES. */
export const INTERRUPTION_PCM_THRESHOLD_BYTES = (() => {
  const parsed = Number(process.env["VOICE_INTERRUPTION_PCM_BYTES"]);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.max(4_000, Math.min(64_000, Math.floor(parsed)))
    : 16_000;
})();
export const activeVoiceReplies = new Map<string, AbortController>();

// ── State ─────────────────────────────────────────────────────────────────────

export interface GuildVoiceState {
  textChannel: TextChannel;
  player: ReturnType<typeof createAudioPlayer>;
  active: boolean;
  subtitles: boolean;
  listeningUsers: Set<string>;
  chatUsers: Set<string>;
  chatMessages: Map<string, Message>;
  activeCaptures: Map<string, {
    stream: { destroy(): unknown };
    abortController: AbortController | null;
    interruptOnly: boolean;
    interruptedPlayback: boolean;
    interruptionPcmBytes: number;
  }>;
  botName: string;
  speechSequence: number;
  /** True while the bot is playing TTS — suppress self-transcription. */
  botSpeaking: boolean;
  /** Timestamp (ms) when the bot last finished speaking — short cooldown. */
  botSpeakingUntil: number;
  /**
   * True once setupReceiverForGuild has registered its listener on this
   * connection. Prevents duplicate listeners when !subtitles is toggled
   * multiple times — the single listener checks state.subtitles at runtime.
   */
  receiverSetUp: boolean;
}

export const guildStates = new Map<string, GuildVoiceState>();
export const activationChimeTimers = new Map<string, ReturnType<typeof setTimeout>>();

export interface VoiceChatTurnContext {
  guildId: string;
  userId: string;
  transcript: string;
  message: Message;
  speechEndedAt: number;
  interruptOnly?: boolean;
}
export type VoiceChatTurnHandler = (context: VoiceChatTurnContext) => Promise<boolean>;
export let voiceChatTurnHandler: VoiceChatTurnHandler | null = null;

export function createGuildVoiceState(
  message: Message,
  guildId: string,
  connection: VoiceConnection,
  subscribePlayer: boolean,
): GuildVoiceState {
  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
  const state: GuildVoiceState = {
    textChannel: message.channel as TextChannel,
    player,
    active: true,
    subtitles: false,
    listeningUsers: new Set(),
    chatUsers: new Set(),
    chatMessages: new Map(),
    activeCaptures: new Map(),
    botName: message.guild?.members.me?.displayName ?? "Bot",
    botSpeaking: false,
    botSpeakingUntil: 0,
    speechSequence: 0,
    receiverSetUp: false,
  };
  guildStates.set(guildId, state);
  if (subscribePlayer) connection.subscribe(player);
  return state;
}

export function setVoiceChatTurnHandler(handler: VoiceChatTurnHandler): void {
  voiceChatTurnHandler = handler;
}

export async function sendVoiceChatResponse<T>(
  sendText: () => Promise<T>,
  speak: (() => Promise<unknown>) | null,
  showText: boolean,
): Promise<T | null> {
  // Text is opt-in through !subtitles; audio playback remains independent.
  const message = showText ? await sendText() : null;
  if (speak) await speak().catch(() => false);
  return message;
}

// Radio takes over playback without discarding members' explicit voice-chat opt-in.
setVoiceCleanupHook((guildId: string) => {
  const s = guildStates.get(guildId);
  if (s) {
    s.active = false;
    s.player.stop();
    if (s.chatUsers.size > 0) {
      s.active = true;
      s.botSpeaking = false;
      logger.info({ guildId, optedInUsers: s.chatUsers.size }, "Voice chat receiver preserved while radio takes playback");
      return;
    }
    guildStates.delete(guildId);
    logger.info({ guildId }, "Voice: TTS state cleaned up — radio took over connection");
  }
});

// ── Public API ────────────────────────────────────────────────────────────────

export function isInVoice(guildId: string): boolean {
  return guildStates.has(guildId);
}

export function voiceSubtitlesEnabled(guildId: string): boolean {
  return guildStates.get(guildId)?.subtitles ?? false;
}

export function isVoiceChatEnabledForUser(guildId: string, userId: string): boolean {
  return guildStates.get(guildId)?.chatUsers.has(userId) ?? false;
}

export function shouldShowVoiceReplyText(subtitlesEnabled: boolean, hasInteractiveComponents: boolean): boolean {
  return subtitlesEnabled || hasInteractiveComponents;
}

export function resubscribeVoicePlayer(guildId: string): void {
  const state = guildStates.get(guildId);
  const connection = getVoiceConnection(guildId);
  if (!state || !connection) return;
  connection.subscribe(state.player);
}
