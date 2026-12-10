import type { Message } from "discord.js";
import type { UserLang } from "./user-lang-store.js";

export const PROPOSAL_TTL_MS = 2 * 60_000;
export const AGENDA_CLARIFICATION_TTL_MS = 5 * 60_000;
export const MAX_TITLE_LENGTH = 120;
export const explicitReminderPattern = /\b(?:rappelle[-\s]+moi|remind\s+me|set\s+(?:me\s+)?(?:a\s+)?reminder|n['’]oublie\s+pas\s+de\s+me\s+rappeler)\b/i;
export const naturalReminderRequestPattern = /\b(?:rappel|reminder)\b[\s\S]{0,40}\b(?:pour|à|a|at|dans|in|demain|tomorrow|aujourd['’]hui|today)\b|\b(?:mets?|ajoute|programme|cr[eé]e|set|add|create)\b[\s\S]{0,40}\b(?:rappel|reminder)\b/i;
export const explicitAgendaEventPattern = /\b(?:mets?|mette|mettre|ajoute|ajouter|inscris|inscrire|note|noter)\b[\s\S]{0,80}\b(?:dans|sur|à|a)\s+mon\s+agenda\b|\b(?:add|put)\b[\s\S]{0,80}\b(?:in|on|to)\s+my\s+(?:agenda|calendar)\b/i;
export const commitmentPattern = /^\s*(?:je\s+dois|il\s+faut\s+que\s+je|je\s+vais\s+devoir|je\s+compte|je\s+ne\s+dois\s+pas\s+oublier|i\s+need\s+to|i\s+have\s+to|i\s+must|i\s+should|i\s+plan\s+to)\b/i;

export type PendingAgendaClarification = {
  requesterId: string;
  channelId: string;
  title: string;
  date: string | null;
  time?: string;
  reminderOffsetsMs?: number[];
  suggestedDate?: string;
  dateNeedsConfirmation: boolean;
  expiresAt: number;
};

export const pendingAgendaClarifications = new Map<string, PendingAgendaClarification>();
export const pendingReminderClarifications = new Map<string, {
  requesterId: string;
  channelId: string;
  requestText: string;
  expiresAt: number;
}>();
const RECENT_REMINDER_REFERENCE_TTL_MS = 15 * 60_000;
const recentReminderReferences = new Map<string, { eventId: string; expiresAt: number }>();
export const pendingReminderManagementClarifications = new Map<string, {
  requesterId: string;
  channelId: string;
  requestText: string;
  eventId?: string;
  expiresAt: number;
}>();
export const pendingAgendaManagementClarifications = new Map<string, {
  requesterId: string;
  channelId: string;
  requestText: string;
  expiresAt: number;
}>();

function recentReminderReferenceKey(message: Message): string {
  return `${message.author.id}:${message.channelId}`;
}

export function rememberRecentReminder(message: Message, eventId: string): void {
  const now = Date.now();
  for (const [key, entry] of recentReminderReferences) {
    if (entry.expiresAt <= now) recentReminderReferences.delete(key);
  }
  while (recentReminderReferences.size >= 200) {
    const oldest = recentReminderReferences.keys().next().value;
    if (!oldest) break;
    recentReminderReferences.delete(oldest);
  }
  recentReminderReferences.set(recentReminderReferenceKey(message), {
    eventId,
    expiresAt: now + RECENT_REMINDER_REFERENCE_TTL_MS,
  });
}

export function recentReminderReference(message: Message): string | undefined {
  const key = recentReminderReferenceKey(message);
  const entry = recentReminderReferences.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    recentReminderReferences.delete(key);
    return undefined;
  }
  return entry.eventId;
}

export function french(language: UserLang): boolean {
  return language === "fr";
}
