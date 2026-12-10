import type { Message } from "discord.js";
import { isVoiceConversationFollowUp } from "./voice-audio-policy.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { getUserLangOverride } from "./user-lang-store.js";
import { resolveAiResponseLanguage } from "./ai-language-guard.js";
import { saveAiTimezone } from "../lib/db.js";
import { isFactualCorrection } from "./ai-correction-policy.js";
import {
  buildResearchQuery, currentTimeAnswer, isCurrentGameOverviewRequest,
  requestedTimePlace, resolveTimeZone,
} from "./ai-router.js";

// ── Conversation history, research follow-ups and time follow-ups ────────────
// Extracted from bot.ts without behaviour changes. State is intentionally
// module-level, exactly as it was in bot.ts: one shared in-memory store per
// process, keyed by channel/author where relevant.

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

const conversationHistory = new Map<string, ChatMessage[]>();
const lastResearchQueries = new Map<string, { query: string; timestamp: number }>();
export const voiceConversationLastTurn = new Map<string, number>();
export const pendingVoiceAgendaClarifications = new Map<string, { requestText: string; expiresAt: number }>();
const MAX_HISTORY = 40;
const MAX_AI_HISTORY_CHARS = 16_000;
const RESEARCH_FOLLOW_UP_TTL_MS = 5 * 60 * 1000;
const pendingTimeRequests = new Map<string, number>();
const TIME_FOLLOW_UP_TTL_MS = 5 * 60 * 1000;

function timeRequestKey(message: Message): string {
  return message.author.id;
}

export function rememberTimeRequest(message: Message): void {
  pendingTimeRequests.set(timeRequestKey(message), Date.now() + TIME_FOLLOW_UP_TTL_MS);
}

export async function consumeTimeFollowUp(message: Message, text: string): Promise<string | null> {
  const key = timeRequestKey(message);
  const expiresAt = pendingTimeRequests.get(key);
  if (!expiresAt) return null;
  if (expiresAt < Date.now()) {
    pendingTimeRequests.delete(key);
    return null;
  }

  const place = requestedTimePlace(text);
  if (!place) return null;
  pendingTimeRequests.delete(key);
  const timezone = resolveTimeZone(place);
  if (timezone) await saveAiTimezone(message.author.id, place, timezone);
  return currentTimeAnswer(text, place, getEffectiveLanguage(message.guildId, message.author.id));
}

function getHistory(channelId: string): ChatMessage[] {
  if (!conversationHistory.has(channelId)) conversationHistory.set(channelId, []);
  return conversationHistory.get(channelId)!;
}

export function conversationKey(message: Message): string {
  return `${message.channelId}:${message.author.id}`;
}

export function rememberVoiceConversationTurn(key: string): void {
  const now = Date.now();
  voiceConversationLastTurn.set(key, now);
  if (voiceConversationLastTurn.size <= 1_000) return;
  for (const [conversation, lastTurnAt] of voiceConversationLastTurn) {
    if (!isVoiceConversationFollowUp(lastTurnAt, now)) voiceConversationLastTurn.delete(conversation);
  }
  while (voiceConversationLastTurn.size > 1_000) {
    const oldestKey = voiceConversationLastTurn.keys().next().value as string | undefined;
    if (!oldestKey) break;
    voiceConversationLastTurn.delete(oldestKey);
  }
}

export function getAiResponseLanguage(
  userId: string,
  text: string,
  fallback: ReturnType<typeof getEffectiveLanguage>,
): ReturnType<typeof getEffectiveLanguage> {
  return resolveAiResponseLanguage(text, getUserLangOverride(userId), fallback);
}

export function getAiHistory(channelId: string): ChatMessage[] {
  const history = getHistory(channelId);
  let usedChars = 0;
  const bounded: ChatMessage[] = [];

  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index]!;
    const remaining = MAX_AI_HISTORY_CHARS - usedChars;
    if (remaining <= 0) break;
    const content = item.content.slice(-remaining);
    bounded.unshift({ role: item.role, content });
    usedChars += content.length;
  }

  return bounded;
}

export function addToHistory(channelId: string, role: "user" | "assistant", content: string): void {
  const history = getHistory(channelId);
  history.push({ role, content });
  if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
}

const MODEL_HISTORY_MAX_TURNS = 12;
const MODEL_HISTORY_MAX_CHARS = 5_000;
const MODEL_OLDER_ASSISTANT_MAX_CHARS = 700;

/** Keep recent context compact for Groq TPM limits while preserving full local history for lookbacks. */
export function recentHistoryForModel(history: ChatMessage[]): ChatMessage[] {
  if (history.length <= 1) return history;
  const recent = history.slice(-MODEL_HISTORY_MAX_TURNS);
  const lastIndex = recent.length - 1;
  const selected: ChatMessage[] = [];
  let totalChars = 0;
  for (let index = lastIndex; index >= 0; index -= 1) {
    const entry = recent[index]!;
    const isLatest = index === lastIndex;
    const content = !isLatest && entry.role === "assistant" && entry.content.length > MODEL_OLDER_ASSISTANT_MAX_CHARS
      ? `${entry.content.slice(0, MODEL_OLDER_ASSISTANT_MAX_CHARS - 1)}…`
      : entry.content;
    if (!isLatest && totalChars + content.length > MODEL_HISTORY_MAX_CHARS) break;
    selected.unshift({ role: entry.role, content });
    totalChars += content.length;
  }
  return selected;
}

function latestPreviousUserTurn(channelId: string, currentText: string): string {
  let skippedCurrent = false;
  const history = getHistory(channelId);
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index]!;
    if (item.role !== "user") continue;
    let text = item.content;
    try {
      const parsed = JSON.parse(item.content);
      if (typeof parsed?.text === "string") text = parsed.text;
    } catch { /* Older history entries contain plain text. */ }
    if (!skippedCurrent && text.trim() === currentText.trim()) {
      skippedCurrent = true;
      continue;
    }
    return text;
  }
  return "";
}

export function buildMessageResearchQuery(message: Message, text: string): string {
  if (isFactualCorrection(text)) return text;
  text = text.replace(/<@!?\d+>/g, "[Discord member]");
  const key = `${message.channelId}:${message.author.id}`;
  if (isCurrentGameOverviewRequest(text)) {
    const query = "GTA 6 Rockstar official release date platforms";
    lastResearchQueries.set(key, { query, timestamp: Date.now() });
    return query;
  }
  const previous = lastResearchQueries.get(key);
  const previousQuery = previous && Date.now() - previous.timestamp <= RESEARCH_FOLLOW_UP_TTL_MS
    ? previous.query
    : "";
  const previousUserTurn = latestPreviousUserTurn(conversationKey(message), text);
  const query = buildResearchQuery(text, previousUserTurn || previousQuery);
  lastResearchQueries.set(key, { query, timestamp: Date.now() });
  return query;
}

