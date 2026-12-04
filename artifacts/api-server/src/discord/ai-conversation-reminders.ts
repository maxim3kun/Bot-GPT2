import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Message,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import { createConversationAgendaEvent, createConversationReminder, getPrivateAgendaTimezone } from "./private-agenda.js";
import { formatAgendaTime, parseDurationMs, resolveLocalDateTime } from "./private-agenda-time.js";
import type { UserLang } from "./user-lang-store.js";

const PROPOSAL_TTL_MS = 2 * 60_000;
const AGENDA_CLARIFICATION_TTL_MS = 5 * 60_000;
const MAX_TITLE_LENGTH = 120;
const explicitReminderPattern = /\b(?:rappelle[-\s]+moi|remind\s+me|set\s+(?:me\s+)?(?:a\s+)?reminder|n['’]oublie\s+pas\s+de\s+me\s+rappeler)\b/i;
const explicitAgendaEventPattern = /\b(?:mets?|mette|mettre|ajoute|ajouter|inscris|inscrire|note|noter)\b[\s\S]{0,80}\b(?:dans|sur|à|a)\s+mon\s+agenda\b|\b(?:add|put)\b[\s\S]{0,80}\b(?:in|on|to)\s+my\s+(?:agenda|calendar)\b/i;
const commitmentPattern = /^\s*(?:je\s+dois|il\s+faut\s+que\s+je|je\s+vais\s+devoir|je\s+compte|je\s+ne\s+dois\s+pas\s+oublier|i\s+need\s+to|i\s+have\s+to|i\s+must|i\s+should|i\s+plan\s+to)\b/i;

type PendingAgendaClarification = {
  requesterId: string;
  channelId: string;
  title: string;
  date: string | null;
  time?: string;
  suggestedDate?: string;
  dateNeedsConfirmation: boolean;
  expiresAt: number;
};

const pendingAgendaClarifications = new Map<string, PendingAgendaClarification>();

export type ConversationReminderParse =
  | { kind: "none" }
  | { kind: "clarify"; reason: "date-time" | "title" | "invalid-time" }
  | { kind: "ready"; source: "explicit" | "suggestion"; dueAtMs: number; title: string };

export type ConversationAgendaEventParse =
  | { kind: "none" }
  | { kind: "clarify"; reason: "missing-date" | "missing-time" | "invalid-date" | "invalid-time" | "past-date" | "title"; title: string; date: string | null; time?: string; suggestedDate?: string }
  | { kind: "ready"; dueAtMs: number; title: string };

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

function cleanAgendaEventTitle(text: string, dateMatch?: string, timeMatch?: string): string {
  let title = text.replace(explicitAgendaEventPattern, " ");
  for (const match of [dateMatch, timeMatch]) {
    if (match) title = title.replace(match, " ");
  }
  return title
    .replace(/\b(?:demain|tomorrow|aujourd['’]hui|today)\b/gi, " ")
    .replace(/^\s*(?:pour\s+le|pour|le|for|on)\s+/i, "")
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
  const title = cleanAgendaEventTitle(text, parsedDate?.match, parsedTime?.match);
  if (title.length < 2) return { kind: "clarify", reason: "title", title, date: parsedDate?.date ?? null, ...(parsedTime ? { time: parsedTime.time } : {}) };
  if (!parsedDate) return { kind: "clarify", reason: "missing-date", title, date: null, ...(parsedTime ? { time: parsedTime.time } : {}) };
  if (!resolveLocalDateTime(parsedDate.date, "12:00", timezone).ok) {
    return { kind: "clarify", reason: "invalid-date", title, date: parsedDate.date, ...(parsedTime ? { time: parsedTime.time } : {}) };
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
    };
  }
  if (!parsedTime) return { kind: "clarify", reason: "missing-time", title, date: parsedDate.date };
  const resolved = resolveLocalDateTime(parsedDate.date, parsedTime.time, timezone);
  if (!resolved.ok || resolved.epochMs <= nowMs + 10_000) {
    return { kind: "clarify", reason: "invalid-time", title, date: parsedDate.date };
  }
  return { kind: "ready", dueAtMs: resolved.epochMs, title };
}

function reminderTitle(text: string, source: "explicit" | "suggestion", dateMatch: string | undefined, timeMatch: string | undefined, durationMatch: string | undefined): string {
  let title = text;
  title = title.replace(explicitReminderPattern, "");
  if (source === "suggestion") title = title.replace(commitmentPattern, "");
  for (const match of [dateMatch, timeMatch, durationMatch]) {
    if (match) title = title.replace(match, " ");
  }
  title = title
    .replace(/\b(?:demain|tomorrow|mañana|manana|aujourd['’]hui|today|après[-\s]demain|apres[-\s]demain|day\s+after\s+tomorrow)\b/gi, " ")
    .replace(/\b(?:à|a|at)\s*$/i, " ")
    .replace(/^\s*(?:de|d['’]|to|that)\s*/i, "")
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
      return source === "explicit" ? { kind: "clarify", reason: "date-time" } : { kind: "none" };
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

function french(language: UserLang): boolean {
  return language === "fr";
}

function reminderClarification(language: UserLang, reason: "date-time" | "title" | "invalid-time"): string {
  if (french(language)) {
    if (reason === "title") return "Que dois-je te rappeler ? Ajoute le sujet du rappel.";
    if (reason === "invalid-time") return "Je n’arrive pas à interpréter cette date ou cette heure. Donne-moi une date et une heure précises, par exemple « demain à 15h ».";
    return "Il me manque la date ou l’heure. Précise les deux, par exemple « rappelle-moi demain à 15h d’appeler le dentiste ».";
  }
  if (reason === "title") return "What should I remind you about? Add the reminder subject.";
  if (reason === "invalid-time") return "I couldn't interpret that date or time. Give me a clear date and time, such as “tomorrow at 3pm”.";
  return "I need a date and time, for example “remind me tomorrow at 3pm to call the dentist”.";
}

function agendaDateLabel(date: string, language: UserLang): string {
  const [year, month, day] = date.split("-");
  return language === "fr" ? `${day}/${month}/${year}` : `${year}-${month}-${day}`;
}

function agendaClarification(
  reason: NonNullable<Extract<ConversationAgendaEventParse, { kind: "clarify" }>["reason"]>,
  date: string | null,
  suggestedDate: string | undefined,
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
      content: agendaClarification(reason, pending.date, suggestedDate, language),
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

  const result = await createConversationAgendaEvent(message.author.id, dueAtMs, title, isFrench);
  if (message.guildId) {
    await privateStatus.edit({ content: result.ok ? result.confirmation : result.message, allowedMentions: { parse: [] } }).catch(() => null);
    await message.reply({
      content: isFrench ? "📩 La confirmation de l’événement a été envoyée en privé." : "📩 I sent the event confirmation privately.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
  } else {
    await privateStatus.reply({
      content: result.ok ? result.confirmation : result.message,
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
}

export async function handlePendingConversationAgendaClarification(
  message: Message,
  language: UserLang,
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

  const timezone = await getPrivateAgendaTimezone(message.author.id).catch(() => "Europe/Paris");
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
  await saveConversationAgendaEvent(message, resolved.epochMs, pending.title, language);
  return true;
}

export async function handleExplicitConversationReminder(
  message: Message,
  text: string,
  language: UserLang,
): Promise<boolean> {
  const timezone = await getPrivateAgendaTimezone(message.author.id).catch(() => "Europe/Paris");
  const agendaEvent = parseConversationAgendaEvent(text, Date.now(), timezone);
  if (agendaEvent.kind === "ready") {
    await saveConversationAgendaEvent(message, agendaEvent.dueAtMs, agendaEvent.title, language);
    return true;
  }
  if (agendaEvent.kind === "clarify") {
    const pending: PendingAgendaClarification = {
      requesterId: message.author.id,
      channelId: message.channelId,
      title: agendaEvent.title,
      date: agendaEvent.date,
      ...(agendaEvent.time ? { time: agendaEvent.time } : {}),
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
    await message.reply({ content: reminderClarification(language, parsed.reason), allowedMentions: { parse: [] } });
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

  const result = await createConversationReminder(message.author.id, parsed.dueAtMs, parsed.title, isFrench);
  if (message.guildId) {
    await privateStatus.edit({ content: result.ok ? result.confirmation : result.message, allowedMentions: { parse: [] } }).catch(() => null);
    await message.reply({
      content: isFrench ? "📩 La confirmation de ton rappel t’a été envoyée en privé." : "📩 I sent your reminder confirmation privately.",
      allowedMentions: { parse: [] },
    }).catch(() => null);
  } else if (result.ok) {
    await privateStatus.reply({ content: result.confirmation, allowedMentions: { parse: [] } });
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
    await interaction.update({
      content: result.ok ? result.confirmation : result.message,
      components: [],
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
