import type { Message } from "discord.js";
import { logger } from "../lib/logger.js";
import type { UserLang } from "./user-lang-store.js";

const MAX_EXPLICIT_TARGETS = 5;

export function isExplicitMemberMentionRequest(text: string): boolean {
  const normalized = text
    .replace(/<@!?\d+>/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:s il te plait|please|stp)[,!.:\s]+)?/, "");
  return /^(?:(?:tu peux|peux[- ]tu|pourrais[- ]tu|can you|could you)\s+)?(?:mentionne|mentionner|mention|ping|tag)\b/.test(normalized);
}

export function explicitMentionTargetIds(
  users: Iterable<{ id: string; bot: boolean }>,
  requesterId: string,
  botId: string,
): string[] {
  return [...new Set([...users]
    .filter((user) => !user.bot && user.id !== requesterId && user.id !== botId)
    .map((user) => user.id))];
}

export async function handleExplicitMemberMention(
  message: Message,
  botId: string,
  language: UserLang,
): Promise<boolean> {
  if (message.author.bot || !isExplicitMemberMentionRequest(message.content)) return false;
  const french = language === "fr";
  const reply = (content: string) => message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });

  if (!message.guildId) {
    await reply(french
      ? "Je peux mentionner un membre uniquement dans un salon de serveur."
      : "I can mention a member only in a server channel.");
    return true;
  }

  const targetIds = explicitMentionTargetIds(message.mentions.users.values(), message.author.id, botId);
  if (targetIds.length === 0) {
    await reply(french
      ? "Mentionne la personne que tu veux que je pingue."
      : "Mention the person you want me to ping.");
    return true;
  }
  if (targetIds.length > MAX_EXPLICIT_TARGETS) {
    await reply(french
      ? `Je peux mentionner au maximum ${MAX_EXPLICIT_TARGETS} personnes dans une demande.`
      : `I can mention at most ${MAX_EXPLICIT_TARGETS} people in one request.`);
    return true;
  }

  try {
    await message.reply({
      content: targetIds.map((id) => `<@${id}>`).join(" "),
      allowedMentions: { users: targetIds, parse: [], repliedUser: false },
    });
  } catch (error) {
    logger.warn({ error, guildId: message.guildId, channelId: message.channelId }, "Could not send an explicit member mention");
    await reply(french
      ? "Je n’ai pas réussi à envoyer la mention dans ce salon. Vérifie que je peux y envoyer des messages."
      : "I couldn't send the mention in this channel. Check that I can send messages there.").catch(() => null);
  }
  return true;
}
