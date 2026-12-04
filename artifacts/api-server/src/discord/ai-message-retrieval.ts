import {
  ChannelType,
  PermissionFlagsBits,
  type GuildMember,
  type GuildTextBasedChannel,
  type Message,
  type User,
} from "discord.js";
import { logger } from "../lib/logger.js";
import { channelRecallMatches } from "./ai-channel-recall.js";
import { collectServerMessages, type CollectedMessage } from "./ai-message-analysis.js";
import { getEffectiveLanguage } from "./effective-language.js";
import type { UserLang } from "./user-lang-store.js";

const MAX_RESULTS = 10;
const MAX_SEARCH_CHARS = 120;
const REQUEST_TTL_MS = 10 * 60_000;
const MAX_PENDING_REQUESTS = 100;
const MAX_RESPONSE_CHARS = 1_800;

type MessageLookupRequest =
  | { kind: "recent"; count: number }
  | { kind: "search"; count: number; query: string };

type PendingApproval = {
  promptMessageId: string;
  guildId: string;
  requesterId: string;
  targetId: string;
  requesterLanguage: UserLang;
  outputChannelId: string;
  invocationMessageId: string;
  count: number;
  query?: string;
  expiresAt: number;
};

type ScanRequest = {
  guildId: string;
  requesterId: string;
  targetId: string;
  outputChannelId: string;
  invocationMessageId: string;
  count: number;
  query?: string;
};

const pendingByPromptMessageId = new Map<string, PendingApproval>();
const requestCooldowns = new Map<string, number>();

function localized(language: UserLang, french: string, english: string): string {
  return language === "fr" ? french : english;
}

function isAnalysisRequest(text: string): boolean {
  return /\b(?:analyse|analyser|analyze|résume|resume|summari[sz]e)\b/i.test(text);
}

function requestedCount(text: string): number {
  const match = text.match(/\b(?:(\d{1,2})\s+(?:(?:derniers?|last|latest|recent(?:s|es)?)\s+)?messages?|(?:last|latest|recent)\s+(\d{1,2})\s+messages?)\b/i);
  const count = match?.[1] ?? match?.[2];
  return Math.max(1, Math.min(MAX_RESULTS, count ? Number(count) : MAX_RESULTS));
}

function searchTerm(text: string): string | null {
  const quoted = text.match(/[«“"]([^»”"]{2,120})[»”"]/);
  if (quoted?.[1]) return quoted[1].trim().slice(0, MAX_SEARCH_CHARS);

  const marked = text.match(
    /\b(?:messages?|historique)\b[\s\S]{0,60}?\b(?:contenant|qui\s+contiennent|avec|sur|à\s+propos\s+de|parlant\s+de|mentionnant|containing|about|with)\s+(.+?)\s*$/i,
  )?.[1];
  const unwrapped = marked
    ?.replace(/\s+(?:s['’]il\s+te\s+pla[iî]t|please)\s*[.!?]*$/i, "")
    .replace(/[?.!]+$/g, "")
    .replace(/^[«“"'`]+|[»”"'`]+$/g, "")
    .trim();
  return unwrapped && unwrapped.length >= 2
    ? unwrapped.slice(0, MAX_SEARCH_CHARS)
    : null;
}

export function parseMessageLookupRequest(text: string): MessageLookupRequest | null {
  const normalized = text.trim();
  if (!normalized || isAnalysisRequest(normalized)) return null;

  const recentRequest = /\b(?:(?:\d{1,2}\s+(?:derniers?|derni[eè]res?|last|latest|recent(?:s|es)?)|(?:last|latest|recent)\s+\d{1,2}|(?:derniers?|derni[eè]res?|last|latest|recent(?:s|es)?))\s+messages?|messages?\s+(?:récents?|recent|latest))\b/i.test(normalized);
  if (recentRequest) return { kind: "recent", count: requestedCount(normalized) };

  const searchIntent = /\b(?:cherche|recherche|trouve|retrouve|search|find)\b/i.test(normalized);
  const mentionsMessages = /\b(?:messages?|historique)\b/i.test(normalized);
  if (!searchIntent || !mentionsMessages) return null;

  const query = searchTerm(normalized);
  return query ? { kind: "search", count: MAX_RESULTS, query } : null;
}

function isModerator(message: Message): boolean {
  return Boolean(
    message.member?.permissions.has(PermissionFlagsBits.ManageMessages)
    || message.member?.permissions.has(PermissionFlagsBits.Administrator),
  );
}

function isReadMessageChannel(channel: unknown): channel is GuildTextBasedChannel {
  const candidate = channel as {
    isTextBased?: () => boolean;
    isSendable?: () => boolean;
    send?: unknown;
    id?: string;
  } | null;
  return Boolean(candidate?.isTextBased?.() && candidate.isSendable?.() && typeof candidate.send === "function" && candidate.id);
}

function canBotReadAndSendInChannel(
  channel: GuildTextBasedChannel,
  botMember: GuildMember | null,
): boolean {
  const permissions = botMember?.permissionsIn(channel);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.ReadMessageHistory)) return false;
  const thread = channel.type === ChannelType.PublicThread
    || channel.type === ChannelType.PrivateThread
    || channel.type === ChannelType.AnnouncementThread;
  return thread
    ? permissions.has(PermissionFlagsBits.SendMessagesInThreads)
    : permissions.has(PermissionFlagsBits.SendMessages);
}

function safeMessageText(text: string): string {
  return text
    .replace(/<@!?(\d+)>/g, "[mention]")
    .replace(/<@&\d+>/g, "[rôle]")
    .replace(/<#\d+>/g, "[salon]")
    .replace(/@everyone|@here/gi, "@[groupe]")
    .replace(/\u0000/g, "")
    .trim();
}

function safeLabel(text: string): string {
  return safeMessageText(text)
    .replace(/\s+/g, " ")
    .replace(/([\\`*_{}\[\]()#+\-.!|~>])/g, "\\$1");
}

function formatResult(item: CollectedMessage, guildId: string): string {
  const message = item.message;
  const excerpt = safeMessageText(message.content);
  const date = `<t:${Math.floor(message.createdTimestamp / 1000)}:f>`;
  const link = `https://discord.com/channels/${guildId}/${message.channelId}/${message.id}`;
  const channelName = safeLabel(item.channelName);
  const authorName = safeLabel(message.author.globalName ?? message.author.username);
  return `**${authorName} · #${channelName} · ${date}** · [ouvrir](${link})\n> ${excerpt.replace(/\n/g, "\n> ")}`;
}

function splitResultBlock(block: string): string[] {
  const parts: string[] = [];
  let remaining = block;
  const maxPartLength = MAX_RESPONSE_CHARS - 250;
  while (remaining.length > maxPartLength) {
    let splitAt = remaining.lastIndexOf("\n", maxPartLength);
    if (splitAt < Math.floor(maxPartLength * 0.55)) splitAt = maxPartLength;
    parts.push(remaining.slice(0, splitAt).trim());
    remaining = `↪ ${remaining.slice(splitAt).trim()}`;
  }
  if (remaining) parts.push(remaining);
  return parts;
}

async function publishMatches(
  channel: GuildTextBasedChannel,
  request: ScanRequest,
  matches: CollectedMessage[],
  language: UserLang,
): Promise<void> {
  const header = request.query
    ? localized(language, `🔎 Jusqu’à ${matches.length} message(s) trouvé(s) pour « ${safeLabel(request.query)} » :`, `🔎 Up to ${matches.length} message(s) found for “${safeLabel(request.query)}”:`)
    : localized(language, `🕘 Jusqu’à ${matches.length} dernier(s) message(s) :`, `🕘 Up to ${matches.length} latest message(s):`);
  const blocks = matches.flatMap((item) => splitResultBlock(formatResult(item, request.guildId)));
  const chunks: string[] = [];
  let current = header;
  for (const block of blocks) {
    const addition = `\n\n${block}`;
    if (current.length + addition.length > MAX_RESPONSE_CHARS && current !== header) {
      chunks.push(current);
      current = block;
    } else {
      current += addition;
    }
  }
  if (current) chunks.push(current);
  if (!blocks.length) {
    chunks.length = 0;
    chunks.push(localized(
      language,
      "Je n’ai trouvé aucun message correspondant dans les salons accessibles.",
      "I couldn't find a matching message in the accessible channels.",
    ));
  }
  if (chunks.length > 0) {
    const footer = localized(
      language,
      "Recherche limitée aux 5 000 messages les plus récents accessibles. Le bot ne garde pas de copie et n’envoie rien à une IA; les résultats publiés restent dans l’historique Discord.",
      "Search is limited to the 5,000 most recent accessible messages. The bot keeps no copy and sends nothing to AI; posted results remain in Discord history.",
    );
    const last = chunks[chunks.length - 1]!;
    if (last.length + footer.length + 4 <= MAX_RESPONSE_CHARS) {
      chunks[chunks.length - 1] = `${last}\n\n${footer}`;
    } else {
      chunks.push(footer);
    }
  }
  for (const chunk of chunks) {
    await channel.send({ content: chunk, allowedMentions: { parse: [] } });
  }
}

function prunePending(now = Date.now()): void {
  for (const [promptId, request] of pendingByPromptMessageId) {
    if (request.expiresAt <= now) pendingByPromptMessageId.delete(promptId);
  }
  for (const [key, expiresAt] of requestCooldowns) {
    if (expiresAt <= now) requestCooldowns.delete(key);
  }
}

async function runSearch(
  request: ScanRequest,
  language: UserLang,
  client: Message["client"],
): Promise<void> {
  const guild = await client.guilds.fetch(request.guildId).catch(() => null);
  if (!guild) return;
  await guild.channels.fetch().catch((error) => {
    logger.debug({ guildId: request.guildId, error }, "Could not refresh channels before public message retrieval");
  });
  const requester = await guild.members.fetch(request.requesterId).catch(() => null);
  const target = await guild.members.fetch(request.targetId).catch(() => null);
  const channel = await guild.channels.fetch(request.outputChannelId).catch(() => null);
  const botMember = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  if (!requester || !target || !isReadMessageChannel(channel) || !botMember) {
    const requesterUser = await client.users.fetch(request.requesterId).catch(() => null);
    await requesterUser?.send(localized(language, "La recherche a été annulée : la personne, le salon ou le bot n’est plus accessible.", "The search was cancelled because the member, channel, or bot is no longer accessible.")).catch(() => null);
    return;
  }
  if (request.targetId !== request.requesterId
    && !requester.permissions.has(PermissionFlagsBits.ManageMessages)
    && !requester.permissions.has(PermissionFlagsBits.Administrator)) {
    await channel.send({
      content: localized(language, "La recherche a été annulée : les droits de modération ont changé.", "The search was cancelled because moderation permissions changed."),
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return;
  }
  if (!canBotReadAndSendInChannel(channel, botMember)) {
    await channel.send({
      content: localized(language, "Je ne peux plus lire l’historique ou publier le résultat dans ce salon.", "I can no longer read history or post results in this channel."),
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return;
  }

  const scanMessage = {
    id: request.invocationMessageId,
    guild,
    guildId: guild.id,
    channel,
    channelId: channel.id,
    member: requester,
  } as Message;
  const contentFilter = request.query
    ? (content: string) => channelRecallMatches(content, request.query!)
    : undefined;
  const scan = await collectServerMessages(
    scanMessage,
    request.targetId,
    request.count,
    new Set([request.invocationMessageId]),
    contentFilter,
  );
  if (scan.accessibleChannels === 0) {
    await channel.send({
      content: localized(
        language,
        "Je ne peux lire aucun salon accessible. Le bot et la personne qui demande doivent avoir **Voir le salon** et **Lire l’historique des messages**.",
        "I can't read any accessible channels. The bot and requester both need **View Channel** and **Read Message History**.",
      ),
      allowedMentions: { parse: [] },
    });
    return;
  }
  try {
    await publishMatches(channel, request, scan.messages, language);
  } catch (error) {
    logger.warn({ guildId: guild.id, channelId: channel.id, error }, "Could not post public historical-message search results");
    const requesterUser = await client.users.fetch(request.requesterId).catch(() => null);
    await requesterUser?.send(localized(
      language,
      "Je n’ai pas pu publier le résultat dans le salon. Aucun contenu n’est conservé par le bot; vérifie ses permissions et relance la demande.",
      "I couldn't post the results in the channel. The bot stores no copy; check its permissions and retry the request.",
    )).catch(() => null);
    return;
  }
  if (scan.failedChannels > 0) {
    await channel.send({
      content: localized(
        language,
        `⚠️ Discord n’a pas permis de lire ${scan.failedChannels} salon(s); seuls les messages accessibles ont été cherchés.`,
        `⚠️ Discord did not allow history in ${scan.failedChannels} channel(s); only accessible messages were searched.`,
      ),
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
}

function buildScanRequest(
  message: Message,
  target: User,
  request: MessageLookupRequest,
): ScanRequest {
  return {
    guildId: message.guildId!,
    requesterId: message.author.id,
    targetId: target.id,
    outputChannelId: message.channelId,
    invocationMessageId: message.id,
    count: request.count,
    ...(request.kind === "search" ? { query: request.query } : {}),
  };
}

export async function handleMessageLookupRequest(
  message: Message,
  text: string,
  language: UserLang,
  botId: string,
): Promise<boolean> {
  const lookup = parseMessageLookupRequest(text);
  if (!lookup) return false;
  if (!message.guild || !message.member) {
    await message.reply(localized(
      language,
      "La recherche d’historique fonctionne uniquement dans un serveur.",
      "Message-history lookup is available only in a server.",
    ));
    return true;
  }
  if (!message.channel.isTextBased() || !message.channel.isSendable()) {
    await message.reply(localized(language, "Je ne peux pas publier le résultat ici.", "I can't post results here."));
    return true;
  }

  const mentionedTargets = [...message.mentions.users.values()].filter((user) => user.id !== botId);
  if (mentionedTargets.length > 1) {
    await message.reply(localized(language, "Choisis un seul membre à rechercher.", "Choose just one member to search."));
    return true;
  }
  const target = mentionedTargets[0] ?? message.author;
  if (target.bot) {
    await message.reply(localized(language, "Je ne recherche pas l’historique d’un bot.", "I don't search a bot's message history."));
    return true;
  }
  if (target.id !== message.author.id && !isModerator(message)) {
    await message.reply(localized(
      language,
      "Pour rechercher les messages d’un autre membre, il faut les droits **Gérer les messages** ou **Administrateur**.",
      "Searching another member's messages requires **Manage Messages** or **Administrator**.",
    ));
    return true;
  }
  if (target.id !== message.author.id) {
    const currentTarget = await message.guild.members.fetch(target.id).catch(() => null);
    if (!currentTarget) {
      await message.reply(localized(language, "La personne recherchée doit être membre de ce serveur.", "The searched member must belong to this server."));
      return true;
    }
  }

  prunePending();
  const cooldownKey = `${message.guildId}:${message.author.id}`;
  if (requestCooldowns.has(cooldownKey)) {
    await message.reply(localized(language, "⏳ Une recherche vient déjà d’être demandée. Attends un instant.", "⏳ A search was just requested. Please wait a moment."));
    return true;
  }

  const request = buildScanRequest(message, target, lookup);
  if (target.id === message.author.id) {
    requestCooldowns.set(cooldownKey, Date.now() + 10_000);
    await runSearch(request, language, message.client);
    return true;
  }

  if (pendingByPromptMessageId.size >= MAX_PENDING_REQUESTS) {
    await message.reply(localized(language, "Trop de demandes de recherche sont en attente. Réessaie plus tard.", "Too many message searches are waiting for approval. Try again later."));
    return true;
  }
  requestCooldowns.set(cooldownKey, Date.now() + 10_000);

  const targetLanguage = getEffectiveLanguage(message.guildId, target.id);
  const queryDescription = lookup.kind === "recent"
    ? localized(targetLanguage, `tes ${lookup.count} derniers messages`, `your ${lookup.count} latest messages`)
    : localized(targetLanguage, `tes messages correspondant à « ${safeLabel(lookup.query)} »`, `your messages matching “${safeLabel(lookup.query)}”`);
  const prompt = localized(
    targetLanguage,
    `Le membre <@${message.author.id}> demande ${queryDescription} dans les salons qu’il et le bot peuvent lire sur **${safeLabel(message.guild.name)}**. Si tu acceptes, jusqu’à ${lookup.count} message(s) correspondant(s) seront publiés dans <#${message.channelId}>, avec leur date, salon et lien; les mentions seront neutralisées. Le texte publié restera dans l’historique Discord. Le bot ne garde pas de copie et n’envoie rien à une IA. Réponds directement à ce message avec **OUI** ou **NON** dans les 10 minutes.`,
    `<@${message.author.id}> is requesting ${queryDescription} from channels they and the bot can read in **${safeLabel(message.guild.name)}**. If you accept, up to ${lookup.count} matching message(s) will be posted in <#${message.channelId}>, with date, channel and link; mentions will be neutralized. Posted text remains in Discord history. The bot keeps no copy and sends nothing to AI. Reply directly to this message with **YES** or **NO** within 10 minutes.`,
  );
  try {
    const consentMessage = await target.send({
      content: prompt,
      allowedMentions: { parse: [] },
    });
    pendingByPromptMessageId.set(consentMessage.id, {
      promptMessageId: consentMessage.id,
      guildId: request.guildId,
      requesterId: request.requesterId,
      targetId: request.targetId,
      requesterLanguage: language,
      outputChannelId: request.outputChannelId,
      invocationMessageId: request.invocationMessageId,
      count: request.count,
      ...(request.query ? { query: request.query } : {}),
      expiresAt: Date.now() + REQUEST_TTL_MS,
    });
    await message.reply({
      content: localized(
        language,
        "Je lui ai envoyé une demande privée. Je ne lis aucun ancien message avant son accord; s’il accepte, les extraits seront publiés ici.",
        "I sent a private approval request. I won't read any history before they agree; if approved, excerpts will be posted here.",
      ),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.debug({ targetId: target.id, error }, "Could not send a public-message retrieval approval request");
    await message.reply(localized(
      language,
      "Je n’ai pas pu lui demander son accord en message privé; aucun ancien message n’a été lu.",
      "I couldn't ask for approval by DM; no history was read.",
    ));
  }
  return true;
}

export async function handleMessageLookupConsentReply(
  message: Message,
  language: UserLang,
): Promise<boolean> {
  if (message.guildId || !message.reference?.messageId) return false;
  const pending = pendingByPromptMessageId.get(message.reference.messageId);
  if (!pending) return false;
  if (message.author.id !== pending.targetId) {
    await message.reply(localized(language, "Seule la personne concernée peut répondre à cette demande.", "Only the member concerned can answer this request."));
    return true;
  }
  if (pending.expiresAt <= Date.now()) {
    pendingByPromptMessageId.delete(pending.promptMessageId);
    await message.reply(localized(language, "Cette demande a expiré. La personne qui souhaite chercher doit la relancer.", "This request expired. The requester must send it again."));
    return true;
  }
  const answer = message.content.trim().toLocaleLowerCase();
  if (/^(?:non|no)\s*[.!?]*$/i.test(answer)) {
    pendingByPromptMessageId.delete(pending.promptMessageId);
    await message.reply(localized(language, "D’accord, aucun historique n’a été lu.", "Understood. No history was read."));
    const requester = await message.client.users.fetch(pending.requesterId).catch(() => null);
    await requester?.send(localized(pending.requesterLanguage, "La recherche a été annulée; aucun message n’a été lu.", "The search was cancelled; no messages were read.")).catch(() => null);
    return true;
  }
  if (!/^(?:oui|yes)\s*[.!?]*$/i.test(answer)) {
    await message.reply(localized(language, "Réponds exactement **OUI** ou **NON** en réponse à la demande.", "Reply exactly **YES** or **NO** to the request."));
    return true;
  }

  pendingByPromptMessageId.delete(pending.promptMessageId);
  await message.reply(localized(language, "Merci. Je lance uniquement cette recherche et publierai les extraits dans le salon indiqué.", "Thanks. I'll run only this search and post the excerpts in the stated channel."));
  await runSearch({
    guildId: pending.guildId,
    requesterId: pending.requesterId,
    targetId: pending.targetId,
    outputChannelId: pending.outputChannelId,
    invocationMessageId: pending.invocationMessageId,
    count: pending.count,
    ...(pending.query ? { query: pending.query } : {}),
  }, pending.requesterLanguage, message.client);
  return true;
}
