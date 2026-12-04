import type { Message } from "discord.js";
import type { UserLang } from "./user-lang-store.js";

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

  try {
    await target.delete();
    await message.reply({
      content: text(language, "🗑️ Ma réponse a été supprimée.", "🗑️ My reply was deleted."),
      allowedMentions: { parse: [] },
    });
  } catch {
    await message.reply({
      content: text(language, "Je n’ai pas réussi à supprimer cette réponse. Elle est peut-être déjà supprimée ou inaccessible.", "I couldn't delete that reply. It may already be deleted or inaccessible."),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
  return true;
}
