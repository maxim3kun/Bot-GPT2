// Chat vocal IA : activation et désactivation de l’écoute autorisée par membre.
import {
  joinVoiceChannel,
  VoiceConnectionStatus,
  getVoiceConnection,
  entersState,
} from "@discordjs/voice";
import { type Message, type TextChannel, PermissionFlagsBits } from "discord.js";
import { radioStates, replyNotInVoice } from "./radio.js";
import { logger } from "../lib/logger";
import { getConsent, requireConsent } from "./ai-consent.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { checkCommandBlock, sendBlockedMessage } from "./command-suggest.js";
import { getPrefix } from "./prefix-store.js";
import { publishActivityAvatarMode } from "./discord-activity-events.js";
import { guildStates, activationChimeTimers, createGuildVoiceState, voiceChatTurnHandler } from "./voice-state.js";
import { voiceChatAccessAllowed, disableVoiceChatForUser } from "./voice-chat-access.js";
import { setupReceiverForGuild } from "./voice-receiver.js";
import { playVoiceActivationChime } from "./voice-playback.js";
import { subtitleChannelCanSend, subtitlePermissionWarning } from "./voice-subtitles.js";

export async function enableVoiceChat(message: Message): Promise<boolean> {
  const guildId = message.guildId;
  const channel = message.member?.voice.channel;
  if (!guildId || !channel) {
    await replyNotInVoice(message);
    return false;
  }

  const groqKey = process.env["GROQ_API_KEY"];
  if (!groqKey) {
    await message.reply("⚠️ La transcription vocale n’est pas configurée. Aucune voix ne sera écoutée.");
    return false;
  }
  if (!voiceChatTurnHandler) {
    await message.reply("⚠️ Le chat vocal IA n’est pas disponible pour le moment.");
    return false;
  }
  const language = getEffectiveLanguage(guildId, message.author.id);
  if (!await requireConsent(message, language) || await getConsent(message.author.id) !== "accepted") return false;

  const botMember = message.guild?.members.me;
  const userPermissions = channel?.permissionsFor(message.member);
  const botPermissions = channel && botMember ? channel.permissionsFor(botMember) : null;
  if (!userPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
    || !botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])) {
    await message.reply("🔒 Les permissions vocales ne permettent pas d’activer le chat ici.");
    return false;
  }
  if (!await voiceChatAccessAllowed(message)) {
    if (checkCommandBlock(message.author.id).blocked) {
      await sendBlockedMessage(message, checkCommandBlock(message.author.id), getPrefix(guildId));
    } else {
      await message.reply("🔒 Le chat vocal IA est désactivé ou ses réglages ne peuvent pas être vérifiés.");
    }
    return false;
  }

  let connection = getVoiceConnection(guildId);
  if (connection && connection.joinConfig.channelId !== channel.id) {
    await message.reply("❌ Le bot est déjà dans un autre salon vocal. Déplace-le avec `!join`, puis relance `!voice chat on`.");
    return false;
  }
  if (!connection) {
    connection = joinVoiceChannel({
      channelId: channel.id,
      guildId,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch {
      connection.destroy();
      await message.reply("❌ Je n’ai pas réussi à rejoindre le salon vocal. Vérifie mes permissions et réessaie.");
      return false;
    }
  }

  let state = guildStates.get(guildId);
  if (!state) {
    // Reuse a radio connection in place. Subscribing the idle voice-chat player
    // here would replace the radio's active player and cut the music.
    state = createGuildVoiceState(message, guildId, connection, !radioStates.has(guildId));
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      guildStates.delete(guildId);
      publishActivityAvatarMode(guildId, "idle");
    });
  }

  // Voice chat supersedes subtitles-only listening for this member, so
  // !subtitles goes back to showing/hiding the display for them.
  state.subtitleUsers.delete(message.author.id);
  state.subtitleMessages.delete(message.author.id);
  state.chatUsers.add(message.author.id);
  state.chatMessages.set(message.author.id, message);
  // Subtitles land in the channel where voice chat was just enabled, not
  // wherever an earlier !join happened to be typed.
  state.textChannel = message.channel as TextChannel;
  publishActivityAvatarMode(guildId, "listening");
  setupReceiverForGuild(guildId, connection, groqKey);
  const prefix = getPrefix(guildId);
  const canSendSubtitles = !state.subtitles
    || subtitleChannelCanSend(state.textChannel, message.guild?.members.me);
  await message.reply((language === "fr"
    ? `✅ **Chat vocal activé dans ${channel.name}.** Seule ta voix est écoutée; l’audio n’est pas conservé. ` +
      `Dis « MaximeGPT » avant ta demande, ou adresse-lui clairement ta phrase. ` +
      (state.subtitles
        ? `Sous-titres **activés** dans ce salon · \`${prefix}subtitles\` pour les masquer`
        : `Sous-titres désactivés · \`${prefix}subtitles\` pour les afficher`) +
      ` · \`${prefix}voice chat off\` pour arrêter.`
    : `✅ **Voice chat enabled in ${channel.name}.** Only your voice is listened to; audio is not stored. ` +
      `Say “MaximeGPT” before your request, or address it clearly. ` +
      (state.subtitles
        ? `Subtitles **ON** in this channel · \`${prefix}subtitles\` to hide them`
        : `Subtitles off · \`${prefix}subtitles\` to show them`) +
      ` · \`${prefix}voice chat off\` to stop.`)
    + (canSendSubtitles ? "" : `\n${subtitlePermissionWarning(language)}`));
  const previousChime = activationChimeTimers.get(guildId);
  if (previousChime) clearTimeout(previousChime);
  const chimeTimer = setTimeout(() => {
    activationChimeTimers.delete(guildId);
    if (!guildStates.get(guildId)?.chatUsers.has(message.author.id)) return;
    void playVoiceActivationChime(guildId).catch((error) => {
      logger.warn({ guildId, errorName: error instanceof Error ? error.name : "Error" }, "Voice activation sound failed");
    });
  }, 250);
  activationChimeTimers.set(guildId, chimeTimer);
  return true;
}

export async function disableVoiceChat(message: Message): Promise<boolean> {
  if (!message.guildId) return false;
  const wasEnabled = Boolean(guildStates.get(message.guildId)?.chatUsers.has(message.author.id));
  await disableVoiceChatForUser(message.guildId, message.author.id);
  await message.reply(wasEnabled
    ? "🔕 Ton chat vocal est désactivé. Ta voix ne sera plus transcrite."
    : "Le chat vocal n’était pas activé pour toi.");
  return wasEnabled;
}
