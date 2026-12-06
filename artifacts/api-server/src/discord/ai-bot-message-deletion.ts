import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ButtonInteraction,
  type Message,
} from "discord.js";
import type { UserLang } from "./user-lang-store.js";

const DELETION_CONFIRMATION_TTL_MS = 2 * 60_000;
const pendingReplyDeletions = new Map<string, {
  requesterId: string;
  channelId: string;
  targetMessageId: string;
  language: UserLang;
  expiresAt: number;
}>();

export function isBotReplyDeletionRequest(text: string, prefix = "!"): boolean {
  let normalized = text.trim();
  if (prefix && normalized.startsWith(prefix)) normalized = normalized.slice(prefix.length).trim();
  normalized = normalized
    .replace(/<@!?\d+>/g, " ")
    .replace(/^[\s,.:;]+/, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  const action = /^(?:(?:s['’]il te plaît|s'il te plait|please)\s+)?(?:(?:tu peux|peux-tu|pourrais-tu|can you|could you)\s+)?(?:supprime(?:r)?|efface(?:r)?|delete|remove)\b/i;
  if (!action.test(normalized)) return false;
  if (/\b(?:ne|n['’])\s*(?:le\s+)?(?:supprime|efface)\b[\s\S]{0,24}\bpas\b/i.test(normalized)) return false;
  if (/\b(?:mon|ma|mes|my)\s+(?:dernier|dernière|derniere|last)?\s*(?:message|réponse|reponse|reply|answer)\b|\b(?:que\s+j['’]ai\s+envoyé|i\s+sent)\b/i.test(normalized)) return false;
  return /\b(?:ton|ta|tes|dernier|dernière|derniere|ce|cette|ça|ca|your|last|this|that|the|message|réponse|reponse|reply|answer|it)\b|-(?:le|la)\b/i.test(normalized);
}

export function isEligibleBotReply(input: {
  candidateAuthorId: string;
  botId: string;
  candidateChannelId: string;
  sourceChannelId: string;
  sourceAuthorId: string;
  requesterId: string;
}): boolean {
  return input.candidateAuthorId === input.botId
    && input.candidateChannelId === input.sourceChannelId
    && input.sourceAuthorId === input.requesterId;
}

function text(language: UserLang, french: string, english: string): string {
  return language === "fr" ? french : english;
}

function deletionConfirmationRow(token: string, language: UserLang): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`bot_reply_delete:confirm:${token}`)
      .setLabel(text(language, "Supprimer la réponse", "Delete the reply"))
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`bot_reply_delete:cancel:${token}`)
      .setLabel(text(language, "Garder", "Keep it"))
      .setStyle(ButtonStyle.Secondary),
  );
}

function prunePendingReplyDeletions(nowMs: number): void {
  for (const [token, pending] of pendingReplyDeletions) {
    if (pending.expiresAt <= nowMs) pendingReplyDeletions.delete(token);
  }
  while (pendingReplyDeletions.size >= 200) {
    const oldest = pendingReplyDeletions.keys().next().value;
    if (!oldest) break;
    pendingReplyDeletions.delete(oldest);
  }
}

async function fetchSourceMessage(candidate: Message): Promise<Message | null> {
  if (!candidate.reference?.messageId) return null;
  return candidate.fetchReference().catch(() => null);
}

async function isOwnReplyToRequester(
  candidate: Message,
  requesterId: string,
  botId: string,
  channelId: string,
): Promise<boolean> {
  if (candidate.author.id !== botId || candidate.channelId !== channelId) return false;
  const source = await fetchSourceMessage(candidate);
  return Boolean(source && isEligibleBotReply({
    candidateAuthorId: candidate.author.id,
    botId,
    candidateChannelId: candidate.channelId,
    sourceChannelId: source.channelId,
    sourceAuthorId: source.author.id,
    requesterId,
  }));
}

async function latestOwnReply(
  message: Message,
  requesterId: string,
  botId: string,
): Promise<Message | null> {
  if (!message.channel.isTextBased() || !("messages" in message.channel)) return null;
  const history = await message.channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!history) return null;
  const candidates = [...history.values()]
    .filter((candidate) => candidate.id !== message.id && candidate.author.id === botId && candidate.reference?.messageId)
    .sort((left, right) => right.createdTimestamp - left.createdTimestamp);
  for (const candidate of candidates) {
    if (await isOwnReplyToRequester(candidate, requesterId, botId, message.channelId)) return candidate;
  }
  return null;
}

export async function handleBotReplyDeletionRequest(
  message: Message,
  botId: string,
  prefix: string,
  language: UserLang,
): Promise<boolean> {
  if (message.author.bot || !isBotReplyDeletionRequest(message.content, prefix)) return false;
  const addressedToBot = message.channel.isDMBased() || message.mentions.users.has(botId);
  if (!message.reference?.messageId && !addressedToBot) return false;

  let target: Message | null = null;
  let referencesBotReply = false;
  if (message.reference?.messageId) {
    const referenced = await message.fetchReference().catch(() => null);
    if (referenced?.author.id === botId) {
      referencesBotReply = true;
      target = await isOwnReplyToRequester(referenced, message.author.id, botId, message.channelId)
        ? referenced
        : null;
    }
  }

  if (!target && addressedToBot && !referencesBotReply) {
    target = await latestOwnReply(message, message.author.id, botId);
  }

  if (!referencesBotReply && !addressedToBot) return false;
  if (!target) {
    await message.reply({
      content: text(
        language,
        "Je peux supprimer uniquement une réponse de MaximeGPT liée à l’une de tes demandes. Réponds à cette réponse, ou mentionne-moi pour supprimer ta dernière réponse.",
        "I can only delete a MaximeGPT reply linked to one of your requests. Reply to that message, or mention me to delete your latest reply.",
      ),
      allowedMentions: { parse: [] },
    });
    return true;
  }

  prunePendingReplyDeletions(Date.now());
  const token = randomUUID();
  pendingReplyDeletions.set(token, {
    requesterId: message.author.id,
    channelId: message.channelId,
    targetMessageId: target.id,
    language,
    expiresAt: Date.now() + DELETION_CONFIRMATION_TTL_MS,
  });
  try {
    await message.reply({
      content: text(
        language,
        "Cette action supprimera uniquement ma réponse liée à ta demande. Confirme avec le bouton dans les 2 minutes.",
        "This will delete only my reply to your request. Confirm with the button within 2 minutes.",
      ),
      components: [deletionConfirmationRow(token, language)],
      allowedMentions: { parse: [] },
    });
  } catch {
    pendingReplyDeletions.delete(token);
  }
  return true;
}

export async function handleBotReplyDeletionButton(interaction: ButtonInteraction): Promise<boolean> {
  const match = /^bot_reply_delete:(confirm|cancel):([0-9a-f-]{36})$/i.exec(interaction.customId);
  if (!match) return false;

  const [, action, token] = match;
  const pending = pendingReplyDeletions.get(token!);
  if (!pending) {
    await interaction.reply({
      content: "This confirmation expired or was already used. / Cette confirmation a expiré ou a déjà été utilisée.",
      ephemeral: true,
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (interaction.user.id !== pending.requesterId || interaction.channelId !== pending.channelId) {
    await interaction.reply({
      content: text(pending.language, "Seule la personne à l’origine de la demande peut confirmer cette suppression.", "Only the person who requested this can confirm the deletion."),
      ephemeral: true,
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (pending.expiresAt <= Date.now()) {
    pendingReplyDeletions.delete(token!);
    await interaction.update({
      content: text(pending.language, "La confirmation a expiré. Rien n’a été supprimé.", "The confirmation expired. Nothing was deleted."),
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (action === "cancel") {
    pendingReplyDeletions.delete(token!);
    await interaction.update({
      content: text(pending.language, "D’accord, ma réponse est conservée.", "Okay, my reply is staying."),
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }

  pendingReplyDeletions.delete(token!);
  await interaction.deferUpdate().catch(() => null);
  const channel = interaction.channel;
  if (!channel?.isTextBased() || !("messages" in channel)) {
    await interaction.editReply({
      content: text(pending.language, "Je ne peux plus accéder à cette réponse. Rien n’a été supprimé.", "I can no longer access that reply. Nothing was deleted."),
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  const target = await channel.messages.fetch(pending.targetMessageId).catch(() => null);
  if (!target || !await isOwnReplyToRequester(target, pending.requesterId, interaction.client.user?.id ?? "", pending.channelId)) {
    await interaction.editReply({
      content: text(pending.language, "Cette réponse n’est plus accessible ou ne correspond plus à ta demande. Rien n’a été supprimé.", "That reply is no longer accessible or no longer matches your request. Nothing was deleted."),
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  try {
    await target.delete();
    await interaction.editReply({
      content: text(pending.language, "🗑️ Ma réponse a été supprimée.", "🗑️ My reply was deleted."),
      components: [],
      allowedMentions: { parse: [] },
    });
  } catch {
    await interaction.editReply({
      content: text(pending.language, "Je n’ai pas réussi à supprimer cette réponse. Elle est peut-être déjà supprimée ou inaccessible.", "I couldn't delete that reply. It may already be deleted or inaccessible."),
      components: [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
  return true;
}
