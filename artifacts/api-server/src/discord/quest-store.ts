import type { Message } from "discord.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { logger } from "../lib/logger.js";
import { isDbReady, patchUserData, getAllUserDocs } from "../lib/db.js";
import type { QuestStore, UserProfile } from "./quest-core.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "../../data");
const DATA_FILE = join(DATA_DIR, "quests.json");

// ── In-memory store ───────────────────────────────────────────────────────────

let store: QuestStore = {};

/** Load from local JSON file (fallback when MongoDB is unavailable). */
function loadFromJson(): void {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    if (existsSync(DATA_FILE)) {
      store = JSON.parse(readFileSync(DATA_FILE, "utf-8")) as QuestStore;
    }
  } catch (err) {
    logger.error({ err }, "Failed to load quest store from JSON");
  }
}

/** Persist a single user profile. Uses MongoDB when available, JSON file as fallback. */
export function persistUser(userId: string): void {
  const profile = store[userId];
  if (!profile) return;
  if (isDbReady()) {
    patchUserData(userId, { questProfile: profile as unknown as Record<string, unknown> })
      .catch(err => logger.error({ err, userId }, "Failed to persist quest profile to MongoDB"));
  } else {
    try {
      if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
      writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), "utf-8");
    } catch (err) {
      logger.error({ err }, "Failed to save quest store to JSON");
    }
  }
}

/** Initialise the quest store. Call this at startup before handling any commands. */
export async function initQuestStore(): Promise<void> {
  if (!isDbReady()) {
    loadFromJson();
    logger.info({ count: Object.keys(store).length }, "Quest store loaded from JSON (no MongoDB)");
    return;
  }
  const users = await getAllUserDocs();
  for (const { data } of users) {
    if (data.questProfile && data.discordId) {
      const profile = data.questProfile as unknown as UserProfile;
      store[data.discordId] = { ...profile, userId: data.discordId };
    }
  }
  logger.info({ count: Object.keys(store).length }, "Quest store loaded from MongoDB");
}

export function getProfile(userId: string, username: string): UserProfile {
  if (!store[userId]) {
    store[userId] = {
      userId,
      username,
      quests: [],
      totalPoints: 0,
      completedCount: 0,
      createdAt: new Date().toISOString(),
    };
  }
  store[userId]!.username = username;
  return store[userId]!;
}

export function recordChannel(profile: UserProfile, message: Message) {
  if (message.guildId && message.channelId) {
    profile.notifyChannelId = message.channelId;
    profile.notifyGuildId = message.guildId;
  }
}

export async function persistUserNow(userId: string): Promise<void> {
  const profile = store[userId];
  if (!profile) return;
  if (isDbReady()) {
    await patchUserData(userId, { questProfile: profile as unknown as Record<string, unknown> });
    return;
  }
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), "utf-8");
  } catch (err) {
    logger.error({ err }, "Failed to save quest store to JSON");
    throw err;
  }
}

/** Accès en lecture au store en mémoire pour les autres modules quêtes. */
export function getQuestStore(): QuestStore {
  return store;
}
