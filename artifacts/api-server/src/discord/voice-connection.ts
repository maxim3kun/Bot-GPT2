// Connexion vocale : join/leave, coupure et reprise des réponses, sous-titres.
import {
  joinVoiceChannel,
  VoiceConnectionStatus,
  getVoiceConnection,
} from "@discordjs/voice";
import { type Message, type TextChannel, PermissionFlagsBits } from "discord.js";
import { replyNotInVoice, stopForGuild } from "./radio.js";
import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { getPrefix } from "./prefix-store.js";
import { publishActivityAvatarMode } from "./discord-activity-events.js";
import { guildStates, createGuildVoiceState } from "./voice-state.js";
import { setupReceiverForGuild } from "./voice-receiver.js";
import { subtitleChannelCanSend, subtitlePermissionWarning } from "./voice-subtitles.js";

export async function joinVoice(message: Message): Promise<void> {
  const voiceChannel = message.member?.voice.channel;
  if (!voiceChannel) {
    await replyNotInVoice(message);
    return;
  }

  const guildId = message.guildId!;
  const userPermissions = voiceChannel.permissionsFor(message.member!);
  const botMember = message.guild?.members.me;
  const botPermissions = botMember ? voiceChannel.permissionsFor(botMember) : null;
  if (!userPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
    || !botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    await message.reply("🔒 Je n’ai pas les permissions vocales nécessaires pour rejoindre ce salon.");
    return;
  }
  // Bug 1 fix: stop radio cleanly before taking over the connection
  stopForGuild(guildId);
  getVoiceConnection(guildId)?.destroy();

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId,
    adapterCreator: voiceChannel.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false,
  });

  createGuildVoiceState(message, guildId, connection, true);
  const prefix = getPrefix(guildId);
  const language = getEffectiveLanguage(guildId, message.author.id);

  connection.on(VoiceConnectionStatus.Ready, () => {
    logger.info({ guildId, channel: voiceChannel.name }, "Voice ready");
    const state = guildStates.get(guildId);
    const groqKey = process.env["GROQ_API_KEY"];
    if (state?.chatUsers.size && groqKey) setupReceiverForGuild(guildId, connection, groqKey);
  });

  connection.on(VoiceConnectionStatus.Disconnected, () => {
    guildStates.delete(guildId);
    publishActivityAvatarMode(guildId, "idle");
    logger.info({ guildId }, "Voice disconnected");
  });

  await message.reply(language === "fr"
    ? `✅ Connecté à **${voiceChannel.name}** ! 🎙️\n` +
      `• \`${prefix}voice say <texte>\` → je parle dans le salon\n` +
      `• Active \`${prefix}voice chat on\`, puis dis « MaximeGPT » et ta demande\n` +
      `• L’écoute est **désactivée** jusqu’à ce qu’un membre autorise sa voix avec \`${prefix}voice chat on\`\n` +
      `• Sous-titres **activés** dans ce salon · \`${prefix}subtitles\` pour les masquer\n` +
      `• \`${prefix}voice stop\` / \`${prefix}voice resume\` → couper / reprendre les réponses vocales\n` +
      `• \`${prefix}leave\` → quitter`
    : `✅ Connected to **${voiceChannel.name}**! 🎙️\n` +
      `• \`${prefix}voice say <text>\` → I speak in the channel\n` +
      `• Enable \`${prefix}voice chat on\`, then say “MaximeGPT” and your request\n` +
      `• Voice listening is **OFF** until a member opts in with \`${prefix}voice chat on\`\n` +
      `• Subtitles **ON** in this channel · \`${prefix}subtitles\` to hide them\n` +
      `• \`${prefix}voice stop\` / \`${prefix}voice resume\` → mute / unmute voice replies\n` +
      `• \`${prefix}leave\` → disconnect`);
}

export async function leaveVoice(message: Message): Promise<void> {
  const guildId = message.guildId!;
  const connection = getVoiceConnection(guildId);
  if (!connection) { await message.reply("❌ I'm not in a voice channel."); return; }
  if (message.member?.voice.channelId !== connection.joinConfig.channelId) {
    await message.reply("🔒 Rejoins le salon vocal du bot pour le déconnecter.");
    return;
  }
  guildStates.get(guildId)?.player.stop(true);
  connection.destroy();
  guildStates.delete(guildId);
  publishActivityAvatarMode(guildId, "idle");
  await message.reply("👋 Disconnected from the voice channel. See you!");
}

export async function voiceStop(message: Message): Promise<void> {
  const guildId = message.guildId!;
  const state = guildStates.get(guildId);
  const connection = getVoiceConnection(guildId);
  if (!state || !connection) { await message.reply("❌ I'm not in a voice channel. Use `!join` first."); return; }
  if (message.member?.voice.channelId !== connection.joinConfig.channelId) {
    await message.reply("🔒 Rejoins le salon vocal du bot pour contrôler ses réponses.");
    return;
  }
  state.active = false;
  state.player.stop();
  publishActivityAvatarMode(guildId, "paused", true);
  await message.reply("🔇 Muted. Use `!voice resume` to unmute.");
}

export async function voiceResume(message: Message): Promise<void> {
  const guildId = message.guildId!;
  const state = guildStates.get(guildId);
  const connection = getVoiceConnection(guildId);
  if (!state || !connection) { await message.reply("❌ I'm not in a voice channel. Use `!join` first."); return; }
  if (message.member?.voice.channelId !== connection.joinConfig.channelId) {
    await message.reply("🔒 Rejoins le salon vocal du bot pour contrôler ses réponses.");
    return;
  }
  state.active = true;
  publishActivityAvatarMode(guildId, state.chatUsers.size ? "listening" : "idle");
  await message.reply("🎙️ Voice mode resumed — I'll speak again!");
}

export async function toggleSubtitles(message: Message): Promise<void> {
  const guildId = message.guildId;
  if (!guildId) {
    await message.reply("Cette commande est disponible dans un serveur.");
    return;
  }
  const prefix = getPrefix(guildId);
  const state = guildStates.get(guildId);
  const connection = getVoiceConnection(guildId);
  if (!state || !connection) {
    await message.reply(`Rejoins d’abord le salon vocal avec \`${prefix}join\`; active ensuite \`${prefix}voice chat on\` pour autoriser ta voix.`);
    return;
  }
  if (!message.member?.voice.channelId || message.member.voice.channelId !== connection.joinConfig.channelId) {
    await message.reply("🔒 Rejoins le même salon vocal que le bot pour modifier les sous-titres.");
    return;
  }
  state.subtitles = !state.subtitles;
  // Subtitles follow the channel the command was just typed in — a stale
  // channel from an earlier !join made them appear "broken".
  state.textChannel = message.channel as TextChannel;
  const language = getEffectiveLanguage(guildId, message.author.id);

  if (state.subtitles) {
    const canSend = subtitleChannelCanSend(state.textChannel, message.guild?.members.me);
    await message.reply((language === "fr"
      ? `✅ **Sous-titres ON** dans ce salon. Seuls les membres ayant activé \`${prefix}voice chat on\` peuvent être transcrits.`
      : `✅ **Subtitles ON** in this channel. Only members who enabled \`${prefix}voice chat on\` can be transcribed.`)
      + (canSend ? "" : `\n${subtitlePermissionWarning(language)}`));
  } else {
    await message.reply(language === "fr"
      ? `🔕 **Sous-titres OFF**. Le chat vocal reste actif pour les membres autorisés; utilise \`${prefix}voice chat off\` pour arrêter ton écoute.`
      : `🔕 **Subtitles OFF**. Voice chat stays active for opted-in members; use \`${prefix}voice chat off\` to stop your own listening.`);
  }
}
