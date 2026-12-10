import { parseDurationMs, resolveLocalDateTime } from "./private-agenda-time.js";
import {
  MAX_TITLE_LENGTH,
  commitmentPattern,
  explicitAgendaEventPattern,
  explicitReminderPattern,
  naturalReminderRequestPattern,
} from "./ai-conversation-reminders-context.js";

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

export function localDateAt(epochMs: number, timezone: string): string | null {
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

export function requestedDate(text: string, today: string): { date: string; match: string } | null {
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

export function requestedTime(text: string): { time: string; match: string } | null {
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

export function cleanAgendaEventTitle(text: string, dateMatch?: string, timeMatch?: string, reminderMatches: string[] = []): string {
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

export function nextFutureOccurrence(date: string, nowMs: number, timezone: string): string | null {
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

export function normalizedReminderWords(value: string): string[] {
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
