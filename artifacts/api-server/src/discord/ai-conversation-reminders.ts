import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Message,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import {
  createConversationAgendaEvent,
  createConversationReminder,
  getPrivateAgendaTimezone,
  editPrivateAgendaEvent,
  listConversationAgendaEvents,
  listPendingConversationReminders,
  requestPrivateAgendaDeletionConfirmation,
  reschedulePrivateAgendaReminder,
  snoozePrivateAgendaReminder,
  type PrivateAgendaDependencies,
} from "./private-agenda.js";
import { formatAgendaTime, localDateTimeAt, parseDurationMs, resolveLocalDateTime } from "./private-agenda-time.js";
import type { UserLang } from "./user-lang-store.js";

const PROPOSAL_TTL_MS = 2 * 60_000;
const AGENDA_CLARIFICATION_TTL_MS = 5 * 60_000;
const MAX_TITLE_LENGTH = 120;
const explicitReminderPattern = /\b(?:rappelle[-\s]+moi|remind\s+me|set\s+(?:me\s+)?(?:a\s+)?reminder|n['’]oublie\s+pas\s+de\s+me\s+rappeler)\b/i;
const naturalReminderRequestPattern = /\b(?:rappel|reminder)\b[\s\S]{0,40}\b(?:pour|à|a|at|dans|in|demain|tomorrow|aujourd['’]hui|today)\b|\b(?:mets?|ajoute|programme|cr[eé]e|set|add|create)\b[\s\S]{0,40}\b(?:rappel|reminder)\b/i;
const explicitAgendaEventPattern = /\b(?:mets?|mette|mettre|ajoute|ajouter|inscris|inscrire|note|noter)\b[\s\S]{0,80}\b(?:dans|sur|à|a)\s+mon\s+agenda\b|\b(?:add|put)\b[\s\S]{0,80}\b(?:in|on|to)\s+my\s+(?:agenda|calendar)\b/i;
const commitmentPattern = /^\s*(?:je\s+dois|il\s+faut\s+que\s+je|je\s+vais\s+devoir|je\s+compte|je\s+ne\s+dois\s+pas\s+oublier|i\s+need\s+to|i\s+have\s+to|i\s+must|i\s+should|i\s+plan\s+to)\b/i;

type PendingAgendaClarification = {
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

const pendingAgendaClarifications = new Map<string, PendingAgendaClarification>();
const pendingReminderClarifications = new Map<string, {
  requesterId: string;
  channelId: string;
  requestText: string;
  expiresAt: number;
}>();
const RECENT_REMINDER_REFERENCE_TTL_MS = 15 * 60_000;
const recentReminderReferences = new Map<string, { eventId: string; expiresAt: number }>();
const pendingReminderManagementClarifications = new Map<string, {
  requesterId: string;
  channelId: string;
  requestText: string;
  eventId?: string;
  expiresAt: number;
}>();
const pendingAgendaManagementClarifications = new Map<string, {
  requesterId: string;
  channelId: string;
  requestText: string;
  expiresAt: number;
}>();

function recentReminderReferenceKey(message: Message): string {
  return `${message.author.id}:${message.channelId}`;
}

function rememberRecentReminder(message: Message, eventId: string): void {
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

function recentReminderReference(message: Message): string | undefined {
  const key = recentReminderReferenceKey(message);
  const entry = recentReminderReferences.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    recentReminderReferences.delete(key);
    return undefined;
  }
  return entry.eventId;
}

export type ConversationReminderParse =
  | { kind: "none" }
  | { kind: "clarify"; reason: "date-time" | "date" | "time" | "title" | "invalid-time" }
  | { kind: "ready"; source: "explicit" | "suggestion"; dueAtMs: number; title: string };

export type ConversationAgendaEventParse =
  | { kind: "none" }
  | { kind: "clarify"; reason: "missing-date" | "missing-time" | "invalid-date" | "invalid-time" | "past-date" | "title"; title: string; date: string | null; time?: string; reminderOffsetsMs?: number[]; suggestedDate?: string }
  | { kind: "ready"; dueAtMs: number; title: string; reminderOffsetsMs?: number[] };

export type ConversationReminderManagementParse =
  | { kind: "none" }
  | {
      kind: "clarify";
      action: "cancel" | "reschedule" | "snooze";
      reason: "target" | "time" | "interval" | "invalid-time";
      requestText: string;
      eventId?: string;
    }
  | {
      kind: "ready";
      action: "cancel" | "reschedule" | "snooze";
      eventId?: string;
      targetDate?: string;
      titleTerms: string[];
      dueAtMs?: number;
      durationMs?: number;
    };

export type ConversationAgendaManagementParse =
  | { kind: "none" }
  | {
      kind: "clarify";
      action: "edit" | "delete";
      reason: "target" | "date-time" | "date" | "time" | "invalid-time";
      requestText: string;
      eventId?: string;
    }
  | {
      kind: "ready";
      action: "edit" | "delete";
      eventId?: string;
      targetTerms: string[];
      dueAtMs?: number;
      newTitle?: string;
    };

function addCalendarDays(date: string, count: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + count));
  return `${String(next.getUTCFullYear()).padStart(4, "0")}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

function localDateAt(epochMs: number, timezone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(epochMs));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values["year"]}-${values["month"]}-${values["day"]}`;
  } catch {
    return null;
  }
}

function explicitDuration(text: string, nowMs: number): { dueAtMs: number; match: string } | null {
  const match = /\b(?:dans|in)\s+(\d{1,4})\s*(secondes?|secs?|minutes?|mins?|heures?|hrs?|jours?|days?|d|h|m|s)\b/i.exec(text);
  if (!match) return null;
  const unit = match[2]!.toLowerCase();
  const suffix = /^(?:s|sec|secs|seconde|secondes)$/.test(unit) ? "s"
    : /^(?:m|min|mins|minute|minutes)$/.test(unit) ? "m"
      : /^(?:h|hr|hrs|heure|heures)$/.test(unit) ? "h" : "d";
  const duration = parseDurationMs(`${match[1]}${suffix}`);
  return duration === null ? null : { dueAtMs: nowMs + duration, match: match[0] };
}

function requestedDate(text: string, today: string): { date: string; match: string } | null {
  const relative = /\b(après[-\s]demain|apres[-\s]demain|day\s+after\s+tomorrow|demain|tomorrow|mañana|manana|aujourd['’]hui|today)\b/i.exec(text);
  if (relative) {
    const phrase = relative[1]!.toLowerCase();
    const days = /après|apres|day after/.test(phrase) ? 2
      : /demain|tomorrow|mañana|manana/.test(phrase) ? 1 : 0;
    return { date: addCalendarDays(today, days), match: relative[0] };
  }
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return { date: iso[0], match: iso[0] };
  const french = /\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/.exec(text);
  if (french) {
    const [, day, month, year] = french;
    return {
      date: `${year}-${String(Number(month)).padStart(2, "0")}-${String(Number(day)).padStart(2, "0")}`,
      match: french[0],
    };
  }
  return null;
}

function requestedDateMatches(text: string, today: string): Array<{ date: string; match: string; index: number }> {
  const pattern = /\b(?:après[-\s]demain|apres[-\s]demain|day\s+after\s+tomorrow|demain|tomorrow|mañana|manana|aujourd['’]hui|today)\b|\b20\d{2}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/20\d{2}\b/gi;
  const results: Array<{ date: string; match: string; index: number }> = [];
  for (const match of text.matchAll(pattern)) {
    const parsed = requestedDate(match[0], today);
    if (parsed && match.index !== undefined) results.push({ ...parsed, index: match.index });
  }
  return results;
}

function requestedTime(text: string): { time: string; match: string } | null {
  const prefixed = /(?:^|[\s,;])(?:à|a|at)\s*(\d{1,2})(?:h(\d{1,2})?|:(\d{1,2}))?\s*(am|pm)?(?=$|[\s,;.!?]|d['’])/i.exec(text);
  const frenchClock = prefixed ? null : /\b(\d{1,2})h(\d{1,2})?\b/i.exec(text);
  const bare = prefixed ? null : frenchClock ?? /\b(\d{1,2}):([0-5]\d)\b/.exec(text);
  if (!prefixed && !bare) return null;
  const match = prefixed ?? bare!;
  let hour = Number(match[1]);
  const minute = Number(prefixed ? match[2] ?? match[3] ?? 0 : frenchClock === match ? match[2] ?? 0 : match[2] ?? 0);
  const meridiem = prefixed?.[4]?.toLowerCase();
  if (minute > 59 || hour > 23 || (meridiem && (hour < 1 || hour > 12))) return null;
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return { time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`, match: match[0] };
}

function requestedAgendaReminderOffsets(text: string): { offsets: number[]; matches: string[] } | null {
  if (!/\b(?:rappels?|alertes?|reminders?|alerts?|recordatorios?|alarmas?|remind\s+me|notify\s+me)\b/i.test(text)) {
    return null;
  }
  const offsets: number[] = [];
  const matches: string[] = [];
  const add = (offset: number, match: string) => {
    if (!offsets.includes(offset)) offsets.push(offset);
    matches.push(match);
  };

  const durationPattern = /\b(\d{1,3})\s*(minutes?|minutos?|mins?|min|m|hours?|heures?|horas?|hrs?|h|days?|jours?|d[ií]as?|d)\s*(avant|before|antes)\b/gi;
  for (const match of text.matchAll(durationPattern)) {
    const amount = Number(match[1]);
    const unitText = match[2]!.toLowerCase();
    const unit = /^(?:m|min)/.test(unitText) ? "m" : /^(?:h|hour|heure|hora|hr)/.test(unitText) ? "h" : "d";
    const duration = parseDurationMs(`${amount}${unit}`, true);
    if (duration !== null && match[0]) add(duration, match[0]);
  }

  for (const match of text.matchAll(/\b(?:la veille|the day before|el d[ií]a anterior)\b/gi)) {
    if (match[0]) add(24 * 60 * 60_000, match[0]);
  }
  for (const match of text.matchAll(/\b(?:au moment(?: du rendez[- ]vous)?|a l['’]heure(?: du rendez[- ]vous)?|at the time(?: of the appointment)?|at event time|al momento de la cita)\b/gi)) {
    if (match[0]) add(0, match[0]);
  }
  if (!offsets.length) return null;
  return {
    offsets: offsets.sort((a, b) => b - a).slice(0, 4),
    matches: matches.slice(0, 4),
  };
}

function cleanAgendaEventTitle(text: string, dateMatch?: string, timeMatch?: string, reminderMatches: string[] = []): string {
  let title = text.replace(explicitAgendaEventPattern, " ");
  title = title.replace(explicitReminderPattern, " ");
  title = title.replace(/\b(?:rappelle[-\s]+moi|remind\s+me|notify\s+me)\b/gi, " ");
  for (const match of [dateMatch, timeMatch, ...reminderMatches]) {
    if (match) title = title.replace(match, " ");
  }
  return title
    .replace(/^\s*(?:please|s['’]il te plaît|stp)\s*[,;:]?\s*/i, "")
    .replace(/\b(?:rappels?|alertes?|reminders?|alerts?|recordatorios?|alarmas?)\b/gi, " ")
    .replace(/\b(?:demain|tomorrow|aujourd['’]hui|today)\b/gi, " ")
    .replace(/^\s*(?:pour\s+le|pour|le|for|on)\s+/i, "")
    .replace(/(?:[\s,;:.-]*\b(?:and|et|y|also|avec|with|con|también|tambien)\b[\s,;:.-]*)+$/i, " ")
    .replace(/\b(?:at|on|à|le|for|pour)\s*[,;:]?\s*$/i, " ")
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_LENGTH);
}

function nextFutureOccurrence(date: string, nowMs: number, timezone: string): string | null {
  const today = localDateAt(nowMs, timezone);
  if (!today) return null;
  const firstYear = Number(today.slice(0, 4));
  const monthAndDay = date.slice(4);
  for (let year = firstYear; year <= firstYear + 12; year += 1) {
    const candidate = `${String(year).padStart(4, "0")}${monthAndDay}`;
    if (candidate <= today) continue;
    if (resolveLocalDateTime(candidate, "12:00", timezone).ok) return candidate;
  }
  return null;
}

export function parseConversationAgendaEvent(
  text: string,
  nowMs: number,
  timezone: string,
): ConversationAgendaEventParse {
  if (!explicitAgendaEventPattern.test(text)) return { kind: "none" };
  const today = localDateAt(nowMs, timezone);
  if (!today) return { kind: "clarify", reason: "invalid-date", title: "", date: null };
  const parsedDate = requestedDate(text, today);
  const parsedTime = requestedTime(text);
  const requestedReminders = requestedAgendaReminderOffsets(text);
  const title = cleanAgendaEventTitle(text, parsedDate?.match, parsedTime?.match, requestedReminders?.matches);
  const reminderOffsetsMs = requestedReminders?.offsets;
  const reminderData = reminderOffsetsMs?.length ? { reminderOffsetsMs } : {};
  if (title.length < 2) return { kind: "clarify", reason: "title", title, date: parsedDate?.date ?? null, ...(parsedTime ? { time: parsedTime.time } : {}), ...reminderData };
  if (!parsedDate) return { kind: "clarify", reason: "missing-date", title, date: null, ...(parsedTime ? { time: parsedTime.time } : {}), ...reminderData };
  if (!resolveLocalDateTime(parsedDate.date, "12:00", timezone).ok) {
    return { kind: "clarify", reason: "invalid-date", title, date: parsedDate.date, ...(parsedTime ? { time: parsedTime.time } : {}), ...reminderData };
  }
  if (parsedDate.date < today) {
    const suggestedDate = nextFutureOccurrence(parsedDate.date, nowMs, timezone);
    return {
      kind: "clarify",
      reason: "past-date",
      title,
      date: parsedDate.date,
      ...(parsedTime ? { time: parsedTime.time } : {}),
      ...(suggestedDate ? { suggestedDate } : {}),
      ...reminderData,
    };
  }
  if (!parsedTime) return { kind: "clarify", reason: "missing-time", title, date: parsedDate.date, ...reminderData };
  const resolved = resolveLocalDateTime(parsedDate.date, parsedTime.time, timezone);
  if (!resolved.ok || resolved.epochMs <= nowMs + 10_000) {
    return { kind: "clarify", reason: "invalid-time", title, date: parsedDate.date, ...reminderData };
  }
  return { kind: "ready", dueAtMs: resolved.epochMs, title, ...reminderData };
}

function reminderTitle(text: string, source: "explicit" | "suggestion", dateMatch: string | undefined, timeMatch: string | undefined, durationMatch: string | undefined): string {
  let title = text;
  title = title.replace(explicitReminderPattern, "");
  title = title.replace(/\b(?:rappels?|reminders?)\b/gi, " ");
  title = title.replace(/^\s*(?:(?:mets?|ajoute|programme|cr[eé]e|set|add|create)\s+)?(?:un|une|le|la|a|the)?\s*/i, "");
  if (source === "suggestion") title = title.replace(commitmentPattern, "");
  for (const match of [dateMatch, timeMatch, durationMatch]) {
    if (match) title = title.replace(match, " ");
  }
  title = title
    .replace(/\b(?:demain|tomorrow|mañana|manana|aujourd['’]hui|today|après[-\s]demain|apres[-\s]demain|day\s+after\s+tomorrow)\b/gi, " ")
    .replace(/\b(?:à|a|at)\s*$/i, " ")
    .replace(/^\s*(?:pour|de|d['’]|to|that)\s*/i, "")
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return title.slice(0, MAX_TITLE_LENGTH);
}

export function parseConversationReminder(
  text: string,
  nowMs: number,
  timezone: string,
  mode: "explicit" | "suggestion",
): ConversationReminderParse {
  const source = explicitReminderPattern.test(text)
    ? "explicit"
    : mode === "explicit" && naturalReminderRequestPattern.test(text)
      ? "explicit"
    : mode === "suggestion" && commitmentPattern.test(text)
      ? "suggestion"
      : null;
  if (!source) return { kind: "none" };

  const currentDate = localDateAt(nowMs, timezone);
  if (!currentDate) return source === "explicit" ? { kind: "clarify", reason: "invalid-time" } : { kind: "none" };
  const duration = explicitDuration(text, nowMs);
  let dueAtMs: number;
  let dateMatch: string | undefined;
  let timeMatch: string | undefined;
  if (duration) {
    dueAtMs = duration.dueAtMs;
  } else {
    const date = requestedDate(text, currentDate);
    const time = requestedTime(text);
    if (!date || !time) {
      if (source !== "explicit") return { kind: "none" };
      return {
        kind: "clarify",
        reason: !date && !time ? "date-time" : !date ? "date" : "time",
      };
    }
    dateMatch = date.match;
    timeMatch = time.match;
    const resolved = resolveLocalDateTime(date.date, time.time, timezone);
    if (!resolved.ok) {
      return source === "explicit" ? { kind: "clarify", reason: "invalid-time" } : { kind: "none" };
    }
    dueAtMs = resolved.epochMs;
  }
  if (!Number.isFinite(dueAtMs) || dueAtMs <= nowMs + 10_000) {
    return source === "explicit" ? { kind: "clarify", reason: "invalid-time" } : { kind: "none" };
  }
  const title = reminderTitle(text, source, dateMatch, timeMatch, duration?.match);
  if (title.length < 2) return source === "explicit" ? { kind: "clarify", reason: "title" } : { kind: "none" };
  return { kind: "ready", source, dueAtMs, title };
}

const reminderManagementStopWords = new Set([
  "annule", "annuler", "supprime", "supprimer", "stoppe", "arrete", "retire", "decale", "decaler",
  "reporte", "repousser", "repousse", "deplace", "deplacer", "change", "changer", "modifie", "modifier",
  "rappel", "rappels", "rappelle", "reminder", "reminders", "remind", "timer", "minuteur",
  "mon", "ma", "mes", "moi", "le", "la", "les", "l", "un", "une", "de", "du", "des", "d",
  "a", "au", "aux", "pour", "dans", "demain", "today", "tomorrow", "aujourdhui", "celui", "celle",
  "ce", "cet", "cette", "ça", "cela", "the", "my", "me", "it", "this", "that", "to", "for", "of", "from",
  "cancel", "cancellation", "delete", "remove", "move", "postpone", "reschedule", "delay", "later",
  "snooze", "snoozed", "reporter", "reporte", "repousser", "repousse", "repoussez",
]);

function requestedSnoozeDuration(text: string): number | null {
  const introduced = /\b(?:for|by|pendant|pour|de)\s+(\d{1,4})\s*(seconds?|secondes?|secs?|s|minutes?|mins?|m|hours?|heures?|hrs?|h|days?|jours?|d)\b/i.exec(text);
  const match = introduced
    ?? (!requestedTime(text)
      ? /\b(\d{1,4})\s*(seconds?|secondes?|secs?|s|minutes?|mins?|m|hours?|heures?|hrs?|h|days?|jours?|d)\b/i.exec(text)
      : null);
  if (!match) return null;
  const unit = match[2]!.toLowerCase();
  const suffix = /^(?:s|sec|secs|second|seconds|seconde|secondes)$/.test(unit) ? "s"
    : /^(?:m|min|mins|minute|minutes)$/.test(unit) ? "m"
      : /^(?:h|hr|hrs|hour|hours|heure|heures)$/.test(unit) ? "h" : "d";
  return parseDurationMs(`${match[1]}${suffix}`);
}

function normalizedReminderWords(value: string): string[] {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

function reminderManagementTitleTerms(
  text: string,
  matches: Array<string | undefined>,
): string[] {
  let cleaned = text.replace(/<@!?\d+>/g, " ");
  for (const match of matches) {
    if (match) cleaned = cleaned.replace(match, " ");
  }
  return normalizedReminderWords(cleaned)
    .filter(word => word.length > 2 && !reminderManagementStopWords.has(word));
}

const agendaManagementStopWords = new Set([
  ...reminderManagementStopWords,
  "evenement", "evenements", "event", "events", "rendez", "vous", "appointment", "appointments",
  "meeting", "meetings", "agenda", "calendar", "calendrier", "change", "changed", "edit", "edited",
  "update", "updated", "rename", "renommer", "renomme", "booked", "book",
  "en", "as", "demain", "aujourdhui", "today", "tomorrow", "monday", "tuesday", "wednesday", "thursday",
  "friday", "saturday", "sunday", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche",
]);

export function parseConversationAgendaManagement(
  text: string,
  nowMs: number,
  timezone: string,
  recentEventId?: string,
): ConversationAgendaManagementParse {
  const intentText = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const deleting = /\b(?:supprime(?:r)?|efface(?:r)?|retire(?:r)?|annule(?:r)?|delete|remove|cancel)\b/i.test(intentText);
  const editing = /\b(?:modifie(?:r)?|change(?:r)?|deplace(?:r)?|decale(?:r)?|reporte(?:r)?|renomme(?:r)?|move|reschedule|edit|update|rename)\b/i.test(intentText);
  if (!deleting && !editing) return { kind: "none" };
  const action = deleting ? "delete" : "edit";
  const explicitId = /\b([a-f\d]{6})\b/i.exec(intentText)?.[1]?.toUpperCase();
  const hasAgendaTarget = /\b(?:evenement|event|rendez[-\s]?vous|appointment|meeting|agenda|calendar|calendrier)\b/i.test(intentText);
  const pronounTarget = /(?:-(?:le|la|les)\b|\b(?:le|la|les|lui|ca|cela|it|this|that)\b)/i.test(intentText);
  const eventId = explicitId ?? (recentEventId && pronounTarget ? recentEventId : undefined);
  if (!hasAgendaTarget && !eventId) return { kind: "none" };

  const today = localDateAt(nowMs, timezone);
  const dates = today ? requestedDateMatches(text, today) : [];
  const time = requestedTime(text);
  const duration = explicitDuration(text, nowMs);
  const replacement = /\b(?:renomme(?:r)?|rename)\b[\s\S]*?\b(?:en|to|as)\s+(.+)$/i.exec(text)
    ?? /\b(?:titre|title)\b[\s\S]*?\b(?:en|to|as)\s+(.+)$/i.exec(text);
  const newTitle = replacement?.[1]?.replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "").replace(/\s+/g, " ");
  const targetText = replacement?.index !== undefined
    ? text.slice(0, replacement.index + replacement[0].lastIndexOf(replacement[1]!))
    : text;
  const cleaned = reminderManagementTitleTerms(targetText, [
    explicitId,
    ...dates.map(date => date.match),
    time?.match,
    duration?.match,
  ]).filter(word => !agendaManagementStopWords.has(word));
  if (action === "delete") {
    return { kind: "ready", action, ...(eventId ? { eventId } : {}), targetTerms: cleaned };
  }
  if (newTitle) {
    if (!today) return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
    if (dates.length !== 0 || time) {
      if (!dates.length) return { kind: "clarify", action, reason: "date", requestText: text, ...(eventId ? { eventId } : {}) };
      if (!time) return { kind: "clarify", action, reason: "time", requestText: text, ...(eventId ? { eventId } : {}) };
      const resolved = resolveLocalDateTime(dates.at(-1)!.date, time.time, timezone);
      if (!resolved.ok || resolved.epochMs <= nowMs + 10_000) {
        return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
      }
      return {
        kind: "ready",
        action,
        ...(eventId ? { eventId } : {}),
        targetTerms: cleaned,
        dueAtMs: resolved.epochMs,
        newTitle,
      };
    }
    return {
      kind: "ready",
      action,
      ...(eventId ? { eventId } : {}),
      targetTerms: cleaned,
      newTitle,
    };
  }
  if (!today) return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
  if (!dates.length && !time) {
    return { kind: "clarify", action, reason: "date-time", requestText: text, ...(eventId ? { eventId } : {}) };
  }
  if (!dates.length) return { kind: "clarify", action, reason: "date", requestText: text, ...(eventId ? { eventId } : {}) };
  if (!time) return { kind: "clarify", action, reason: "time", requestText: text, ...(eventId ? { eventId } : {}) };
  const selectedDate = dates.at(-1)!.date;
  const resolved = resolveLocalDateTime(selectedDate, time.time, timezone);
  if (!resolved.ok || resolved.epochMs <= nowMs + 10_000) {
    return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
  }
  return { kind: "ready", action, ...(eventId ? { eventId } : {}), targetTerms: cleaned, dueAtMs: resolved.epochMs };
}

export function parseConversationReminderManagement(
  text: string,
  nowMs: number,
  timezone: string,
  recentEventId?: string,
): ConversationReminderManagementParse {
  const cancel = /\b(?:annule(?:r)?|supprime(?:r)?|stoppe(?:r)?|arrête(?:r)?|retire(?:r)?|cancel|delete|remove|stop)\b/i.test(text);
  const reschedule = /\b(?:décale(?:r)?|reporte(?:r)?|repousse(?:r)?|déplace(?:r)?|change(?:r)?|modifie(?:r)?|retarde(?:r)?|move|postpone|reschedule)\b/i.test(text);
  const snoozeDurationMs = requestedSnoozeDuration(text);
  const explicitSnooze = /\b(?:snooze|snooz(?:e|ed|ing))\b/i.test(text)
    || (snoozeDurationMs !== null && /\b(?:reporte(?:r)?|repousse(?:r)?|décale(?:r)?|déplace(?:r)?|retarde(?:r)?|postpone(?:d)?|delay(?:ed)?|move)\b|push\s+back/i.test(text));
  const action = explicitSnooze
    ? "snooze"
    : reschedule ? "reschedule" : cancel ? "cancel" : null;
  if (!action) return { kind: "none" };

  const explicitId = /\b([a-f\d]{6})\b/i.exec(text)?.[1]?.toUpperCase();
  const targetMarker = /\b(?:rappels?|reminders?|minuteur|timer|celui|celle)\b/i.test(text);
  const pronounTarget = /(?:-(?:le|la|les)\b|\b(?:le|la|les|lui|ça|cela|it|this|that)\b)/i.test(text);
  const eventId = explicitId ?? (recentEventId && pronounTarget ? recentEventId : undefined);
  if (!targetMarker && !eventId) {
    return pronounTarget
      ? { kind: "clarify", action, reason: "target", requestText: text }
      : { kind: "none" };
  }

  const today = localDateAt(nowMs, timezone);
  const dates = today ? requestedDateMatches(text, today) : [];
  const firstDate = dates[0] ?? null;
  const lastDate = dates.at(-1) ?? null;
  const time = requestedTime(text);
  const duration = explicitDuration(text, nowMs);
  const titleTerms = reminderManagementTitleTerms(text, [
    explicitId,
    ...dates.map(date => date.match),
    time?.match,
    duration?.match,
    ...[...text.matchAll(/\b(?:for|by|pendant|pour|de)\s+\d{1,4}\s*(?:seconds?|secondes?|secs?|s|minutes?|mins?|m|hours?|heures?|hrs?|h|days?|jours?|d)\b|\b\d{1,4}\s*(?:seconds?|secondes?|secs?|s|minutes?|mins?|m|hours?|heures?|hrs?|h|days?|jours?|d)\b/gi)].map(match => match[0]),
  ]);

  if (action === "cancel") {
    return {
      kind: "ready",
      action,
      ...(eventId ? { eventId } : {}),
      ...(firstDate ? { targetDate: firstDate.date } : {}),
      titleTerms,
    };
  }

  if (action === "snooze") {
    if (snoozeDurationMs === null) {
      return { kind: "clarify", action, reason: "interval", requestText: text, ...(eventId ? { eventId } : {}) };
    }
    return {
      kind: "ready",
      action,
      ...(eventId ? { eventId } : {}),
      ...(firstDate ? { targetDate: firstDate.date } : {}),
      titleTerms,
      durationMs: snoozeDurationMs,
    };
  }

  if (!today) return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
  if (!duration && !time) {
    return { kind: "clarify", action, reason: "time", requestText: text, ...(eventId ? { eventId } : {}) };
  }
  let dueAtMs: number;
  if (duration) {
    dueAtMs = duration.dueAtMs;
  } else {
    let dateToUse = lastDate?.date ?? today;
    if (!resolveLocalDateTime(dateToUse, "12:00", timezone).ok) {
      return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
    }
    let resolved = resolveLocalDateTime(dateToUse, time!.time, timezone);
    if (!resolved.ok) return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
    if (!lastDate && resolved.epochMs <= nowMs + 10_000) {
      dateToUse = addCalendarDays(dateToUse, 1);
      resolved = resolveLocalDateTime(dateToUse, time!.time, timezone);
    }
    if (!resolved.ok || resolved.epochMs <= nowMs + 10_000) {
      return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
    }
    dueAtMs = resolved.epochMs;
  }
  if (dueAtMs <= nowMs + 10_000) {
    return { kind: "clarify", action, reason: "invalid-time", requestText: text, ...(eventId ? { eventId } : {}) };
  }
  return {
    kind: "ready",
    action,
    ...(eventId ? { eventId } : {}),
    ...(firstDate && dates.length > 1 ? { targetDate: firstDate.date } : {}),
    ...(firstDate && dates.length === 1 && /\b(?:rappel|reminder|celui|celle)\b[\s\S]{0,60}\b(?:de|du|des|d['’]|of)\s*$/i.test(text.slice(0, firstDate.index))
      ? { targetDate: firstDate.date }
      : {}),
    titleTerms,
    dueAtMs,
  };
}

function reminderManagementClarification(
  reason: "target" | "time" | "interval" | "invalid-time",
  language: UserLang,
): string {
  if (language === "fr") {
    if (reason === "invalid-time") return "Je n’arrive pas à interpréter cette heure. Donne-moi une date et une heure futures, par exemple « demain à 16h ».";
    if (reason === "interval") return "De combien de temps veux-tu reporter le rappel ? Par exemple : « de 10 minutes » ou « d’une heure ».";
    return reason === "time"
      ? "À quelle date et à quelle heure déplacer le rappel ? Par exemple : « décale le rappel du dentiste à demain 16h »."
      : "Je ne peux pas identifier le rappel. Précise son titre ou son ID, ou utilise `!agenda list`.";
  }
  if (reason === "invalid-time") return "I couldn't interpret that time. Give me a future date and time, such as “tomorrow at 4pm”.";
  if (reason === "interval") return "How long should I snooze the reminder? For example: “for 10 minutes” or “for an hour”.";
  return reason === "time"
    ? "What date and time should I move the reminder to? For example: “move my dentist reminder to tomorrow at 4pm”."
    : "I can't identify the reminder. Specify its title or ID, or use `!agenda list`.";
}

export function buildReminderCancelRow(
  eventId: string,
  language: UserLang,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`private_agenda_cancel:${eventId}`)
      .setLabel(language === "fr" ? "Annuler ce rappel" : "Cancel this reminder")
      .setStyle(ButtonStyle.Danger),
  );
}

export function buildAgendaCreationControlsRow(
  eventId: string,
  language: UserLang,
): ActionRowBuilder<ButtonBuilder> {
  const french = language === "fr";
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`private_agenda_undo:${eventId}`)
      .setLabel(french ? "Annuler l’ajout" : "Undo addition")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`private_agenda_cancel:${eventId}`)
      .setLabel(french ? "Désactiver le rappel" : "Disable reminder")
      .setStyle(ButtonStyle.Secondary),
  );
}

function french(language: UserLang): boolean {
  return language === "fr";
}

function agendaManagementClarification(
  reason: Extract<ConversationAgendaManagementParse, { kind: "clarify" }>["reason"],
  action: "edit" | "delete",
  language: UserLang,
): string {
  if (language === "fr") {
    if (reason === "target") return "Je ne peux pas choisir entre ces événements. Réponds avec l’ID de celui que tu veux gérer.";
    if (reason === "date-time") return "À quelle date et à quelle heure veux-tu déplacer cet événement ?";
    if (reason === "date") return "À quelle date veux-tu déplacer cet événement ?";
    if (reason === "time") return "À quelle heure veux-tu déplacer cet événement ?";
    return "Je n’arrive pas à interpréter cette date ou cette heure. Donne une date et une heure futures.";
  }
  if (reason === "target") return "I can't choose between these events. Reply with the ID of the one you want to manage.";
  if (reason === "date-time") return "What date and time should I move this event to?";
  if (reason === "date") return "What date should I move this event to?";
  if (reason === "time") return "What time should I move this event to?";
  return "I couldn't interpret that date or time. Give me a future date and time.";
}

async function handleConversationAgendaManagement(
  message: Message,
  request: Extract<ConversationAgendaManagementParse, { kind: "ready" | "clarify" }>,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<void> {
  const isFrench = french(language);
  let privateStatus: Message | null = null;
  if (message.guildId) {
    try {
      privateStatus = await message.author.send({
        content: isFrench ? "⏳ Je vérifie ton agenda privé…" : "⏳ Checking your private agenda…",
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.debug({ userId: message.author.id, error }, "Could not open a private channel to manage an agenda event");
      await message.reply({
        content: isFrench ? "Je ne peux pas t’envoyer de MP. Aucun événement n’a été modifié." : "I can't DM you. No event was changed.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
  }

  const reply = async (
    content: string,
    pendingRequestText?: string,
    components: ActionRowBuilder<ButtonBuilder>[] = [],
  ) => {
    let responseMessage: Message | null = null;
    if (privateStatus) {
      responseMessage = await privateStatus.edit({ content, components, allowedMentions: { parse: [] } }).catch(() => null);
      if (!responseMessage) {
        responseMessage = await message.author.send({ content, components, allowedMentions: { parse: [] } }).catch(() => null);
      }
      await message.reply({
        content: responseMessage
          ? (isFrench ? "📩 Je t’ai répondu en privé." : "📩 I replied privately.")
          : (isFrench ? "🔒 Je n’ai pas pu envoyer le résultat en privé." : "🔒 I couldn't send the result privately."),
        allowedMentions: { parse: [] },
      }).catch(() => null);
    } else {
      responseMessage = await message.reply({ content, components, allowedMentions: { parse: [] } }).catch(() => null);
    }
    if (pendingRequestText && responseMessage) {
      const now = Date.now();
      for (const [id, pending] of pendingAgendaManagementClarifications) {
        if (pending.expiresAt <= now) pendingAgendaManagementClarifications.delete(id);
      }
      while (pendingAgendaManagementClarifications.size >= 100) {
        const oldest = pendingAgendaManagementClarifications.keys().next().value;
        if (!oldest) break;
        pendingAgendaManagementClarifications.delete(oldest);
      }
      pendingAgendaManagementClarifications.set(responseMessage.id, {
        requesterId: message.author.id,
        channelId: responseMessage.channelId,
        requestText: pendingRequestText,
        expiresAt: now + AGENDA_CLARIFICATION_TTL_MS,
      });
    }
  };

  if (request.kind === "clarify") {
    await reply(agendaManagementClarification(request.reason, request.action, language), request.requestText);
    return;
  }

  try {
    const agenda = await listConversationAgendaEvents(message.author.id, dependencies);
    const terms = new Set(request.targetTerms);
    const matching = agenda.events
      .filter(event => {
        if (request.eventId && event.id !== request.eventId) return false;
        const titleWords = new Set(normalizedReminderWords(event.title));
        return [...terms].every(term => titleWords.has(term));
      })
      .sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt));

    if (!matching.length) {
      await reply(isFrench
        ? "📭 Je ne trouve pas cet événement dans ton agenda privé. Vérifie son titre ou son ID avec `!agenda list`."
        : "📭 I couldn't find that event in your private agenda. Check its title or ID with `!agenda list`.");
      return;
    }
    if (matching.length > 1) {
      const lines = matching.slice(0, 10).map(event =>
        `• \`${event.id}\` · ${event.title} · ${formatAgendaTime(Date.parse(event.startsAt), agenda.timezone, isFrench)}`,
      );
      const remaining = matching.length > 10
        ? `\n${isFrench ? `… et ${matching.length - 10} autre(s)` : `… and ${matching.length - 10} more`}`
        : "";
      await reply(
        `${agendaManagementClarification("target", request.action, language)}\n\n${lines.join("\n")}${remaining}`,
        message.content,
      );
      return;
    }

    const event = matching[0]!;
    if (request.action === "delete") {
      const confirmation = await requestPrivateAgendaDeletionConfirmation(
        message.author.id,
        event.id,
        "delete",
        isFrench,
        dependencies,
      );
      await reply(confirmation.content, undefined, confirmation.components);
      return;
    }

    const local = localDateTimeAt(request.dueAtMs ?? Date.parse(event.startsAt), agenda.timezone);
    if (!local) {
      await reply(isFrench
        ? "❌ Je ne peux pas interpréter cette heure dans le fuseau de ton agenda."
        : "❌ I can't interpret that time in your agenda's time zone.");
      return;
    }
    const result = await editPrivateAgendaEvent(
      message.author.id,
      event.id,
      local.date,
      local.time,
      [request.newTitle ?? event.title],
      isFrench,
      dependencies,
    );
    await reply(result);
  } catch (error) {
    logger.error({ userId: message.author.id, error }, "Could not manage a private conversation agenda event");
    await reply(isFrench
      ? "🔒 Je n’ai pas pu modifier ton agenda. Le stockage est indisponible et aucun succès n’a été enregistré."
      : "🔒 I couldn't update your agenda. Storage is unavailable and no change was confirmed.");
  }
}

function reminderClarification(language: UserLang, reason: "date-time" | "date" | "time" | "title" | "invalid-time"): string {
  if (french(language)) {
    if (reason === "title") return "Que dois-je te rappeler ? Ajoute le sujet du rappel.";
    if (reason === "invalid-time") return "Je n’arrive pas à interpréter cette date ou cette heure. Donne-moi une date et une heure précises, par exemple « demain à 15h ».";
    if (reason === "date") return "À quelle date veux-tu ce rappel ? Je ne vais pas supposer que tu parles d’aujourd’hui ou de demain.";
    if (reason === "time") return "À quelle heure veux-tu ce rappel ? Réponds par exemple « à 15h ».";
    return "Il me manque la date ou l’heure. Précise les deux, par exemple « rappelle-moi demain à 15h d’appeler le dentiste ».";
  }
  if (reason === "title") return "What should I remind you about? Add the reminder subject.";
  if (reason === "invalid-time") return "I couldn't interpret that date or time. Give me a clear date and time, such as “tomorrow at 3pm”.";
  if (reason === "date") return "What date should I use? I won't assume you mean today or tomorrow.";
  if (reason === "time") return "What time should I use? For example, reply “at 3pm”.";
  return "I need a date and time, for example “remind me tomorrow at 3pm to call the dentist”.";
}

async function askReminderClarification(
  message: Message,
  requestText: string,
  reason: "date-time" | "date" | "time" | "title" | "invalid-time",
  language: UserLang,
): Promise<void> {
  const now = Date.now();
  for (const [id, pending] of pendingReminderClarifications) {
    if (pending.expiresAt <= now) pendingReminderClarifications.delete(id);
  }
  while (pendingReminderClarifications.size >= 100) {
    const oldest = pendingReminderClarifications.keys().next().value;
    if (!oldest) break;
    pendingReminderClarifications.delete(oldest);
  }
  try {
    const prompt = await message.reply({
      content: reminderClarification(language, reason),
      allowedMentions: { parse: [] },
    });
    pendingReminderClarifications.set(prompt.id, {
      requesterId: message.author.id,
      channelId: prompt.channelId,
      requestText,
      expiresAt: now + AGENDA_CLARIFICATION_TTL_MS,
    });
  } catch (error) {
    logger.debug({ userId: message.author.id, error }, "Could not send a private reminder clarification");
  }
}

export async function handlePendingConversationReminderClarification(
  message: Message,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<boolean> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return false;
  const pending = pendingReminderClarifications.get(referenceId);
  if (!pending) return false;
  if (pending.expiresAt <= Date.now()) {
    pendingReminderClarifications.delete(referenceId);
    await message.reply({
      content: french(language) ? "Cette précision a expiré. Renvoie ta demande complète pour créer le rappel." : "That clarification expired. Send the full request again to create the reminder.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (message.author.id !== pending.requesterId || message.channelId !== pending.channelId) {
    await message.reply({
      content: french(language) ? "Cette précision appartient à la personne qui a demandé le rappel." : "Only the person who requested the reminder can answer this clarification.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  pendingReminderClarifications.delete(referenceId);
  const answer = message.content.replace(/<@!?\d+>/g, " ").trim();
  await handleExplicitConversationReminder(message, `${pending.requestText} ${answer}`, language, dependencies);
  return true;
}

function agendaDateLabel(date: string, language: UserLang): string {
  const [year, month, day] = date.split("-");
  return language === "fr" ? `${day}/${month}/${year}` : `${year}-${month}-${day}`;
}

function agendaClarification(
  reason: NonNullable<Extract<ConversationAgendaEventParse, { kind: "clarify" }>["reason"]>,
  date: string | null,
  suggestedDate: string | undefined,
  knownTime: string | undefined,
  language: UserLang,
): string {
  const isFrench = french(language);
  if (reason === "past-date") {
    if (isFrench && date && suggestedDate) return `La date du ${agendaDateLabel(date, language)} est déjà passée. Tu voulais dire le ${agendaDateLabel(suggestedDate, language)} ? Réponds à ce message avec « oui, à 15h » ou indique la bonne date et l’heure.`;
    if (!isFrench && date && suggestedDate) return `${agendaDateLabel(date, language)} is in the past. Did you mean ${agendaDateLabel(suggestedDate, language)}? Reply to this message with “yes, at 3pm” or give me the correct date and time.`;
    return isFrench ? "Cette date est déjà passée. Quelle date future voulais-tu inscrire ?" : "That date has passed. Which future date should I add?";
  }
  if (reason === "missing-time" && date) {
    return isFrench
      ? `À quelle heure ajouter cet événement du ${agendaDateLabel(date, language)} ? Réponds à ce message, par exemple « à 15h ».`
      : `What time should I add this event on ${agendaDateLabel(date, language)}? Reply to this message, for example “at 3pm”.`;
  }
  if (reason === "missing-date") {
    if (knownTime) {
      return isFrench
        ? `Quelle date dois-je ajouter à ton agenda ? Je garde l’heure déjà indiquée : **${knownTime}**.`
        : `What date should I add to your agenda? I'll keep the time you gave: **${knownTime}**.`;
    }
    return isFrench
      ? "Quelle date et quelle heure dois-je ajouter à ton agenda ? Réponds par exemple « 12/02/2027 à 15h »."
      : "What date and time should I add to your agenda? Reply with something like “2027-02-12 at 3pm”.";
  }
  if (reason === "invalid-date") {
    return isFrench ? "Cette date ne semble pas valide. Quelle date voulais-tu inscrire ?" : "That date doesn't look valid. Which date should I add?";
  }
  if (reason === "title") {
    return isFrench ? "Quel événement veux-tu inscrire dans ton agenda ?" : "What event should I add to your agenda?";
  }
  return isFrench
    ? "Je n’arrive pas à interpréter cette date ou cette heure. Réponds avec une date et une heure futures, par exemple « 12/02/2027 à 15h »."
    : "I couldn't interpret that date or time. Reply with a future date and time, such as “2027-02-12 at 3pm”.";
}

function pruneAgendaClarifications(nowMs: number): void {
  for (const [id, pending] of pendingAgendaClarifications) {
    if (pending.expiresAt <= nowMs) pendingAgendaClarifications.delete(id);
  }
  while (pendingAgendaClarifications.size >= 100) {
    const oldest = pendingAgendaClarifications.keys().next().value;
    if (!oldest) break;
    pendingAgendaClarifications.delete(oldest);
  }
}

async function askAgendaClarification(
  message: Message,
  pending: PendingAgendaClarification,
  reason: Extract<ConversationAgendaEventParse, { kind: "clarify" }>["reason"],
  suggestedDate: string | undefined,
  language: UserLang,
): Promise<void> {
  pruneAgendaClarifications(Date.now());
  pending.expiresAt = Date.now() + AGENDA_CLARIFICATION_TTL_MS;
  try {
    const prompt = await message.reply({
      content: agendaClarification(reason, pending.date, suggestedDate, pending.time, language),
      allowedMentions: { parse: [] },
    });
    pendingAgendaClarifications.set(prompt.id, pending);
  } catch (error) {
    logger.debug({ userId: message.author.id, error }, "Could not send agenda clarification");
  }
}

async function saveConversationAgendaEvent(
  message: Message,
  dueAtMs: number,
  title: string,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
  reminderOffsetsMs?: number[],
): Promise<void> {
  const isFrench = french(language);
  let privateStatus: Message;
  if (message.guildId) {
    try {
      privateStatus = await message.author.send({
        content: isFrench ? "⏳ J’ajoute l’événement à ton agenda privé…" : "⏳ Adding the event to your private agenda…",
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.debug({ userId: message.author.id, error }, "Could not open a private channel for an agenda event");
      await message.reply({
        content: isFrench ? "Je ne peux pas t’envoyer de MP. L’événement n’a pas été ajouté." : "I can't DM you. The event was not added.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
  } else {
    privateStatus = message;
  }

  const result = await createConversationAgendaEvent(message.author.id, dueAtMs, title, isFrench, dependencies, reminderOffsetsMs);
  if (result.ok) rememberRecentReminder(message, result.eventId);
  if (message.guildId) {
    await privateStatus.edit({
      content: result.ok ? result.confirmation : result.message,
      components: result.ok ? [buildAgendaCreationControlsRow(result.eventId, language)] : [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    await message.reply({
      content: isFrench ? "📩 La confirmation de l’événement a été envoyée en privé." : "📩 I sent the event confirmation privately.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
  } else {
    await privateStatus.reply({
      content: result.ok ? result.confirmation : result.message,
      components: result.ok ? [buildAgendaCreationControlsRow(result.eventId, language)] : [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
}

export async function handlePendingConversationAgendaClarification(
  message: Message,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<boolean> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return false;
  const pending = pendingAgendaClarifications.get(referenceId);
  if (!pending) return false;
  const nowMs = Date.now();
  if (pending.expiresAt <= nowMs) {
    pendingAgendaClarifications.delete(referenceId);
    await message.reply({
      content: french(language) ? "Cette précision a expiré. Fais une nouvelle demande pour ajouter l’événement." : "That clarification expired. Make a new request to add the event.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (message.author.id !== pending.requesterId || message.channelId !== pending.channelId) {
    await message.reply({
      content: french(language) ? "Cette précision appartient à la personne qui a demandé l’événement." : "Only the person who requested the event can answer this clarification.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  pendingAgendaClarifications.delete(referenceId);

  const timezone = await getPrivateAgendaTimezone(message.author.id, dependencies).catch(() => "Europe/Paris");
  const today = localDateAt(nowMs, timezone);
  if (!today) return true;
  const answer = message.content.replace(/<@!?\d+>/g, " ").trim();
  const parsedDate = requestedDate(answer, today);
  const parsedTime = requestedTime(answer);
  let date = pending.date;
  if (pending.dateNeedsConfirmation) {
    const affirmative = /^\s*(?:oui|yes|exactement|exactly|c['’]est ça|c['’]est ca)\b/i.test(answer);
    if (affirmative && pending.suggestedDate) {
      date = pending.suggestedDate;
    } else if (parsedDate) {
      date = parsedDate.date;
    } else {
      const yearOnly = /\b(20\d{2})\b/.exec(answer);
      if (yearOnly && pending.suggestedDate) {
        date = `${yearOnly[1]}${pending.suggestedDate.slice(4)}`;
      } else {
        const reason = pending.date ? "past-date" : "missing-date";
        await askAgendaClarification(message, pending, reason, pending.suggestedDate, language);
        return true;
      }
    }
    pending.dateNeedsConfirmation = false;
    pending.date = date;
  } else if (parsedDate) {
    date = parsedDate.date;
    pending.date = date;
  }

  if (pending.title.length < 2) {
    const titleFromAnswer = cleanAgendaEventTitle(answer, parsedDate?.match, parsedTime?.match);
    if (titleFromAnswer.length >= 2) pending.title = titleFromAnswer;
  }
  if (!date) {
    await askAgendaClarification(message, pending, "missing-date", undefined, language);
    return true;
  }
  if (!resolveLocalDateTime(date, "12:00", timezone).ok) {
    pending.date = null;
    await askAgendaClarification(message, pending, "invalid-date", undefined, language);
    return true;
  }
  if (date < today) {
    const suggestedDate = nextFutureOccurrence(date, nowMs, timezone) ?? undefined;
    pending.date = date;
    pending.suggestedDate = suggestedDate;
    pending.dateNeedsConfirmation = true;
    await askAgendaClarification(message, pending, "past-date", suggestedDate, language);
    return true;
  }

  const time = parsedTime?.time ?? pending.time;
  if (!time) {
    pending.date = date;
    await askAgendaClarification(message, pending, "missing-time", undefined, language);
    return true;
  }
  if (pending.title.length < 2) {
    await askAgendaClarification(message, pending, "title", undefined, language);
    return true;
  }
  const resolved = resolveLocalDateTime(date, time, timezone);
  if (!resolved.ok || resolved.epochMs <= nowMs + 10_000) {
    pending.date = date;
    pending.time = undefined;
    await askAgendaClarification(message, pending, "invalid-time", undefined, language);
    return true;
  }
  await saveConversationAgendaEvent(message, resolved.epochMs, pending.title, language, dependencies, pending.reminderOffsetsMs);
  return true;
}

async function handleConversationReminderManagement(
  message: Message,
  request: Extract<ConversationReminderManagementParse, { kind: "ready" | "clarify" }>,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<void> {
  const isFrench = french(language);
  let privateStatus: Message | null = null;
  if (message.guildId) {
    try {
      privateStatus = await message.author.send({
        content: isFrench ? "⏳ Je vérifie ton rappel en privé…" : "⏳ Checking your reminder privately…",
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.debug({ userId: message.author.id, error }, "Could not open a private channel to manage a reminder");
      await message.reply({
        content: isFrench
          ? "Je ne peux pas t’envoyer de MP. Aucun rappel n’a été modifié."
          : "I can't DM you. No reminder was changed.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
  }

  const reply = async (content: string, components: ActionRowBuilder<ButtonBuilder>[] = []) => {
    let responseMessage: Message | null = null;
    if (privateStatus) {
      responseMessage = await privateStatus.edit({ content, components, allowedMentions: { parse: [] } }).catch(() => null);
      await message.reply({
        content: isFrench ? "📩 Je t’ai répondu en privé." : "📩 I replied privately.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
    } else {
      responseMessage = await message.reply({ content, components, allowedMentions: { parse: [] } }).catch(() => null);
    }
    if (request.kind === "clarify" && request.reason !== "target" && responseMessage) {
      const now = Date.now();
      for (const [id, pending] of pendingReminderManagementClarifications) {
        if (pending.expiresAt <= now) pendingReminderManagementClarifications.delete(id);
      }
      while (pendingReminderManagementClarifications.size >= 100) {
        const oldest = pendingReminderManagementClarifications.keys().next().value;
        if (!oldest) break;
        pendingReminderManagementClarifications.delete(oldest);
      }
      pendingReminderManagementClarifications.set(responseMessage.id, {
        requesterId: message.author.id,
        channelId: responseMessage.channelId,
        requestText: request.requestText,
        ...(request.eventId ? { eventId: request.eventId } : {}),
        expiresAt: now + AGENDA_CLARIFICATION_TTL_MS,
      });
    }
  };

  if (request.kind === "clarify") {
    await reply(reminderManagementClarification(request.reason, language));
    return;
  }

  try {
    const agenda = await listPendingConversationReminders(message.author.id, dependencies, request.action === "snooze");
    const queryWords = new Set(request.titleTerms);
    let matching = agenda.events
      .filter(event => {
        if (request.eventId && event.id !== request.eventId) return false;
        if (request.targetDate) {
          const reminderTime = event.reminderAt ? Date.parse(event.reminderAt) : Date.parse(event.startsAt);
          if (localDateAt(reminderTime, agenda.timezone) !== request.targetDate) return false;
        }
        if (queryWords.size) {
          const eventWords = new Set(normalizedReminderWords(event.title));
          if (![...queryWords].every(word => eventWords.has(word))) return false;
        }
        return true;
      })
      .sort((left, right) => Date.parse(left.reminderAt ?? left.startsAt) - Date.parse(right.reminderAt ?? right.startsAt));

    if (request.action === "snooze") {
      if (request.eventId) {
        const series = matching.find(event => event.id === request.eventId && event.recurrence);
        if (series) {
          const deliveredOccurrence = agenda.events
            .filter(event => event.seriesId === series.id && event.reminderStatus === "sent")
            .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
          if (deliveredOccurrence) matching = [deliveredOccurrence];
        }
      } else if (!request.targetDate) {
        const delivered = matching.filter(event => event.reminderStatus === "sent");
        if (delivered.length) matching = delivered;
      }
    }

    if (matching.length === 0) {
      await reply(isFrench
        ? "📭 Je ne trouve aucun rappel correspondant en attente dans ton agenda privé. Utilise `!agenda list` pour vérifier."
        : "📭 I couldn't find a matching pending reminder in your private agenda. Use `!agenda list` to check.");
      return;
    }
    if (matching.length > 1) {
      const lines = matching.slice(0, 10).map(event =>
        `• \`${event.id}\` · ${event.title} · ${formatAgendaTime(Date.parse(event.reminderAt ?? event.startsAt), agenda.timezone, isFrench)}`,
      );
      const more = matching.length > 10
        ? `\n${isFrench ? `… et ${matching.length - 10} autre(s)` : `… and ${matching.length - 10} more`}`
        : "";
      await reply(
        `${reminderManagementClarification("target", language)} ${isFrench ? "Répète ta demande avec l’ID voulu." : "Repeat your request with the ID you want."}\n\n${lines.join("\n")}${more}`,
      );
      return;
    }

    const event = matching[0]!;
    if (request.action === "cancel") {
      const confirmation = await requestPrivateAgendaDeletionConfirmation(
        message.author.id,
        event.id,
        "disable_reminder",
        isFrench,
        dependencies,
      );
      await reply(confirmation.content, confirmation.components);
      return;
    }
    const result = request.action === "snooze"
      ? await snoozePrivateAgendaReminder(message.author.id, event.id, request.durationMs!, isFrench, dependencies)
      : await reschedulePrivateAgendaReminder(message.author.id, event.id, request.dueAtMs!, isFrench, dependencies);
    if (result.startsWith("✅")) rememberRecentReminder(message, event.id);
    await reply(result, result.startsWith("✅")
      ? [buildReminderCancelRow(event.id, language)]
      : []);
  } catch (error) {
    logger.error({ userId: message.author.id, error }, "Could not manage a private conversation reminder");
    await reply(isFrench
      ? "🔒 Je n’ai pas pu modifier ton rappel. Rien d’autre n’a changé."
      : "🔒 I couldn't update your reminder. Nothing else was changed.");
  }
}

export async function handlePendingConversationReminderManagement(
  message: Message,
  language: UserLang,
): Promise<boolean> {
  const referenceId = message.reference?.messageId;
  if (!referenceId) return false;
  const agendaPending = pendingAgendaManagementClarifications.get(referenceId);
  if (agendaPending) {
    const now = Date.now();
    if (agendaPending.expiresAt <= now) {
      pendingAgendaManagementClarifications.delete(referenceId);
      await message.reply({
        content: french(language) ? "Cette précision a expiré. Renvoie ta demande complète pour gérer l’événement." : "That clarification expired. Send the full request again to manage the event.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return true;
    }
    if (message.author.id !== agendaPending.requesterId || message.channelId !== agendaPending.channelId) {
      await message.reply({
        content: french(language) ? "Cette précision appartient à la personne qui a demandé la modification." : "Only the person who requested this change can answer the clarification.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return true;
    }
    pendingAgendaManagementClarifications.delete(referenceId);
    const answer = message.content.replace(/<@!?\d+>/g, " ").trim();
    const timezone = await getPrivateAgendaTimezone(message.author.id).catch(() => "Europe/Paris");
    const parsedAgenda = parseConversationAgendaManagement(
      `${agendaPending.requestText} ${answer}`,
      now,
      timezone,
      recentReminderReference(message),
    );
    if (parsedAgenda.kind === "none") {
      await message.reply({
        content: french(language) ? "Je n’ai pas compris ta précision. Renvoie la demande avec le titre ou l’ID de l’événement." : "I couldn't understand that. Send the request again with the event title or ID.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return true;
    }
    await handleConversationAgendaManagement(message, parsedAgenda, language);
    return true;
  }
  const pending = pendingReminderManagementClarifications.get(referenceId);
  if (!pending) return false;
  const now = Date.now();
  if (pending.expiresAt <= now) {
    pendingReminderManagementClarifications.delete(referenceId);
    await message.reply({
      content: french(language) ? "Cette précision a expiré. Renvoie ta demande complète pour modifier le rappel." : "That clarification expired. Send the full request again to change the reminder.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  if (message.author.id !== pending.requesterId || message.channelId !== pending.channelId) {
    await message.reply({
      content: french(language) ? "Cette précision appartient à la personne qui a demandé la modification." : "Only the person who requested the change can answer this clarification.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  pendingReminderManagementClarifications.delete(referenceId);

  const answer = message.content.replace(/<@!?\d+>/g, " ").trim();
  const timezone = await getPrivateAgendaTimezone(message.author.id).catch(() => "Europe/Paris");
  const parsed = parseConversationReminderManagement(
    `${pending.requestText} ${answer}`,
    now,
    timezone,
    pending.eventId ?? recentReminderReference(message),
  );
  if (parsed.kind === "none") {
    await message.reply({
      content: french(language) ? "Je n’ai pas compris l’heure. Renvoie la demande complète avec une date et une heure." : "I couldn't understand the time. Send the full request again with a date and time.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
    return true;
  }
  await handleConversationReminderManagement(message, parsed, language);
  return true;
}

export async function handleExplicitConversationReminder(
  message: Message,
  text: string,
  language: UserLang,
  dependencies?: PrivateAgendaDependencies,
): Promise<boolean> {
  const timezone = await getPrivateAgendaTimezone(message.author.id, dependencies).catch(() => "Europe/Paris");
  const agendaManagement = parseConversationAgendaManagement(
    text,
    Date.now(),
    timezone,
    recentReminderReference(message),
  );
  if (agendaManagement.kind !== "none") {
    await handleConversationAgendaManagement(message, agendaManagement, language, dependencies);
    return true;
  }
  const management = parseConversationReminderManagement(
    text,
    Date.now(),
    timezone,
    recentReminderReference(message),
  );
  if (management.kind !== "none") {
    await handleConversationReminderManagement(message, management, language, dependencies);
    return true;
  }
  const agendaEvent = parseConversationAgendaEvent(text, Date.now(), timezone);
  if (agendaEvent.kind === "ready") {
    await saveConversationAgendaEvent(message, agendaEvent.dueAtMs, agendaEvent.title, language, dependencies, agendaEvent.reminderOffsetsMs);
    return true;
  }
  if (agendaEvent.kind === "clarify") {
    const pending: PendingAgendaClarification = {
      requesterId: message.author.id,
      channelId: message.channelId,
      title: agendaEvent.title,
      date: agendaEvent.date,
      ...(agendaEvent.time ? { time: agendaEvent.time } : {}),
      ...(agendaEvent.reminderOffsetsMs ? { reminderOffsetsMs: agendaEvent.reminderOffsetsMs } : {}),
      ...(agendaEvent.suggestedDate ? { suggestedDate: agendaEvent.suggestedDate } : {}),
      dateNeedsConfirmation: agendaEvent.reason === "past-date",
      expiresAt: Date.now() + AGENDA_CLARIFICATION_TTL_MS,
    };
    await askAgendaClarification(message, pending, agendaEvent.reason, agendaEvent.suggestedDate, language);
    return true;
  }

  const parsed = parseConversationReminder(text, Date.now(), timezone, "explicit");
  if (parsed.kind === "none") return false;
  if (parsed.kind === "clarify") {
    await askReminderClarification(message, text, parsed.reason, language);
    return true;
  }

  const isFrench = french(language);
  let privateStatus: Message;
  if (message.guildId) {
    try {
      privateStatus = await message.author.send({
        content: isFrench ? "⏳ J’enregistre ton rappel privé…" : "⏳ Saving your private reminder…",
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.debug({ userId: message.author.id, error }, "Could not open a private channel for an explicit reminder");
      await message.reply({
        content: isFrench ? "Je ne peux pas t’envoyer de MP. Aucun rappel n’a été enregistré." : "I can't DM you. No reminder was saved.",
        allowedMentions: { parse: [] },
      });
      return true;
    }
  } else {
    privateStatus = message;
  }

  const result = await createConversationReminder(message.author.id, parsed.dueAtMs, parsed.title, isFrench, dependencies);
  if (result.ok) rememberRecentReminder(message, result.eventId);
  if (message.guildId) {
    await privateStatus.edit({
      content: result.ok ? result.confirmation : result.message,
      components: result.ok ? [buildAgendaCreationControlsRow(result.eventId, language)] : [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    await message.reply({
      content: isFrench ? "📩 La confirmation de ton rappel t’a été envoyée en privé." : "📩 I sent your reminder confirmation privately.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
  } else if (result.ok) {
    await privateStatus.reply({
      content: result.confirmation,
      components: [buildAgendaCreationControlsRow(result.eventId, language)],
      allowedMentions: { parse: [] },
    });
  } else {
    await privateStatus.reply({ content: result.message, allowedMentions: { parse: [] } });
  }
  return true;
}

export async function offerConversationReminder(
  message: Message,
  text: string,
  language: UserLang,
): Promise<void> {
  const timezone = await getPrivateAgendaTimezone(message.author.id).catch(() => "Europe/Paris");
  const parsed = parseConversationReminder(text, Date.now(), timezone, "suggestion");
  if (parsed.kind !== "ready" || parsed.source !== "suggestion") return;

  const isFrench = french(language);
  const id = randomUUID();
  const acceptId = `reminder:accept:${id}`;
  const declineId = `reminder:decline:${id}`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(acceptId).setLabel(isFrench ? "Ajouter le rappel" : "Add reminder").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(declineId).setLabel(isFrench ? "Non merci" : "No thanks").setStyle(ButtonStyle.Secondary),
  );

  let proposal: Message;
  try {
    proposal = await message.author.send({
      content: isFrench
        ? `J’ai repéré un engagement dans notre conversation. Veux-tu que je te le rappelle ?\n**${parsed.title}**\n${formatAgendaTime(parsed.dueAtMs, timezone, true)}`
        : `I noticed a commitment in our conversation. Would you like a reminder?\n**${parsed.title}**\n${formatAgendaTime(parsed.dueAtMs, timezone, false)}`,
      components: [row],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.debug({ userId: message.author.id, error }, "Could not send a private reminder suggestion");
    if (message.guildId) {
      await message.reply({
        content: isFrench ? "Je n’ai pas pu t’envoyer une proposition de rappel en privé; rien n’a été enregistré." : "I couldn't send you a reminder suggestion privately; nothing was saved.",
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
    return;
  }

  const collector = proposal.createMessageComponentCollector({
    time: PROPOSAL_TTL_MS,
    max: 1,
    filter: (interaction) => interaction.user.id === message.author.id
      && (interaction.customId === acceptId || interaction.customId === declineId),
  });
  collector.on("collect", async (interaction) => {
    if (interaction.customId === declineId) {
      await interaction.update({
        content: isFrench ? "D’accord, aucun rappel n’a été créé." : "No problem. I didn't create a reminder.",
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return;
    }
    const result = await createConversationReminder(message.author.id, parsed.dueAtMs, parsed.title, isFrench);
    if (result.ok) rememberRecentReminder(message, result.eventId);
    await interaction.update({
      content: result.ok ? result.confirmation : result.message,
      components: result.ok ? [buildAgendaCreationControlsRow(result.eventId, language)] : [],
      allowedMentions: { parse: [] },
    }).catch(() => null);
  });
  collector.on("end", async (collected) => {
    if (collected.size === 0) {
      await proposal.edit({
        content: isFrench ? "Cette proposition a expiré. Aucun rappel n’a été créé." : "This suggestion expired. No reminder was created.",
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => null);
    }
  });
}
