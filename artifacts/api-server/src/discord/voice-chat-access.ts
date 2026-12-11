// Accès au chat vocal : présence dans le salon, consentement, réglages du serveur et désactivation par membre.
import { getVoiceConnection } from "@discordjs/voice";
import { type Message, PermissionFlagsBits } from "discord.js";
import { getConsent } from "./ai-consent.js";
import { isFeatureEnabled } from "../bootstrap/feature-flags.js";
import { getGuildFeatures } from "../lib/features-store.js";
import { checkCommandBlock } from "./command-suggest.js";
import { publishActivityAvatarMode } from "./discord-activity-events.js";
import { guildStates, activationChimeTimers, type GuildVoiceState } from "./voice-state.js";

export function userStillInVoiceChat(state: GuildVoiceState, guildId: string, userId: string): boolean {
  const message = state.chatMessages.get(userId) ?? state.subtitleMessages.get(userId);
  const connection = getVoiceConnection(guildId);
  const channel = message?.member?.voice.channel;
  const botMember = message?.guild?.members.me;
  const userPermissions = channel && message?.member ? channel.permissionsFor(message.member) : null;
  const botPermissions = channel && botMember ? channel.permissionsFor(botMember) : null;
  return Boolean(
    (state.chatUsers.has(userId) || state.subtitleUsers.has(userId))
    && message?.member?.voice.channelId
    && connection?.joinConfig.channelId === message.member.voice.channelId
    && userPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
    && botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
  );
}

export async function voiceChatAccessAllowed(message: Message): Promise<boolean> {
  if (!message.guildId || !isFeatureEnabled("ai") || !isFeatureEnabled("voice")
    || await getConsent(message.author.id) !== "accepted"
    || checkCommandBlock(message.author.id).blocked) return false;
  try {
    const features = await getGuildFeatures(message.guildId, { failClosed: true });
    return features.find(feature => feature.name === "ai_chat")?.enabled === true;
  } catch {
    return false;
  }
}

export async function disableVoiceChatForUser(guildId: string, userId: string): Promise<void> {
  const state = guildStates.get(guildId);
  if (!state) return;
  state.chatUsers.delete(userId);
  state.chatMessages.delete(userId);
  const pendingChime = activationChimeTimers.get(guildId);
  if (pendingChime) {
    clearTimeout(pendingChime);
    activationChimeTimers.delete(guildId);
  }
  const capture = state.activeCaptures.get(userId);
  if (capture) {
    capture.abortController?.abort();
    capture.stream.destroy();
    state.activeCaptures.delete(userId);
  }
  state.listeningUsers.delete(userId);
  publishActivityAvatarMode(
    guildId,
    state.chatUsers.size === 0 ? "idle" : state.active ? "listening" : "paused",
  );
}

/** Stop subtitles-only listening for one member (voice chat untouched). */
export function disableSubtitlesForUser(guildId: string, userId: string): void {
  const state = guildStates.get(guildId);
  if (!state) return;
  state.subtitleUsers.delete(userId);
  state.subtitleMessages.delete(userId);
  if (!state.chatUsers.has(userId)) {
    const capture = state.activeCaptures.get(userId);
    if (capture) {
      capture.abortController?.abort();
      capture.stream.destroy();
      state.activeCaptures.delete(userId);
    }
    state.listeningUsers.delete(userId);
  }
  if (state.subtitleUsers.size === 0 && state.chatUsers.size === 0) {
    state.subtitles = false;
    publishActivityAvatarMode(guildId, "idle");
  }
}

/** Stop every kind of listening for one member (access revoked). */
export async function disableListeningForUser(guildId: string, userId: string): Promise<void> {
  disableSubtitlesForUser(guildId, userId);
  await disableVoiceChatForUser(guildId, userId);
}
