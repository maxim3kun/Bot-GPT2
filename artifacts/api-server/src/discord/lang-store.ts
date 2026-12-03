import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { logger } from "../lib/logger.js";
import { isMongoConnected, upsertGuildDoc, getAllGuildDocs } from "../lib/db.js";
import { isValidUserLang, type UserLang } from "./user-lang-store.js";

export type GuildLang = UserLang;

export const DEFAULT_LANG: GuildLang = "en";

const DATA_DIR   = join(process.cwd(), "data");
const STORE_PATH = join(DATA_DIR, "langs.json");

let store: Record<string, GuildLang> = {};

// ── JSON fallback helpers ─────────────────────────────────────────────────────

function loadFromJson(): void {
  if (!existsSync(STORE_PATH)) return;
  try {
    const parsed = JSON.parse(readFileSync(STORE_PATH, "utf8")) as Record<string, unknown>;
    store = Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, GuildLang] =>
        typeof entry[1] === "string" && isValidUserLang(entry[1]),
      ),
    );
  } catch (err) {
    logger.warn({ err }, "Could not load langs.json — using defaults");
  }
}

function saveToJson(): boolean {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
    return true;
  } catch (err) {
    logger.error({ err }, "Could not save langs.json");
    return false;
  }
}

// ── Init ──────────────────────────────────────────────────────────────────────

export async function initLangStore(): Promise<void> {
  if (!isMongoConnected()) {
    loadFromJson();
    logger.info({ count: Object.keys(store).length }, "Lang store loaded from JSON (no MongoDB)");
    return;
  }
  const guilds = await getAllGuildDocs();
  for (const guild of guilds) {
    if (typeof guild.lang === "string" && isValidUserLang(guild.lang)) {
      store[guild._id] = guild.lang;
    }
  }
  logger.info({ count: Object.keys(store).length }, "Lang store loaded from MongoDB");
}

// ── Public API ────────────────────────────────────────────────────────────────

export function getLang(guildId: string | null | undefined): GuildLang {
  if (!guildId) return DEFAULT_LANG;
  return store[guildId] ?? DEFAULT_LANG;
}

export async function setLang(guildId: string, lang: GuildLang): Promise<boolean> {
  const previous = store[guildId];
  store[guildId] = lang;
  const saved = isMongoConnected()
    ? await upsertGuildDoc(guildId, { lang })
    : saveToJson();
  if (saved) return true;
  if (previous === undefined) delete store[guildId];
  else store[guildId] = previous;
  return false;
}
