import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  type GuildBasedChannel,
  type Message,
  type TextBasedChannel,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { isFeatureEnabled } from "../bootstrap/feature-flags.js";
import { getGuildFeatures } from "../lib/features-store.js";
import { checkCommandBlock, sendBlockedMessage } from "./command-suggest.js";
import { getConsent } from "./ai-consent.js";
import { isVoiceChatEnabledForUser } from "./voice.js";
import type { VoiceMessageIntent } from "./voice-action-intent.js";
import { getPrefix } from "./prefix-store.js";

const CONFIRMATION_TTL_MS = 2 * 60_000;
const MAX_MESSAGE_LENGTH = 1_500;
const pendingRequesters = new Set<string>();
const lastSentAt = new Map<string, number>();

type VoiceSendTarget = {
  channel: GuildBasedChannel & TextBasedChannel;
  name: string;
  voiceChannelId: string | null;
};

function text(language: string, french: string, english: string): string {
  return language === "fr" ? french : english;
}

function sendableTextChannel(channel: unknown): channel is GuildBasedChannel & TextBasedChannel & {
  send: (payload: { content: string; allowedMentions: { parse: [] } }) => Promise<unknown>;
} {
  return Boolean(channel && typeof channel === "object" && "isSendable" in channel
    && typeof (channel as { isSendable?: unknown }).isSendable === "function"
    && (channel as { isSendable: () => boolean }).isSendable());
}

async function resolveVoiceTarget(message: Message, intent: Extract<VoiceMessageIntent, { kind: "channel" }>): Promise<VoiceSendTarget | null> {
  const guild = message.guild;
  const member = message.member;
  if (!guild || !member) return null;
  if (intent.destination === "current") {
    return sendableTextChannel(message.channel)
      ? { channel: message.channel, name: "salon courant", voiceChannelId: member.voice.channelId }
      : null;
  }
  const channel = member.voice.channel;
  return sendableTextChannel(channel)
    ? { channel, name: `salon vocal ${channel.name}`, voiceChannelId: channel.id }
    : null;
}

async function checkVoiceMessageAuthorization(
  message: Message,
  target: VoiceSendTarget,
  language: string,
): Promise<boolean> {
  if (!message.guild || !message.member) {
    await message.reply(text(language,
      "Cette action vocale est disponible uniquement dans un serveur.",
      "This voice action is only available in a server."));
    return false;
  }
  const consent = await getConsent(message.author.id).catch(() => null);
  if (consent !== "accepted" || !isFeatureEnabled("ai") || !isFeatureEnabled("voice")
    || !isVoiceChatEnabledForUser(message.guild.id, message.author.id)) {
    await message.reply(text(language,
      "🔒 Le consentement IA ou le réglage vocal ne permet pas cet envoi.",
      "🔒 AI consent or the voice setting does not allow this message."));
    return false;
  }
  const blocked = checkCommandBlock(message.author.id);
  if (blocked.blocked) {
    await sendBlockedMessage(message, blocked, getPrefix(message.guildId));
    return false;
  }
  try {
    const features = await getGuildFeatures(message.guild.id, { failClosed: true });
    if (features.find(feature => feature.name === "ai_chat")?.enabled !== true) {
      await message.reply(text(language, "🔒 Le chat IA est désactivé sur ce serveur.", "🔒 AI chat is disabled on this server."));
      return false;
    }
    const [freshMember, botMember, channel] = await Promise.all([
      message.guild.members.fetch({ user: message.author.id, force: true }),
      message.guild.members.fetchMe({ force: true }),
      message.guild.channels.fetch(target.channel.id, { force: true }),
    ]);
    if (!channel || !sendableTextChannel(channel)) {
      await message.reply(text(language, "Le salon demandé n’est plus disponible pour l’envoi.", "The requested channel is no longer available for sending."));
      return false;
    }
    if (target.voiceChannelId && freshMember.voice.channelId !== target.voiceChannelId) {
      await message.reply(text(language, "Tu n’es plus dans le salon vocal associé à cette demande.", "You are no longer in the voice channel associated with this request."));
      return false;
    }
    const userPermissions = channel.permissionsFor(freshMember);
    const botPermissions = channel.permissionsFor(botMember);
    const allowed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    if (!userPermissions?.has(allowed) || !botPermissions?.has(allowed)) {
      await message.reply(text(language, "🔒 Toi et le bot devez pouvoir voir et écrire dans ce salon.", "🔒 You and the bot must be able to view and send messages in that channel."));
      return false;
    }
    target.channel = channel;
    return true;
  } catch {
    await message.reply(text(language,
      "🔒 Je ne peux pas vérifier les permissions du salon; aucun message n’a été envoyé.",
      "🔒 I couldn't verify channel permissions; no message was sent."));
    return false;
  }
}

async function sendInChannel(channel: GuildBasedChannel & TextBasedChannel, content: string): Promise<void> {
  await channel.send({ content, allowedMentions: { parse: [] } });
}

async function requestConfirmedChannelMessage(
  message: Message,
  target: VoiceSendTarget,
  content: string,
  language: string,
): Promise<boolean> {
  const requesterKey = `${message.guildId}:${message.author.id}`;
  if (pendingRequesters.has(requesterKey)) {
    await message.reply(text(language, "Tu as déjà un envoi en attente de confirmation.", "You already have a message waiting for confirmation."));
    return true;
  }
  const now = Date.now();
  const cooldownKey = `${requesterKey}:${target.channel.id}`;
  if ((lastSentAt.get(cooldownKey) ?? 0) > now - 10_000) {
    await message.reply(text(language, "Attends quelques secondes avant un autre envoi.", "Wait a few seconds before sending another message."));
    return true;
  }
  pendingRequesters.add(requesterKey);
  const confirmId = `voice-message:send:${randomUUID()}`;
  const cancelId = `voice-message:cancel:${randomUUID()}`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(confirmId).setLabel(text(language, "Envoyer", "Send")).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(cancelId).setLabel(text(language, "Annuler", "Cancel")).setStyle(ButtonStyle.Secondary),
  );
  let preview: Message;
  try {
    preview = await message.author.send({
      content: text(language,
        `Aperçu du message pour **${target.name}** :\n\n> ${content.replace(/\n/g, "\n> ")}\n\nIl sera envoyé seulement après ta confirmation. Ce bouton expire dans deux minutes.`,
        `Message preview for **${target.name}**:\n\n> ${content.replace(/\n/g, "\n> ")}\n\nIt will be sent only after you confirm. This button expires in two minutes.`),
      components: [row],
      allowedMentions: { parse: [] },
    }) as Message;
  } catch {
    pendingRequesters.delete(requesterKey);
    await message.reply(text(language,
      "Je n’ai pas pu t’envoyer l’aperçu en privé. Aucun message n’a été publié.",
      "I couldn't send you the private preview. No message was posted."));
    return true;
  }
  await message.reply(text(language,
    "Je t’ai envoyé un aperçu privé. Rien ne sera publié avant ta confirmation.",
    "I sent you a private preview. Nothing will be posted until you confirm."));

  const collector = preview.createMessageComponentCollector({
    time: CONFIRMATION_TTL_MS,
    max: 1,
    filter: interaction => interaction.user.id === message.author.id
      && (interaction.customId === confirmId || interaction.customId === cancelId),
  });
  collector.on("collect", async interaction => {
    if (interaction.customId === cancelId) {
      await interaction.update({
        content: text(language, "Envoi annulé. Aucun message n’a été publié.", "Cancelled. No message was posted."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    if (!await checkVoiceMessageAuthorization(message, target, language)) {
      await interaction.update({
        content: text(language, "Les permissions ou le consentement ont changé. Aucun message n’a été publié.", "Permissions or consent changed. No message was posted."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    const currentTime = Date.now();
    if ((lastSentAt.get(cooldownKey) ?? 0) > currentTime - 10_000) {
      await interaction.update({
        content: text(language, "Un autre message vient d’être envoyé. Celui-ci est annulé.", "Another message was just sent. This one is cancelled."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    try {
      await sendInChannel(target.channel, content);
      lastSentAt.set(cooldownKey, currentTime);
      await interaction.update({
        content: text(language, "✅ Le message a été envoyé.", "✅ The message was sent."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    } catch {
      await interaction.update({
        content: text(language, "Discord a refusé l’envoi. Aucun autre salon n’a été utilisé.", "Discord refused the send. No other channel was used."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });
  collector.on("end", async collected => {
    pendingRequesters.delete(requesterKey);
    if (collected.size === 0) {
      await preview.edit({
        content: text(language, "La demande a expiré. Aucun message n’a été publié.", "The request expired. No message was posted."),
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });
  return true;
}

export async function handleVoiceMessageAction(
  message: Message,
  intent: VoiceMessageIntent,
  language: string,
): Promise<boolean> {
  if (intent.kind === "invalid") {
    await message.reply(text(language,
      "Je n’ai rien envoyé. Précise le salon ou le destinataire et le texte exact.",
      "I didn't send anything. Specify the channel or recipient and the exact message."));
    return true;
  }
  if (intent.kind === "self-dm") {
    if (!intent.content.trim() || intent.content.length > MAX_MESSAGE_LENGTH) {
      await message.reply(text(language,
        `Le message doit contenir de 1 à ${MAX_MESSAGE_LENGTH} caractères.`,
        `The message must contain 1 to ${MAX_MESSAGE_LENGTH} characters.`));
      return true;
    }
    const selfDmKey = `${message.guildId ?? "dm"}:${message.author.id}:self-dm`;
    if ((lastSentAt.get(selfDmKey) ?? 0) > Date.now() - 10_000) {
      await message.reply(text(language, "Attends quelques secondes avant un autre MP.", "Wait a few seconds before another DM."));
      return true;
    }
    try {
      await message.author.send({ content: intent.content, allowedMentions: { parse: [] } });
      lastSentAt.set(selfDmKey, Date.now());
      await message.reply(text(language, "Je t’ai envoyé ce message en privé.", "I sent you that message privately."));
    } catch {
      await message.reply(text(language, "Je n’ai pas pu t’envoyer de MP. Aucun message n’a été publié ailleurs.", "I couldn't DM you. No message was posted elsewhere."));
    }
    return true;
  }
  if (intent.kind === "member-dm") return false;
  if (!intent.content.trim() || intent.content.length > MAX_MESSAGE_LENGTH) {
    await message.reply(text(language, `Le message doit contenir de 1 à ${MAX_MESSAGE_LENGTH} caractères.`, `The message must contain 1 to ${MAX_MESSAGE_LENGTH} characters.`));
    return true;
  }
  const target = await resolveVoiceTarget(message, intent);
  if (!target) {
    await message.reply(text(language, "Je ne peux pas envoyer de message dans ce salon.", "I can't send a message in that channel."));
    return true;
  }
  if (!await checkVoiceMessageAuthorization(message, target, language)) return true;
  if (target.channel.id !== message.channelId) return requestConfirmedChannelMessage(message, target, intent.content, language);
  const requesterKey = `${message.guildId}:${message.author.id}`;
  const cooldownKey = `${requesterKey}:${target.channel.id}`;
  if ((lastSentAt.get(cooldownKey) ?? 0) > Date.now() - 10_000) {
    await message.reply(text(language, "Attends quelques secondes avant un autre envoi.", "Wait a few seconds before sending another message."));
    return true;
  }
  try {
    await sendInChannel(target.channel, intent.content);
    lastSentAt.set(cooldownKey, Date.now());
    await message.reply(text(language, "✅ Le message a été envoyé dans le salon demandé.", "✅ The message was sent to the requested channel."));
  } catch {
    await message.reply(text(language, "Discord a refusé l’envoi. Aucun autre salon n’a été utilisé.", "Discord refused the send. No other channel was used."));
  }
  return true;
}
