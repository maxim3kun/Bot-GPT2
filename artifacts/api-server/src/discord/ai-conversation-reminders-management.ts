import {
  type ActionRowBuilder,
  type ButtonBuilder,
  type Message,
} from "discord.js";
import { logger } from "../lib/logger.js";
import {
  getPrivateAgendaTimezone,
  listPendingConversationReminders,
  requestPrivateAgendaDeletionConfirmation,
  reschedulePrivateAgendaReminder,
  snoozePrivateAgendaReminder,
  type PrivateAgendaDependencies,
} from "./private-agenda.js";
import { formatAgendaTime } from "./private-agenda-time.js";
import {
  AGENDA_CLARIFICATION_TTL_MS,
  french,
  pendingAgendaManagementClarifications,
  pendingReminderManagementClarifications,
  recentReminderReference,
  rememberRecentReminder,
} from "./ai-conversation-reminders-context.js";
import {
  localDateAt,
  normalizedReminderWords,
  parseConversationAgendaManagement,
  parseConversationReminderManagement,
  type ConversationReminderManagementParse,
} from "./ai-conversation-reminders-parse.js";
import {
  buildReminderCancelRow,
  reminderManagementClarification,
} from "./ai-conversation-reminders-ui.js";
import { handleConversationAgendaManagement } from "./ai-conversation-reminders-agenda.js";
import type { UserLang } from "./user-lang-store.js";

export async function handleConversationReminderManagement(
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
