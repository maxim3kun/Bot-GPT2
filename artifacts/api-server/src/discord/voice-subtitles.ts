// Sous-titres vocaux : envoi résilient dans le salon texte courant.
// Un échec d'envoi (permission, salon supprimé, texte trop long) ne doit
// jamais interrompre le tour de conversation ni échouer en silence.
import { PermissionFlagsBits, type GuildMember, type TextChannel } from "discord.js";
import { logger } from "../lib/logger";
import type { GuildVoiceState } from "./voice-state.js";

/** Discord caps message content at 2 000 chars; keep a safety margin. */
export const SUBTITLE_MAX_CHARS = 1_900;
/** "Not understood" notices are rate-limited so a noisy room can't spam. */
export const NOT_UNDERSTOOD_COOLDOWN_MS = 30_000;

export function truncateSubtitle(content: string): string {
  return content.length <= SUBTITLE_MAX_CHARS
    ? content
    : `${content.slice(0, SUBTITLE_MAX_CHARS - 1)}…`;
}

/**
 * True when the bot may post subtitles in this text channel. Channels
 * without a permission resolver (threads, test doubles) are assumed OK —
 * the send itself is still guarded.
 */
export function subtitleChannelCanSend(
  channel: TextChannel,
  botMember: GuildMember | null | undefined,
): boolean {
  const resolver = (channel as { permissionsFor?: unknown }).permissionsFor;
  if (typeof resolver !== "function" || !botMember) return true;
  try {
    const permissions = (channel as TextChannel).permissionsFor(botMember);
    return Boolean(permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]));
  } catch {
    return true;
  }
}

export function subtitlePermissionWarning(language: string): string {
  return language === "fr"
    ? "⚠️ Je ne peux pas afficher les sous-titres dans ce salon : il me manque la permission de voir le salon ou d'y envoyer des messages. Active-la pour mon rôle, ou lance la commande depuis un salon où je peux écrire."
    : "⚠️ I can't show subtitles in this channel: I'm missing permission to view it or send messages there. Grant it to my role, or run the command from a channel where I can post.";
}

export type SubtitleToggleAction =
  | "enable-listening"
  | "disable-listening"
  | "hide"
  | "show";

/**
 * What !subtitles means for this member. Subtitles-only listeners toggle
 * their own listening off; voice-chat members (already listened to) toggle
 * the display; everyone else starts subtitles-only listening — no
 * !voice chat on required.
 */
export function decideSubtitleToggle(input: {
  subtitles: boolean;
  isChatUser: boolean;
  isSubtitleUser: boolean;
}): SubtitleToggleAction {
  if (input.isSubtitleUser) return "disable-listening";
  if (input.isChatUser) return input.subtitles ? "hide" : "show";
  return "enable-listening";
}

/** Post one subtitle line. Never throws; returns whether it was shown. */
export async function sendSubtitle(state: GuildVoiceState, content: string): Promise<boolean> {
  if (!state.subtitles) return false;
  try {
    await state.textChannel.send({
      content: truncateSubtitle(content),
      allowedMentions: { parse: [] },
    });
    state.subtitleSendFailures = 0;
    return true;
  } catch (err) {
    state.subtitleSendFailures += 1;
    logger.warn(
      { err, guildId: state.textChannel.guildId, failures: state.subtitleSendFailures },
      "Voice subtitle could not be posted (missing permission or deleted channel?)",
    );
    return false;
  }
}

/** "I didn't catch that" subtitle, at most once per cooldown per guild. */
export async function sendNotUnderstoodSubtitle(state: GuildVoiceState): Promise<boolean> {
  const now = Date.now();
  if (now - state.lastNotUnderstoodAt < NOT_UNDERSTOOD_COOLDOWN_MS) return false;
  state.lastNotUnderstoodAt = now;
  return sendSubtitle(
    state,
    "🎙️ Je n’ai pas compris cet extrait. Réessaie en parlant un peu plus longtemps.",
  );
}
