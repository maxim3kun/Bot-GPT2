import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { Client, EmbedBuilder, TextChannel, Message } from "discord.js";
import { logger } from "../lib/logger.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { getLang } from "./lang-store.js";
import { getPrefix } from "./prefix-store.js";
import { formatBirthdayDate, getBirthdayCopy } from "./birthday-copy.js";
import { getGuildBirthdayEntries, type ScopedBirthdayEntry } from "./birthday-scope.js";
import { scanAllGuildBirthdayHistories } from "./birthday-history-migration.js";
import {
  isDbReady,
  upsertGuildDoc,
  getAllGuildDocs,
  getAllUserDocs,
} from "../lib/db.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR  = join(__dirname, "../../data");
const DATA_FILE = join(DATA_DIR, "birthdays.json");

// ── Types ─────────────────────────────────────────────────────────────────────

type BirthdayEntry = ScopedBirthdayEntry;

interface BirthdayData {
  guildBirthdays: Record<string, BirthdayEntry[]>;
  announcementChannels: Record<string, string>;
  legacyBirthdays?: BirthdayEntry[];
  legacyAnnouncementChannelId?: string | null;
  migratedLegacyGuilds?: string[];
}

// ── In-memory store ───────────────────────────────────────────────────────────

const guildBirthdayMap = new Map<string, Map<string, BirthdayEntry>>();
const guildBirthdayChannels = new Map<string, string>(); // guildId → channelId
const birthdayPersistQueues = new Map<string, Promise<void>>();
const legacyBirthdayEntries = new Map<string, BirthdayEntry>();
const migratedLegacyGuilds = new Set<string>();
const LEGACY_MIGRATION_VERSION = 1;

// ── JSON fallback helpers ─────────────────────────────────────────────────────

function loadFromJson(): BirthdayData {
  if (!existsSync(DATA_FILE)) return { guildBirthdays: {}, announcementChannels: {} };
  try {
    const raw = JSON.parse(readFileSync(DATA_FILE, "utf-8")) as Partial<BirthdayData> & {
      birthdays?: BirthdayEntry[];
      announcementChannelId?: string | null;
    };
    return {
      guildBirthdays: raw.guildBirthdays ?? {},
      announcementChannels: raw.announcementChannels ?? {},
      // Old records had no server association. Preserve them, but never show or announce
      // them in every guild; members can register them again in the intended server.
      legacyBirthdays: raw.legacyBirthdays ?? raw.birthdays ?? [],
      legacyAnnouncementChannelId: raw.legacyAnnouncementChannelId ?? raw.announcementChannelId ?? null,
      migratedLegacyGuilds: raw.migratedLegacyGuilds ?? [],
    };
  } catch {
    return { guildBirthdays: {}, announcementChannels: {} };
  }
}

function saveToJson(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  const guildBirthdays = Object.fromEntries(
    [...guildBirthdayMap].map(([guildId, entries]) => [guildId, [...entries.values()]]),
  );
  const announcementChannels = Object.fromEntries(guildBirthdayChannels);
  const current = loadFromJson();
  writeFileSync(DATA_FILE, JSON.stringify({
    guildBirthdays,
    announcementChannels,
    legacyBirthdays: current.legacyBirthdays ?? [],
    legacyAnnouncementChannelId: current.legacyAnnouncementChannelId ?? null,
    migratedLegacyGuilds: [...migratedLegacyGuilds],
  }, null, 2), "utf-8");
}

// ── Init ──────────────────────────────────────────────────────────────────────

export async function initBirthdayStore(): Promise<void> {
  const data = loadFromJson();
  for (const entry of data.legacyBirthdays ?? []) legacyBirthdayEntries.set(entry.userId, entry);

  if (!isDbReady()) {
    for (const [guildId, entries] of Object.entries(data.guildBirthdays)) {
      guildBirthdayMap.set(guildId, new Map(entries.map(entry => [entry.userId, entry])));
    }
    for (const [guildId, channelId] of Object.entries(data.announcementChannels)) {
      guildBirthdayChannels.set(guildId, channelId);
    }
    for (const entry of data.legacyBirthdays ?? []) legacyBirthdayEntries.set(entry.userId, entry);
    for (const guildId of data.migratedLegacyGuilds ?? []) migratedLegacyGuilds.add(guildId);
    logger.info({
      guilds: guildBirthdayMap.size,
      birthdays: [...guildBirthdayMap.values()].reduce((sum, entries) => sum + entries.size, 0),
    }, "Birthday store loaded from JSON (no MongoDB)");
    return;
  }

  const guilds = await getAllGuildDocs();
  for (const guild of guilds) {
    if ((guild.birthdayLegacyMigrationVersion ?? 0) >= LEGACY_MIGRATION_VERSION) {
      migratedLegacyGuilds.add(guild._id);
    }
    if (guild.birthdayChannelId) {
      guildBirthdayChannels.set(guild._id, guild.birthdayChannelId);
    }
    if (guild.birthdayEntries?.length) {
      guildBirthdayMap.set(guild._id, new Map(guild.birthdayEntries.map(entry => [entry.userId, entry])));
    }
  }

  for (const [guildId, channelId] of Object.entries(data.announcementChannels)) {
    if (!guildBirthdayChannels.has(guildId)) guildBirthdayChannels.set(guildId, channelId);
  }
  for (const [guildId, entries] of Object.entries(data.guildBirthdays)) {
    const current = guildBirthdayMap.get(guildId) ?? new Map<string, BirthdayEntry>();
    for (const entry of entries) {
      if (!current.has(entry.userId)) current.set(entry.userId, entry);
    }
    if (current.size) guildBirthdayMap.set(guildId, current);
  }

  const users = await getAllUserDocs();
  for (const { data } of users) {
    if (data.birthday && data.discordId) {
      legacyBirthdayEntries.set(data.discordId, {
        userId: data.discordId,
        userName: data.birthday.userName,
        day: data.birthday.day,
        month: data.birthday.month,
      });
    }
  }

  logger.info({
    birthdays: [...guildBirthdayMap.values()].reduce((sum, entries) => sum + entries.size, 0),
    channels: guildBirthdayChannels.size,
    legacyCandidates: legacyBirthdayEntries.size,
  }, "Birthday store loaded from MongoDB");
}

// ── Persistence helpers ───────────────────────────────────────────────────────

function persistGuildChannel(guildId: string, channelId: string | null): void {
  if (isDbReady()) {
    upsertGuildDoc(guildId, { birthdayChannelId: channelId })
      .catch(err => logger.error({ err }, "Failed to persist birthday channel to MongoDB"));
  } else {
    saveToJson();
  }
}

function persistBirthdayEntries(guildId: string): Promise<void> {
  if (!isDbReady()) {
    saveToJson();
    return Promise.resolve();
  }
  const previous = birthdayPersistQueues.get(guildId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const birthdayEntries = getGuildBirthdayEntries(guildBirthdayMap, guildId);
    await upsertGuildDoc(guildId, {
      birthdayEntries,
      ...(migratedLegacyGuilds.has(guildId)
        ? { birthdayLegacyMigrationVersion: LEGACY_MIGRATION_VERSION }
        : {}),
    });
  });
  birthdayPersistQueues.set(guildId, next);
  void next.finally(() => {
    if (birthdayPersistQueues.get(guildId) === next) birthdayPersistQueues.delete(guildId);
  }).catch(() => undefined);
  return next;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseDate(raw: string): { day: number; month: number } | null {
  const match = raw.match(/^(\d{1,2})[\/\-\.](\d{1,2})$/);
  if (!match) return null;
  const day = parseInt(match[1]!);
  const month = parseInt(match[2]!);
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  return { day, month };
}

const BIRTHDAY_GIFS = ["🎂", "🎉", "🎈", "🥳", "🎁", "🎊", "🍰", "✨"];

function daysUntil(day: number, month: number): number {
  const now = new Date();
  const year = now.getFullYear();
  let target = new Date(year, month - 1, day);
  if (target < now && !(target.getDate() === now.getDate() && target.getMonth() === now.getMonth())) {
    target = new Date(year + 1, month - 1, day);
  }
  const diff = Math.floor((target.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);
  return diff;
}

// ── Command handler ───────────────────────────────────────────────────────────

export async function handleBirthday(message: Message, args: string[]): Promise<void> {
  const sub = (args[0] ?? "").toLowerCase();
  const language = getEffectiveLanguage(message.guildId, message.author.id);
  const copy = getBirthdayCopy(language);

  switch (sub) {
    case "add": {
      const guildId = message.guildId;
      if (!guildId) {
        await message.reply(copy.serverOnly);
        return;
      }
      const dateArg = args[1];
      if (!dateArg) {
        await message.reply(copy.addUsage);
        return;
      }
      const parsed = parseDate(dateArg);
      if (!parsed) {
        await message.reply(copy.invalidDate);
        return;
      }

      const target = message.mentions.users.first() ?? message.author;
      const member = message.guild?.members.cache.get(target.id);
      const displayName = member?.displayName ?? target.username;

      const entry: BirthdayEntry = { userId: target.id, userName: displayName, day: parsed.day, month: parsed.month };
      const entries = guildBirthdayMap.get(guildId) ?? new Map<string, BirthdayEntry>();
      entries.set(target.id, entry);
      guildBirthdayMap.set(guildId, entries);
      await persistBirthdayEntries(guildId);

      await message.reply(copy.saved(displayName, formatBirthdayDate(parsed.day, parsed.month, language)));
      break;
    }

    case "list": {
      const guildId = message.guildId;
      if (!guildId) {
        await message.reply(copy.serverOnly);
        return;
      }
      const birthdayEntries = getGuildBirthdayEntries(guildBirthdayMap, guildId);
      if (birthdayEntries.length === 0) {
        await message.reply(copy.empty);
        return;
      }

      const now = new Date();
      const today = { day: now.getDate(), month: now.getMonth() + 1 };

      const sorted = birthdayEntries.sort((a, b) => daysUntil(a.day, a.month) - daysUntil(b.day, b.month));

      const lines = sorted.map(b => {
        const isToday = b.day === today.day && b.month === today.month;
        const days = daysUntil(b.day, b.month);
        const badge = isToday || days === 0 ? copy.todayBadge : copy.inDays(days);
        return `🎂 **${b.userName}** — ${formatBirthdayDate(b.day, b.month, language)}${badge}`;
      });

      const embed = new EmbedBuilder()
        .setTitle(copy.listTitle)
        .setDescription(lines.join("\n"))
        .setColor(0xff6b9d)
        .setFooter({ text: copy.registered(birthdayEntries.length) });

      await message.reply({ embeds: [embed] });
      break;
    }

    case "channel": {
      const guildId = message.guildId;
      if (!guildId) {
        await message.reply(copy.serverOnly);
        return;
      }
      const channel = message.mentions.channels.first() ?? message.channel;
      guildBirthdayChannels.set(guildId, channel.id);
      persistGuildChannel(guildId, channel.id);
      await message.reply(copy.channelSet(channel.id));
      break;
    }

    case "supprimer":
    case "remove":
    case "delete": {
      const guildId = message.guildId;
      if (!guildId) {
        await message.reply(copy.serverOnly);
        return;
      }
      const target = message.mentions.users.first() ?? message.author;
      const entries = guildBirthdayMap.get(guildId);
      const entry = entries?.get(target.id);
      if (!entry) {
        await message.reply(copy.notFound);
        return;
      }
      entries!.delete(target.id);
      await persistBirthdayEntries(guildId);
      await message.reply(copy.removed(entry.userName));
      break;
    }

    default: {
      const embed = new EmbedBuilder()
        .setTitle(copy.helpTitle)
        .setColor(0xff6b9d)
        .setDescription(copy.helpDescription);
      await message.reply({ embeds: [embed] });
    }
  }
}

// ── Daily check ───────────────────────────────────────────────────────────────

async function checkBirthdays(client: Client): Promise<void> {
  if (guildBirthdayChannels.size === 0) return;

  const now = new Date();
  const today = { day: now.getDate(), month: now.getMonth() + 1 };

  for (const [guildId, channelId] of guildBirthdayChannels) {
    const channel = client.channels.cache.get(channelId);
    if (!channel?.isTextBased()) continue;
    const copy = getBirthdayCopy(getLang(guildId === "__legacy__" ? null : guildId));
    const todayBirthdays = getGuildBirthdayEntries(guildBirthdayMap, guildId)
      .filter(b => b.day === today.day && b.month === today.month);

    for (const b of todayBirthdays) {
      const emoji = BIRTHDAY_GIFS[Math.floor(Math.random() * BIRTHDAY_GIFS.length)];
      const embed = new EmbedBuilder()
        .setTitle(copy.announcementTitle(emoji))
        .setDescription(copy.announcementDescription(b.userId, b.userName))
        .setColor(0xff6b9d);
      await (channel as TextChannel).send({ embeds: [embed] }).catch(err =>
        logger.warn({ err }, "Failed to send birthday message"),
      );
    }
  }
}

export function startBirthdayScheduler(client: Client): void {
  const scheduleNextCheck = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(9, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    const msUntil = next.getTime() - now.getTime();
    setTimeout(async () => {
      await checkBirthdays(client).catch(err => logger.warn({ err }, "Birthday check failed"));
      setInterval(() => checkBirthdays(client).catch(err => logger.warn({ err }, "Birthday check failed")), 24 * 60 * 60 * 1000);
    }, msUntil);
    logger.info({ nextCheck: next.toISOString() }, "Birthday scheduler started");
  };
  scheduleNextCheck();
  logger.info({
    guilds: client.guilds.cache.size,
    legacyCandidates: legacyBirthdayEntries.size,
    alreadyChecked: migratedLegacyGuilds.size,
  }, "Legacy birthday history recovery started");
  void scanAllGuildBirthdayHistories(
    client,
    legacyBirthdayEntries,
    getPrefix,
    migratedLegacyGuilds,
  ).then(async scans => {
    let totalRecovered = 0;
    for (const [guildId, scan] of scans) {
      const entries = guildBirthdayMap.get(guildId) ?? new Map<string, BirthdayEntry>();
      let recovered = 0;
      for (const entry of scan.entries) {
        if (!entries.has(entry.userId)) {
          entries.set(entry.userId, entry);
          recovered += 1;
        }
      }
      if (recovered > 0) guildBirthdayMap.set(guildId, entries);
      totalRecovered += recovered;

      if (scan.complete) migratedLegacyGuilds.add(guildId);
      if (recovered > 0 || scan.complete) {
        if (!isDbReady()) saveToJson();
        else await persistBirthdayEntries(guildId);
      }
      logger.info({
        guildId,
        scannedMessages: scan.scannedMessages,
        recovered,
        inaccessibleChannels: scan.inaccessibleChannels,
        reachedLimit: scan.reachedLimit,
        complete: scan.complete,
      }, "Legacy birthday server associations checked");
    }
    logger.info({
      serversChecked: scans.size,
      recovered: totalRecovered,
    }, "Legacy birthday history recovery finished");
  }).catch(err => logger.warn({ err }, "Legacy birthday history migration failed"));
}
