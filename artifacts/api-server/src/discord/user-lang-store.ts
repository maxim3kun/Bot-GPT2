import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { logger } from "../lib/logger.js";
import {
  getAllUserLangPreferences,
  isDbReady,
  saveUserLangPreference,
} from "../lib/db.js";

export type UserLang = "en" | "fr" | "es" | "de" | "pt" | "it" | "ja" | "nl" | "ru" | "pl" | "tr";
export const DEFAULT_USER_LANG: UserLang = "en";

export const USER_LANG_NAMES: Record<UserLang, string> = {
  en: "English",
  fr: "French",
  es: "Spanish",
  de: "German",
  pt: "Portuguese",
  it: "Italian",
  ja: "Japanese",
  nl: "Dutch",
  ru: "Russian",
  pl: "Polish",
  tr: "Turkish",
};

export const USER_LANG_LABELS: Record<UserLang, string> = {
  en: "🇬🇧 English",
  fr: "🇫🇷 Français",
  es: "🇪🇸 Español",
  de: "🇩🇪 Deutsch",
  pt: "🇧🇷 Português",
  it: "🇮🇹 Italiano",
  ja: "🇯🇵 日本語",
  nl: "🇳🇱 Nederlands",
  ru: "🇷🇺 Русский",
  pl: "🇵🇱 Polski",
  tr: "🇹🇷 Türkçe",
};

export const USER_LANGUAGES: readonly UserLang[] = ["en", "fr", "es", "de", "pt", "it", "ja", "nl", "ru", "pl", "tr"];

const DATA_DIR   = join(process.cwd(), "data");
const STORE_PATH = join(DATA_DIR, "user-langs.json");

let store: Record<string, UserLang> = {};

function loadFromJson(): void {
  store = {};
  if (!existsSync(STORE_PATH)) return;
  try {
    const parsed = JSON.parse(readFileSync(STORE_PATH, "utf8")) as Record<string, unknown>;
    store = Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, UserLang] =>
        typeof entry[1] === "string" && isValidUserLang(entry[1]),
      ),
    );
  } catch (err) {
    logger.warn({ err }, "Could not load user-langs.json — using defaults");
  }
}

function saveToJson(): boolean {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
    return true;
  } catch (err) {
    logger.error({ err }, "Could not save user-langs.json");
    return false;
  }
}

export async function initUserLangStore(): Promise<void> {
  loadFromJson();
  const legacy = { ...store };
  if (!isDbReady()) {
    logger.info({ count: Object.keys(store).length }, "User lang store loaded from JSON (no MongoDB)");
    return;
  }

  const preferences = await getAllUserLangPreferences();
  if (preferences === null) {
    logger.warn("Could not load user language preferences from MongoDB — retaining JSON fallback");
    return;
  }

  const persisted: Record<string, UserLang> = {};
  for (const preference of preferences) {
    if (isValidUserLang(preference.lang)) persisted[preference.userId] = preference.lang;
  }
  store = { ...legacy, ...persisted };

  for (const [userId, lang] of Object.entries(legacy)) {
    if (Object.hasOwn(persisted, userId)) continue;
    if (!await saveUserLangPreference(userId, lang)) {
      logger.warn({ userId }, "Could not migrate a user language preference to MongoDB");
    }
  }
  saveToJson();
  logger.info({ count: Object.keys(store).length }, "User lang store loaded from MongoDB");
}

export function getUserLang(userId: string): UserLang {
  return store[userId] ?? DEFAULT_USER_LANG;
}

export function getUserLangOverride(userId: string): UserLang | undefined {
  return store[userId];
}

export function isValidUserLang(lang: string): lang is UserLang {
  return USER_LANGUAGES.includes(lang as UserLang);
}

export async function setUserLang(userId: string, lang: UserLang): Promise<boolean> {
  if (isDbReady()) {
    if (!await saveUserLangPreference(userId, lang)) return false;
    store[userId] = lang;
    saveToJson();
    return true;
  }

  const previous = store[userId];
  store[userId] = lang;
  if (saveToJson()) return true;
  if (previous === undefined) delete store[userId];
  else store[userId] = previous;
  return false;
}

export async function clearUserLang(userId: string): Promise<boolean> {
  if (isDbReady() && !await saveUserLangPreference(userId, null)) return false;
  const previous = store[userId];
  delete store[userId];
  if (isDbReady() || saveToJson()) {
    if (isDbReady()) saveToJson();
    return true;
  }
  if (previous !== undefined) store[userId] = previous;
  return false;
}
