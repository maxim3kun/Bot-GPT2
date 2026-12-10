import type { Message } from "discord.js";
import type { UserLang } from "./user-lang-store.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { detectUserLanguage } from "./ai-language-guard.js";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface Quest {
  id: number;
  title: string;
  description: string;
  difficulty: "easy" | "medium" | "hard";
  points: number;
  completed: boolean;
  completedAt?: string;
}

export interface UserProfile {
  userId: string;
  username: string;
  quests: Quest[];
  totalPoints: number;
  completedCount: number;
  createdAt: string;
  notifyChannelId?: string;
  notifyGuildId?: string;
  bullying?: boolean;
  lastRemindedDate?: string;
  lastRemindedHour?: number;
  reminderHours?: number[];
  remindersDisabled?: boolean;
  reminderScheduleWeek?: string;
  reminderSchedule?: string[];
  reminderAttemptedSlots?: string[];
}

export type QuestStore = Record<string, UserProfile>;
type QuestLanguageContext = Message | UserProfile;
export function questLanguage(context: QuestLanguageContext) {
  return "author" in context
    ? getEffectiveLanguage(context.guildId, context.author.id)
    : getEffectiveLanguage(context.notifyGuildId ?? null, context.userId);
}
export function qt(context: QuestLanguageContext, english: string, french: string): string {
  return questLanguage(context) === "fr" ? french : english;
}
export function questContentLanguage(message: Message, text: string): UserLang {
  const detected = detectUserLanguage(text);
  if (detected) return detected;
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\b(?:ameliore|ameliorer|mes quetes|les quetes|une quete|objectifs?|je veux|j'aimerais)\b/.test(normalized)) {
    return "fr";
  }
  return questLanguage(message);
}
export function questText(language: string, english: string, french: string): string {
  return language === "fr" ? french : english;
}
const FRENCH_LEVELS = ["🌱 Novice", "⚡ Apprenti", "🔥 Aventurier", "⚔️ Guerrier", "🏆 Champion", "💎 Maître", "🌟 Expert", "👑 Légende", "🌌 Transcendant"];
export const QUEST_POINTS: Record<Quest["difficulty"], number> = { easy: 10, medium: 25, hard: 50 };

export type NaturalQuestRequest =
  | { action: "add"; text: string }
  | { action: "edit"; text: string }
  | { action: "improve"; text: string };

/** Recognize only direct requests to manage the speaker's own personal quests. */
export function parseNaturalQuestRequest(input: string): NaturalQuestRequest | null {
  const text = input.trim().replace(/^<@!?\d+>\s*/, "").replace(/[?!.\s]+$/, "").trim();
  const polite = String.raw`(?:(?:s['’]il te plaît|stp|please)\s+)?`;
  const requestLead = String.raw`(?:(?:peux[- ]tu|pourrais[- ]tu|can you|could you)\s+|(?:j'aimerais que tu|je voudrais que tu|je veux que tu)\s+)?(?:me\s+)?`;
  const improve = new RegExp(
    `^${polite}${requestLead}(?:améliore|ameliore|améliorer|improve)\\s+(?:(?:mes|ma|mon|les|toutes?|tous|my|the|all|active|actives|current)\\s+){0,3}(?:quêtes?|objectifs?|quests?|goals?)\\b(?:\\s+(?:actives?|en cours|active|current))?$`,
    "iu",
  ).exec(text);
  if (improve) return { action: "improve", text };
  const add = new RegExp(
    `^${polite}${requestLead}(?:crée|cree|créer|ajoute|ajouter|make|create|add)(?:-moi|\\s+(?:moi|me))?\\s+(?:(?:une?|des?|plusieurs?|several|multiple|two|three|four|five|six|seven|eight|nine)\\s+)?(?:nouvelle?s?\\s+)?(?:quêtes?|objectifs?|quests?|goals?)\\b\\s*(?:(?:pour|sur|de|:|about|for)\\s*)?(.*)$`,
    "iu",
  ).exec(text);
  if (add) return { action: "add", text: add[1]!.trim() };

  const edit = new RegExp(
    `^${polite}${requestLead}(?:modifie|modifier|change|changer|ajuste|ajuster|réécris|reecris|edit|modify|change|adjust)(?:-moi|\\s+(?:moi|me))?\\s+(?:(?:ma|mes|la|les|une?|my|the)\\s+)?(?:quêtes?|objectifs?|quests?|goals?)\\b\\s*(?:(?:pour|afin de|sur|que|:|to|so)\\s*)?(.*)$`,
    "iu",
  ).exec(text);
  if (edit) return { action: "edit", text: edit[1]!.trim() || text };
  return null;
}

/** Normalize newly generated quests without touching stored quests or earned XP. */
export function normalizeGeneratedQuest(value: unknown, id: number, fallbackGoal: string, language: string): Quest {
  const generated = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const clean = (item: unknown, limit: number) =>
    typeof item === "string" ? item.replace(/\s+/g, " ").trim().slice(0, limit) : "";
  const difficulty = (["easy", "medium", "hard"].includes(String(generated["difficulty"]))
    ? generated["difficulty"] : "medium") as Quest["difficulty"];
  const goal = clean(fallbackGoal, 240);
  const title = clean(generated["title"], 40) || goal.slice(0, 40)
    || (language === "fr" ? "Nouvelle quête" : "New quest");
  const description = clean(generated["description"], 240) || goal || title;
  return {
    id,
    title,
    description,
    difficulty,
    points: QUEST_POINTS[difficulty],
    completed: false,
  };
}

export function hasUsableQuestDraft(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  return typeof draft["title"] === "string" && draft["title"].trim().length >= 2
    && typeof draft["description"] === "string" && draft["description"].trim().length >= 12
    && ["easy", "medium", "hard"].includes(String(draft["difficulty"]));
}

export function extractQuestDrafts(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(hasUsableQuestDraft) ? value : null;
  }
  if (!value || typeof value !== "object") return null;
  const response = value as Record<string, unknown>;
  if (Array.isArray(response["quests"])) {
    return response["quests"].length > 0 && response["quests"].every(hasUsableQuestDraft)
      ? response["quests"]
      : null;
  }
  if (hasUsableQuestDraft(response["quest"])) return [response["quest"]];
  return hasUsableQuestDraft(value) ? [response] : null;
}

export function countCompletedQuests(quests: readonly Pick<Quest, "completed">[]): number {
  return quests.filter(quest => quest.completed).length;
}

// ── Level system ──────────────────────────────────────────────────────────────

const LEVELS = [
  { level: 1, threshold: 0,     title: "🌱 Novice" },
  { level: 2, threshold: 100,   title: "⚡ Apprentice" },
  { level: 3, threshold: 250,   title: "🔥 Adventurer" },
  { level: 4, threshold: 500,   title: "⚔️ Warrior" },
  { level: 5, threshold: 1000,  title: "🏆 Champion" },
  { level: 6, threshold: 2000,  title: "💎 Master" },
  { level: 7, threshold: 3500,  title: "🌟 Expert" },
  { level: 8, threshold: 6000,  title: "👑 Legend" },
  { level: 9, threshold: 10000, title: "🌌 Transcendent" },
];

export function getLevelInfo(points: number, language = "en") {
  let current = LEVELS[0]!;
  for (const lvl of LEVELS) {
    if (points >= lvl.threshold) current = lvl;
  }
  const nextIdx = LEVELS.findIndex(l => l.level === current.level) + 1;
  const next = LEVELS[nextIdx] ?? null;
  return {
    ...current, title: language === "fr" ? FRENCH_LEVELS[current.level - 1]! : current.title,
    next: next ? { ...next, title: language === "fr" ? FRENCH_LEVELS[next.level - 1]! : next.title } : null,
  };
}
