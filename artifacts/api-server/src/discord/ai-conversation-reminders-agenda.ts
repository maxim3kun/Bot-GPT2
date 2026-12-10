import type {
  ActionRowBuilder,
  ButtonBuilder,
  Message,
} from "discord.js";
import { logger } from "../lib/logger.js";
import {
  createConversationAgendaEvent,
  editPrivateAgendaEvent,
  getPrivateAgendaTimezone,
  listConversationAgendaEvents,
  requestPrivateAgendaDeletionConfirmation,
  type PrivateAgendaDependencies,
} from "./private-agenda.js";
import { formatAgendaTime, localDateTimeAt, resolveLocalDateTime } from "./private-agenda-time.js";
import {
  AGENDA_CLARIFICATION_TTL_MS,
  french,
  pendingAgendaClarifications,
  pendingAgendaManagementClarifications,
  rememberRecentReminder,
  type PendingAgendaClarification,
} from "./ai-conversation-reminders-context.js";
import {
  cleanAgendaEventTitle,
  localDateAt,
  nextFutureOccurrence,
  normalizedReminderWords,
  requestedDate,
  requestedTime,
  type ConversationAgendaEventParse,
  type ConversationAgendaManagementParse,
} from "./ai-conversation-reminders-parse.js";
import {
  agendaClarification,
  agendaManagementClarification,
  buildAgendaCreationControlsRow,
} from "./ai-conversation-reminders-ui.js";
import type { UserLang } from "./user-lang-store.js";

export async function handleConversationAgendaManagement(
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

export async function askAgendaClarification(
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

export async function saveConversationAgendaEvent(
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
