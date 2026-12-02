import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { Client, EmbedBuilder, TextChannel, Message, type Guild, type GuildMember } from "discord.js";
import { logger } from "../lib/logger.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { getLang } from "./lang-store.js";
import { formatBirthdayDate, getBirthdayCopy } from "./birthday-copy.js";
import { canDeleteBirthday, getGuildBirthdayEntries, type BirthdayEntry } from "./birthday-scope.js";
import {
  isDbReady,
  upsertGuildDoc,
  getAllGuildDocs,
  getAllUserDocs,
  patchUserData,
} from "../lib/db.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR  = join(__dirname, "../../data");
const DATA_FILE = join(DATA_DIR, "birthdays.json");

// ── Types ─────────────────────────────────────────────────────────────────────

interface BirthdayData {
  birthdays: BirthdayEntry[];
  announcementChannels: Record<string, string>;
}

// ── In-memory store ───────────────────────────────────────────────────────────

const birthdayMap = new Map<string, BirthdayEntry>();
const guildBirthdayChannels = new Map<string, string>(); // guildId → channelId

// ── JSON fallback helpers ─────────────────────────────────────────────────────

function loadFromJson(): BirthdayData {
  if (!existsSync(DATA_FILE)) return { birthdays: [], announcementChannels: {} };
  try {
    const raw = JSON.parse(readFileSync(DATA_FILE, "utf-8")) as Partial<BirthdayData> & {
      guildBirthdays?: Record<string, BirthdayEntry[]>;
      legacyBirthdays?: BirthdayEntry[];
      birthdays?: BirthdayEntry[];
      announcementChannelId?: string | null;
      legacyAnnouncementChannelId?: string | null;
    };
    const birthdayEntries = [
      ...(raw.birthdays ?? []),
      ...(raw.legacyBirthdays ?? []),
      ...Object.values(raw.guildBirthdays ?? {}).flat(),
    ];
    const uniqueBirthdays = new Map<string, BirthdayEntry>();
    for (const entry of birthdayEntries) {
      if (!uniqueBirthdays.has(entry.userId)) uniqueBirthdays.set(entry.userId, entry);
    }
    return {
      birthdays: [...uniqueBirthdays.values()],
      announcementChannels: raw.announcementChannels ?? {},
    };
  } catch {
    return { birthdays: [], announcementChannels: {} };
  }
}

function saveToJson(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  const announcementChannels = Object.fromEntries(guildBirthdayChannels);
  writeFileSync(DATA_FILE, JSON.stringify({
    birthdays: [...birthdayMap.values()],
    announcementChannels,
  }, null, 2), "utf-8");
}

// ── Init ──────────────────────────────────────────────────────────────────────

export async function initBirthdayStore(): Promise<void> {
  const data = loadFromJson();
  for (const entry of data.birthdays) birthdayMap.set(entry.userId, entry);

  if (!isDbReady()) {
    for (const [guildId, channelId] of Object.entries(data.announcementChannels)) {
      guildBirthdayChannels.set(guildId, channelId);
    }
    logger.info({
      birthdays: birthdayMap.size,
    }, "Birthday store loaded from JSON (no MongoDB)");
    return;
  }

  const guilds = await getAllGuildDocs();
  for (const guild of guilds) {
    if (guild.birthdayChannelId) {
      guildBirthdayChannels.set(guild._id, guild.birthdayChannelId);
    }
    if (guild.birthdayEntries?.length) {
      for (const entry of guild.birthdayEntries) {
        if (!birthdayMap.has(entry.userId)) birthdayMap.set(entry.userId, entry);
      }
    }
  }

  for (const [guildId, channelId] of Object.entries(data.announcementChannels)) {
    if (!guildBirthdayChannels.has(guildId)) guildBirthdayChannels.set(guildId, channelId);
  }

  const users = await getAllUserDocs();
  for (const { data: userData } of users) {
    if (userData.birthday && userData.discordId) {
      birthdayMap.set(userData.discordId, {
        userId: userData.discordId,
        userName: userData.birthday.userName,
        day: userData.birthday.day,
        month: userData.birthday.month,
      });
    }
  }

  for (const entry of birthdayMap.values()) {
    await patchUserData(entry.userId, {
      birthday: { day: entry.day, month: entry.month, userName: entry.userName },
    });
  }
  for (const guild of guilds) {
    if (guild.birthdayEntries?.length) {
      await upsertGuildDoc(guild._id, { birthdayEntries: [] });
    }
  }
  saveToJson();

  logger.info({
    birthdays: birthdayMap.size,
    channels: guildBirthdayChannels.size,
  }, "Birthday store loaded from MongoDB (per-user records)");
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

async function persistBirthday(entry: BirthdayEntry): Promise<void> {
  if (isDbReady()) {
    await patchUserData(entry.userId, {
      birthday: { day: entry.day, month: entry.month, userName: entry.userName },
    });
  }
  saveToJson();
}

async function deleteBirthday(userId: string): Promise<void> {
  if (isDbReady()) {
    await patchUserData(userId, { birthday: undefined });
  }
  saveToJson();
}

async function fetchGuildBirthdayMembers(
  guild: Guild,
  entries: readonly BirthdayEntry[],
): Promise<Map<string, GuildMember> | null> {
  const members = new Map<string, GuildMember>();
  const userIds = [...new Set(entries.map(entry => entry.userId))];
  try {
    for (let offset = 0; offset < userIds.length; offset += 100) {
      const batch = userIds.slice(offset, offset + 100);
      const fetched = await guild.members.fetch({ user: batch });
      for (const member of fetched.values()) members.set(member.id, member);
    }
    return members;
  } catch (err) {
    logger.warn({ guildId: guild.id, err }, "Could not check birthday members for server");
    return null;
  }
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
      birthdayMap.set(target.id, entry);
      await persistBirthday(entry);

      await message.reply(copy.saved(displayName, formatBirthdayDate(parsed.day, parsed.month, language)));
      break;
    }

    case "list": {
      const guildId = message.guildId;
      if (!guildId) {
        await message.reply(copy.serverOnly);
        return;
      }
      const guild = message.guild;
      if (!guild) {
        await message.reply(copy.serverOnly);
        return;
      }
      const members = await fetchGuildBirthdayMembers(guild, [...birthdayMap.values()]);
      if (!members) {
        await message.reply(copy.memberLookupFailed);
        return;
      }
      const birthdayEntries = getGuildBirthdayEntries(birthdayMap, new Set(members.keys()))
        .map(entry => ({ ...entry, userName: members.get(entry.userId)?.displayName ?? entry.userName }));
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
      if (!canDeleteBirthday(message.author.id, target.id)) {
        await message.reply(copy.removeOwnOnly);
        return;
      }
      const entry = birthdayMap.get(target.id);
      if (!entry) {
        await message.reply(copy.notFound);
        return;
      }
      birthdayMap.delete(target.id);
      await deleteBirthday(target.id);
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
    const guild = client.guilds.cache.get(guildId);
    if (!channel?.isTextBased() || !guild) continue;
    const copy = getBirthdayCopy(getLang(guildId === "__legacy__" ? null : guildId));
    const todayCandidates = [...birthdayMap.values()]
      .filter(b => b.day === today.day && b.month === today.month);
    const members = await fetchGuildBirthdayMembers(guild, todayCandidates);
    if (!members) continue;
    const todayBirthdays = getGuildBirthdayEntries(birthdayMap, new Set(members.keys()))
      .filter(b => b.day === today.day && b.month === today.month)
      .map(entry => ({ ...entry, userName: members.get(entry.userId)?.displayName ?? entry.userName }));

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
  logger.info({ guilds: client.guilds.cache.size, birthdays: birthdayMap.size }, "Birthday scheduler started");
}
