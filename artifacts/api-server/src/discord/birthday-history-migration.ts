import {
  PermissionFlagsBits,
  type Client,
  type Guild,
  type GuildTextBasedChannel,
  type Message,
} from "discord.js";
import { logger } from "../lib/logger.js";
import { parseLegacyBirthdayCommand, type ScopedBirthdayEntry } from "./birthday-scope.js";

const MAX_MESSAGES_PER_GUILD = 25_000;
const PROGRESS_INTERVAL = 5_000;
const PAGE_SIZE = 100;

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

export interface BirthdayHistoryScan {
  entries: ScopedBirthdayEntry[];
  scannedMessages: number;
  inaccessibleChannels: number;
  reachedLimit: boolean;
  complete: boolean;
}

async function getReadableChannels(guild: Guild): Promise<HistoryChannel[]> {
  await guild.channels.fetch().catch(() => undefined);
  const activeThreads = await guild.channels.fetchActiveThreads().catch(() => null);
  const me = guild.members.me;
  if (!me) return [];

  const channels = new Map<string, HistoryChannel>();
  for (const channel of [...guild.channels.cache.values(), ...(activeThreads?.threads.values() ?? [])]) {
    if (!channel.isTextBased() || !("messages" in channel)) continue;
    const historyChannel = channel as unknown as HistoryChannel;
    const permissions = me.permissionsIn(historyChannel);
    if (
      permissions.has(PermissionFlagsBits.ViewChannel)
      && permissions.has(PermissionFlagsBits.ReadMessageHistory)
    ) {
      channels.set(historyChannel.id, historyChannel);
    }
  }
  return [...channels.values()];
}

export async function scanGuildBirthdayHistory(
  guild: Guild,
  candidates: ReadonlyMap<string, ScopedBirthdayEntry>,
  prefixes: readonly string[],
): Promise<BirthdayHistoryScan> {
  const result: BirthdayHistoryScan = {
    entries: [],
    scannedMessages: 0,
    inaccessibleChannels: 0,
    reachedLimit: false,
    complete: false,
  };
  if (candidates.size === 0) return result;

  let channels: HistoryChannel[];
  try {
    channels = await getReadableChannels(guild);
  } catch (error) {
    logger.warn({ guildId: guild.id, err: error }, "Could not list channels for birthday migration");
    return result;
  }

  const states: ScanState[] = channels
    .sort((a, b) => (b.lastMessageId ?? "").localeCompare(a.lastMessageId ?? ""))
    .map(channel => ({ channel, done: false }));
  const matches = new Map<string, ScopedBirthdayEntry>();

  while (
    result.scannedMessages < MAX_MESSAGES_PER_GUILD
    && matches.size < candidates.size
    && states.some(state => !state.done)
  ) {
    let fetchedPage = false;
    for (const state of states) {
      if (state.done) continue;
      const limit = Math.min(PAGE_SIZE, MAX_MESSAGES_PER_GUILD - result.scannedMessages);
      let page: { values(): IterableIterator<Message> };
      try {
        page = await state.channel.messages.fetch({
          limit,
          ...(state.before ? { before: state.before } : {}),
        });
      } catch (error) {
        state.done = true;
        result.inaccessibleChannels += 1;
        logger.debug({ guildId: guild.id, channelId: state.channel.id, err: error }, "Birthday history channel could not be read");
        continue;
      }

      const batch = [...page.values()];
      if (batch.length === 0) {
        state.done = true;
        continue;
      }
      fetchedPage = true;
      result.scannedMessages += batch.length;
      let oldest = batch[0]!;
      for (const message of batch) {
        if (message.createdTimestamp < oldest.createdTimestamp) oldest = message;
        if (message.author.bot) continue;
        const parsed = parseLegacyBirthdayCommand(message.content, message.author.id, prefixes);
        if (!parsed) continue;
        const oldEntry = candidates.get(parsed.userId);
        if (oldEntry && oldEntry.day === parsed.day && oldEntry.month === parsed.month) {
          matches.set(parsed.userId, oldEntry);
        }
      }

      state.before = oldest.id;
      if (batch.length < limit) state.done = true;
      if (result.scannedMessages % PROGRESS_INTERVAL === 0) {
        logger.info({
          guildId: guild.id,
          scannedMessages: result.scannedMessages,
          matchedCandidates: matches.size,
          candidateCount: candidates.size,
        }, "Birthday history recovery progress");
      }
      if (result.scannedMessages >= MAX_MESSAGES_PER_GUILD) break;
    }
    if (!fetchedPage) break;
  }

  result.entries = [...matches.values()];
  result.reachedLimit = result.scannedMessages >= MAX_MESSAGES_PER_GUILD && states.some(state => !state.done);
  result.complete = matches.size === candidates.size
    || (!result.reachedLimit && result.inaccessibleChannels === 0 && states.every(state => state.done) && states.length > 0);
  return result;
}

export async function scanAllGuildBirthdayHistories(
  client: Client,
  candidates: ReadonlyMap<string, ScopedBirthdayEntry>,
  getPrefix: (guildId: string) => string,
  alreadyScanned: ReadonlySet<string>,
): Promise<Map<string, BirthdayHistoryScan>> {
  const scans = new Map<string, BirthdayHistoryScan>();
  if (candidates.size === 0) return scans;

  for (const guild of client.guilds.cache.values()) {
    if (alreadyScanned.has(guild.id)) continue;
    const prefixes = [...new Set([getPrefix(guild.id), "!"])];
    const scan = await scanGuildBirthdayHistory(guild, candidates, prefixes);
    scans.set(guild.id, scan);
  }
  return scans;
}
