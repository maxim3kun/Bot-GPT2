// Connexion vocale : join/leave, coupure et reprise des réponses, sous-titres.
import {
  joinVoiceChannel,
  VoiceConnectionStatus,
  getVoiceConnection,
  entersState,
} from "@discordjs/voice";
import { type Message, type TextChannel, PermissionFlagsBits } from "discord.js";
import { replyNotInVoice, stopForGuild, radioStates } from "./radio.js";
import { logger } from "../lib/logger";
import { getEffectiveLanguage } from "./effective-language.js";
import { getPrefix } from "./prefix-store.js";
import { publishActivityAvatarMode } from "./discord-activity-events.js";
import { guildStates, createGuildVoiceState } from "./voice-state.js";
import { setupReceiverForGuild } from "./voice-receiver.js";
import { subtitleChannelCanSend, subtitlePermissionWarning, decideSubtitleToggle } from "./voice-subtitles.js";
import { getConsent, requireConsent } from "./ai-consent.js";
import { voiceChatAccessAllowed, disableSubtitlesForUser } from "./voice-chat-access.js";
import { checkCommandBlock, sendBlockedMessage } from "./command-suggest.js";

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
    if ((state?.chatUsers.size || state?.subtitleUsers.size) && groqKey) setupReceiverForGuild(guildId, connection, groqKey);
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
      `• L’écoute est **désactivée** jusqu’à ce qu’un membre autorise sa voix\n` +
      `• \`${prefix}subtitles\` → je t’écoute et j’affiche tes sous-titres ici, sans chat vocal\n` +
      `• \`${prefix}voice stop\` / \`${prefix}voice resume\` → couper / reprendre les réponses vocales\n` +
      `• \`${prefix}leave\` → quitter`
    : `✅ Connected to **${voiceChannel.name}**! 🎙️\n` +
      `• \`${prefix}voice say <text>\` → I speak in the channel\n` +
      `• Enable \`${prefix}voice chat on\`, then say “MaximeGPT” and your request\n` +
      `• Voice listening is **OFF** until a member opts in\n` +
      `• \`${prefix}subtitles\` → I listen to you and show your subtitles here, no voice chat needed\n` +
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
    await message.reply("Cette commande est disponible dans un serveur. / This command works in a server.");
    return;
  }
  const prefix = getPrefix(guildId);
  const language = getEffectiveLanguage(guildId, message.author.id);
  const fr = language === "fr";
  let state = guildStates.get(guildId);
  let connection = getVoiceConnection(guildId);
  const action = decideSubtitleToggle({
    subtitles: state?.subtitles ?? true,
    isChatUser: state?.chatUsers.has(message.author.id) ?? false,
    isSubtitleUser: state?.subtitleUsers.has(message.author.id) ?? false,
  });

  // Second !subtitles: stop this member's subtitles-only listening.
  if (action === "disable-listening" && state) {
    disableSubtitlesForUser(guildId, message.author.id);
    await message.reply(fr
      ? `🔕 **Sous-titres OFF** pour toi : je ne t’écoute plus. Tape \`${prefix}subtitles\` pour les relancer.`
      : `🔕 **Subtitles OFF** for you: I'm no longer listening to you. Type \`${prefix}subtitles\` to start again.`);
    return;
  }

  // Voice-chat members already are listened to: !subtitles only
  // shows/hides the written display, as before.
  if ((action === "hide" || action === "show") && state && connection) {
    if (!message.member?.voice.channelId || message.member.voice.channelId !== connection.joinConfig.channelId) {
      await message.reply(fr
        ? "🔒 Rejoins le même salon vocal que le bot pour modifier les sous-titres."
        : "🔒 Join the bot's voice channel to change the subtitles.");
      return;
    }
    state.subtitles = action === "show";
    state.textChannel = message.channel as TextChannel;
    if (state.subtitles) {
      const canSend = subtitleChannelCanSend(state.textChannel, message.guild?.members.me);
      await message.reply((fr
        ? `✅ **Sous-titres ON** dans ce salon.`
        : `✅ **Subtitles ON** in this channel.`)
        + (canSend ? "" : `\n${subtitlePermissionWarning(language)}`));
    } else {
      await message.reply(fr
        ? `🔕 **Sous-titres OFF**. Le chat vocal reste actif; \`${prefix}subtitles\` pour les réafficher, \`${prefix}voice chat off\` pour arrêter ton écoute.`
        : `🔕 **Subtitles OFF**. Voice chat stays active; \`${prefix}subtitles\` to show them again, \`${prefix}voice chat off\` to stop your listening.`);
    }
    return;
  }

  // Everyone else: !subtitles alone starts subtitles-only listening for
  // the member who typed it — no !voice chat on needed. The bot is
  // usually already in the voice channel; if not, it joins the member's.
  const voiceChannel = message.member?.voice.channel;
  if (!voiceChannel) {
    await message.reply(fr
      ? `🎙️ Rejoins d’abord un salon vocal, puis tape \`${prefix}subtitles\` : je te rejoins, je t’écoute et j’affiche tes sous-titres ici.`
      : `🎙️ Join a voice channel first, then type \`${prefix}subtitles\`: I'll join you, listen, and show your subtitles here.`);
    return;
  }
  if (connection && connection.joinConfig.channelId !== voiceChannel.id) {
    await message.reply(fr
      ? `❌ Je suis déjà dans un autre salon vocal. Déplace-moi avec \`${prefix}join\`, puis tape \`${prefix}subtitles\`.`
      : `❌ I'm already in another voice channel. Move me with \`${prefix}join\`, then type \`${prefix}subtitles\`.`);
    return;
  }
  const groqKey = process.env["GROQ_API_KEY"];
  if (!groqKey) {
    await message.reply(fr
      ? "⚠️ La transcription vocale n’est pas configurée. Aucune voix ne sera écoutée."
      : "⚠️ Voice transcription isn't configured. No voice will be listened to.");
    return;
  }
  // Same consent as voice chat: only this member's voice is transcribed,
  // sent to Groq, never kept. Others opt in with their own !subtitles.
  // requireConsent shows the consent prompt / refusal message itself.
  if (!await requireConsent(message, language) || await getConsent(message.author.id) !== "accepted") return;
  const botMember = message.guild?.members.me;
  const userPermissions = voiceChannel.permissionsFor(message.member!);
  const botPermissions = botMember ? voiceChannel.permissionsFor(botMember) : null;
  if (!userPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
    || !botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])) {
    await message.reply(fr
      ? "🔒 Les permissions vocales ne permettent pas d’activer les sous-titres ici."
      : "🔒 Voice permissions don't allow enabling subtitles here.");
    return;
  }
  if (!await voiceChatAccessAllowed(message)) {
    if (checkCommandBlock(message.author.id).blocked) {
      await sendBlockedMessage(message, checkCommandBlock(message.author.id), prefix);
    } else {
      await message.reply(fr
        ? "🔒 L’écoute vocale est désactivée sur ce serveur ou ses réglages ne peuvent pas être vérifiés."
        : "🔒 Voice listening is disabled on this server or its settings can't be verified.");
    }
    return;
  }

  if (!connection) {
    connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch {
      connection.destroy();
      await message.reply(fr
        ? "❌ Je n’ai pas réussi à rejoindre le salon vocal. Vérifie mes permissions et réessaie."
        : "❌ I couldn't join the voice channel. Check my permissions and try again.");
      return;
    }
    // Fresh connection: rebuild the state (opt-ins carry over) so the
    // receiver registers on this connection.
    state = createGuildVoiceState(message, guildId, connection, !radioStates.has(guildId));
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      guildStates.delete(guildId);
      publishActivityAvatarMode(guildId, "idle");
    });
  } else if (!state) {
    state = createGuildVoiceState(message, guildId, connection, !radioStates.has(guildId));
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      guildStates.delete(guildId);
      publishActivityAvatarMode(guildId, "idle");
    });
  }

  state.subtitleUsers.add(message.author.id);
  state.subtitleMessages.set(message.author.id, message);
  state.subtitles = true;
  state.textChannel = message.channel as TextChannel;
  publishActivityAvatarMode(guildId, "listening");
  setupReceiverForGuild(guildId, connection, groqKey);
  const canSend = subtitleChannelCanSend(state.textChannel, message.guild?.members.me);
  await message.reply((fr
    ? `✅ **Sous-titres ON** dans ce salon : je t’écoute dans **${voiceChannel.name}** et j’affiche ce que tu dis ici. Pas besoin de \`${prefix}voice chat on\`. Chaque autre personne tape \`${prefix}subtitles\` pour ses propres sous-titres. \`${prefix}subtitles\` à nouveau pour arrêter.`
    : `✅ **Subtitles ON** in this channel: I'm listening to you in **${voiceChannel.name}** and showing what you say here. No \`${prefix}voice chat on\` needed. Everyone else types \`${prefix}subtitles\` for their own subtitles. \`${prefix}subtitles\` again to stop.`)
    + (canSend ? "" : `\n${subtitlePermissionWarning(language)}`));
}
