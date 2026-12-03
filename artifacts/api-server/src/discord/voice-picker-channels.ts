import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { logger } from "../lib/logger.js";
import { isMongoConnected, getGuildDoc, upsertGuildDoc } from "../lib/db.js";

const DATA_DIR   = join(process.cwd(), "data");
const STORE_PATH = join(DATA_DIR, "voice-picker-channels.json");

let store: Record<string, string[]> = {};

function loadFromJson(): void {
  if (!existsSync(STORE_PATH)) return;
  try {
    store = JSON.parse(readFileSync(STORE_PATH, "utf8")) as Record<string, string[]>;
  } catch (err) {
    logger.warn({ err }, "Could not load voice-picker-channels.json — using defaults");
  }
}

function saveToJson(): boolean {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
    return true;
  } catch (err) {
    logger.error({ err }, "Could not save voice-picker-channels.json");
    return false;
  }
}

export async function initVoicePickerChannels(): Promise<void> {
  if (!isMongoConnected()) {
    loadFromJson();
    logger.info({ count: Object.keys(store).length }, "Voice-picker channels loaded from JSON (no MongoDB)");
    return;
  }
  logger.info("Voice-picker channels store ready (MongoDB)");
}

export async function getVoicePickerChannels(guildId: string): Promise<string[]> {
  if (isMongoConnected()) {
    const doc = await getGuildDoc(guildId);
    if (doc?.voicePickerChannelIds) store[guildId] = doc.voicePickerChannelIds;
  }
  return [...(store[guildId] ?? [])];
}

export async function setVoicePickerChannels(guildId: string, channelIds: string[]): Promise<boolean> {
  const previous = store[guildId];
  store[guildId] = [...channelIds];
  const saved = isMongoConnected()
    ? await upsertGuildDoc(guildId, { voicePickerChannelIds: channelIds })
    : saveToJson();
  if (saved) return true;
  if (previous === undefined) delete store[guildId];
  else store[guildId] = previous;
  return false;
}
