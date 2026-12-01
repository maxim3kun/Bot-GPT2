import {
  PermissionFlagsBits,
  type GuildTextBasedChannel,
  type Message,
} from "discord.js";
import { logger } from "../lib/logger.js";
import type { UserLang } from "./user-lang-store.js";

const MAX_MESSAGES_TO_SCAN = 5_000;
const PAGE_SIZE = 100;
const MAX_MATCHES_TO_REPORT = 8;
const STOP_WORDS = new Set([
  "a", "about", "and", "au", "aux", "avec", "ce", "cette", "dans", "de", "des", "du",
  "en", "et", "for", "i", "in", "is", "j", "je", "la", "le", "les", "me", "moi",
  "of", "on", "par", "parle", "parlé", "please", "pour", "que", "quel", "quelle",
  "salon", "sujet", "the", "to", "talk", "talked", "what", "where", "which",
]);

type HistoryChannel = GuildTextBasedChannel & {
  lastMessageId: string | null;
  messages: {
    fetch(options: { limit: number; before?: string }): Promise<{ values(): IterableIterator<Message> }>;
  };
};

type ScanState = {
  channel: HistoryChannel;
  before?: string;
  done: boolean;
};

export type ChannelRecallResult = {
  channels: Array<{ id: string; name: string; count: number; latestTimestamp: number }>;
  scannedMessages: number;
  accessibleChannels: number;
  failedChannels: number;
  reachedScanLimit: boolean;
};

function normalizeWords(text: string): string[] {
  return (text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

export function extractChannelRecallTopic(text: string): string | null {
  const asksForChannel = /\b(?:quel(?:le)?s?\s+(?:salon|channel|canal)|dans\s+quel(?:le)?\s+(?:salon|channel|canal)|which\s+channel|what\s+channel|where\s+did\s+i\s+talk)\b/i.test(text);
  if (!asksForChannel) return null;

  const topic = text.match(
    /(?:parl[ée]\s+(?:au\s+sujet\s+)?de|discut[ée]\s+(?:au\s+sujet\s+)?de|mentionn[ée]|talk(?:ed)?\s+about|discuss(?:ed)?|mention(?:ed)?)\s+(.+?)(?=[?.!]|$|\s+(?:s['’]il\s+te\s+pla[iî]t|please)\b)/i,
  )?.[1]?.trim();
  if (!topic) return null;

  const words = normalizeWords(topic).filter((word) => !STOP_WORDS.has(word));
  return words.length ? topic.slice(0, 120) : null;
}

export function channelRecallMatches(content: string, topic: string): boolean {
  const topicWords = [...new Set(normalizeWords(topic).filter((word) => !STOP_WORDS.has(word)))];
  if (!topicWords.length) return false;

  const contentWords = new Set(normalizeWords(content));
  const matches = topicWords.filter((word) => contentWords.has(word)).length;
  const requiredMatches = topicWords.length <= 2 ? topicWords.length : Math.ceil(topicWords.length * 0.6);
  return matches >= requiredMatches;
}

export async function searchOwnMessagesForChannel(
  message: Message,
  topic: string,
): Promise<ChannelRecallResult> {
  const result: ChannelRecallResult = {
    channels: [],
    scannedMessages: 0,
    accessibleChannels: 0,
    failedChannels: 0,
    reachedScanLimit: false,
  };
  const guild = message.guild;
  if (!guild || !message.member) return result;

  await guild.channels.fetch().catch((error) => {
    logger.debug({ guildId: guild.id, error }, "Could not fetch server channels for user-requested history search");
  });

  const activeThreads = await guild.channels.fetchActiveThreads().catch((error) => {
    logger.debug({ guildId: guild.id, error }, "Could not fetch active threads for user-requested history search");
    return null;
  });
  const channels = new Map<string, HistoryChannel>();
  for (const channel of [...guild.channels.cache.values(), ...(activeThreads?.threads.values() ?? [])]) {
    if (!channel.isTextBased() || !("messages" in channel)) continue;
    const historyChannel = channel as unknown as HistoryChannel;
    const botPermissions = guild.members.me?.permissionsIn(historyChannel);
    const requesterPermissions = message.member.permissionsIn(historyChannel);
    if (
      botPermissions?.has(PermissionFlagsBits.ViewChannel)
      && botPermissions.has(PermissionFlagsBits.ReadMessageHistory)
      && requesterPermissions?.has(PermissionFlagsBits.ViewChannel)
      && requesterPermissions.has(PermissionFlagsBits.ReadMessageHistory)
    ) {
      channels.set(historyChannel.id, historyChannel);
    }
  }
  result.accessibleChannels = channels.size;

  const states: ScanState[] = [...channels.values()]
    .sort((a, b) => {
      if (a.id === message.channelId) return -1;
      if (b.id === message.channelId) return 1;
      return (b.lastMessageId ?? "").localeCompare(a.lastMessageId ?? "");
    })
    .map((channel) => ({ channel, done: false }));
  const matches = new Map<string, { id: string; name: string; count: number; latestTimestamp: number }>();

  while (result.scannedMessages < MAX_MESSAGES_TO_SCAN && states.some((state) => !state.done)) {
    let fetchedPage = false;
    for (const state of states) {
      if (state.done) continue;
      const limit = Math.min(PAGE_SIZE, MAX_MESSAGES_TO_SCAN - result.scannedMessages);
      let page: { values(): IterableIterator<Message> };
      try {
        page = await state.channel.messages.fetch({ limit, ...(state.before ? { before: state.before } : {}) });
      } catch (error) {
        state.done = true;
        result.failedChannels += 1;
        logger.debug({ channelId: state.channel.id, error }, "Could not read a channel during user-requested history search");
        continue;
      }

      const batch = [...page.values()];
      if (!batch.length) {
        state.done = true;
        continue;
      }
      fetchedPage = true;
      result.scannedMessages += batch.length;
      let oldest = batch[0]!;
      for (const item of batch) {
        if (item.createdTimestamp < oldest.createdTimestamp) oldest = item;
        if (
          item.id !== message.id
          && item.author.id === message.author.id
          && !item.author.bot
          && channelRecallMatches(item.content, topic)
        ) {
          const existing = matches.get(state.channel.id);
          matches.set(state.channel.id, {
            id: state.channel.id,
            name: state.channel.name,
            count: (existing?.count ?? 0) + 1,
            latestTimestamp: Math.max(existing?.latestTimestamp ?? 0, item.createdTimestamp),
          });
        }
      }
      state.before = oldest.id;
      if (batch.length < limit) state.done = true;
      if (result.scannedMessages >= MAX_MESSAGES_TO_SCAN) break;
    }
    if (!fetchedPage) break;
  }

  result.reachedScanLimit = result.scannedMessages >= MAX_MESSAGES_TO_SCAN && states.some((state) => !state.done);
  result.channels = [...matches.values()]
    .sort((a, b) => b.latestTimestamp - a.latestTimestamp)
    .slice(0, MAX_MATCHES_TO_REPORT);
  return result;
}

export async function handleChannelRecallRequest(
  message: Message,
  text: string,
  language: UserLang,
): Promise<boolean> {
  const topic = extractChannelRecallTopic(text);
  if (!topic) return false;

  if (!message.guild || !message.member) {
    await message.reply(language === "fr"
      ? "Je peux retrouver ça uniquement dans un serveur, pas dans un MP."
      : "I can only search for that in a server, not in DMs.");
    return true;
  }
  if (!message.guild.members.me?.permissions.has(PermissionFlagsBits.ViewChannel)) {
    await message.reply(language === "fr"
      ? "Je n’ai pas accès aux salons de ce serveur pour chercher."
      : "I don't have access to this server's channels to search.");
    return true;
  }

  if (message.channel.isSendable()) await message.channel.sendTyping().catch(() => undefined);
  const search = await searchOwnMessagesForChannel(message, topic);

  if (!search.accessibleChannels) {
    await message.reply(language === "fr"
      ? "Je ne peux lire aucun salon où tu as aussi accès. Il faut **Voir le salon** et **Lire l’historique des messages**."
      : "I can't read any channel that you can also access. I need **View Channel** and **Read Message History**.");
    return true;
  }

  if (!search.channels.length) {
    await message.reply({ content: language === "fr"
      ? `Je n’ai trouvé aucun de tes messages contenant « ${topic} » dans les ${search.scannedMessages.toLocaleString("fr-FR")} messages parcourus${search.reachedScanLimit ? " (limite de recherche atteinte)" : ""}.`
      : `I couldn't find one of your messages containing “${topic}” in the ${search.scannedMessages.toLocaleString("en")} messages scanned${search.reachedScanLimit ? " (search limit reached)" : ""}.`,
    allowedMentions: { parse: [] } });
    return true;
  }

  const list = search.channels.map((channel) => {
    const date = new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en", { dateStyle: "medium" })
      .format(new Date(channel.latestTimestamp));
    return `• <#${channel.id}> — ${date}${channel.count > 1 ? ` (${channel.count} messages)` : ""}`;
  }).join("\n");
  const coverage = search.reachedScanLimit
    ? (language === "fr" ? "\nLa recherche s’est arrêtée à sa limite de sécurité de 5 000 messages." : "\nThe search stopped at its 5,000-message safety limit.")
    : "";
  await message.reply({ content: language === "fr"
    ? `J’ai retrouvé tes messages sur « ${topic} » dans :\n${list}${coverage}`
    : `I found your messages about “${topic}” in:\n${list}${coverage}`,
  allowedMentions: { parse: [] } });
  return true;
}
