import type { PrivateAgendaEvent } from "../lib/db.js";
import {
  DEFAULT_REMINDER_LEAD_MS,
  defaultDependencies,
  freshId,
  readAgenda,
  withAgendaLock,
  type PrivateAgendaDependencies,
} from "./private-agenda-core.js";
import { parseEventOptions, parseReminderAndTitle, resolveAppointment } from "./private-agenda-parse.js";
import {
  addLocalCalendarDays,
  formatAgendaTime,
  isValidTimeZone,
  localDateTimeAt,
  resolveLocalDateTime,
  weekdayForLocalDate,
} from "./private-agenda-time.js";

export async function addEvent(
  userId: string,
  date: string,
  time: string,
  reminderParts: string[],
  french: boolean,
  dependencies: PrivateAgendaDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const resolved = resolveAppointment(date, time, agenda.timezone, dependencies.now(), french);
    if ("error" in resolved) return { changed: false, value: resolved.error };
    const parsed = parseEventOptions(reminderParts, DEFAULT_REMINDER_LEAD_MS, agenda.timezone, resolved.epochMs, french);
    if ("error" in parsed) return { changed: false, value: parsed.error };
    const startsAt = new Date(resolved.epochMs).toISOString();
    const reminderAt = new Date(resolved.epochMs - parsed.leadMs).toISOString();
    const id = freshId(agenda.events);
    const event: PrivateAgendaEvent = {
      id,
      kind: "event",
      title: parsed.title,
      startsAt,
      reminderAt,
      reminderLeadMs: parsed.leadMs,
      reminderStatus: "pending",
      ...(parsed.recurrence ? {
        recurrence: parsed.recurrence,
        currentOccurrenceId: freshId(agenda.events, [id]),
      } : {}),
      createdAt: new Date(dependencies.now()).toISOString(),
      updatedAt: new Date(dependencies.now()).toISOString(),
    };
    agenda.events.push(event);
    return {
      changed: true,
      value: french
        ? `✅ **Événement ajouté** · \`${event.id}\`\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, true)}${parsed.recurrence ? `\nRépétition : ${parsed.recurrence.frequency === "daily" ? "chaque jour" : `chaque ${parsed.recurrence.weekdays?.map(day => ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"][day]).join(", ")}`}${parsed.recurrence.endsOn ? ` jusqu’au ${parsed.recurrence.endsOn}` : ""}` : ""}\nRappel : ${formatAgendaTime(resolved.epochMs - parsed.leadMs, agenda.timezone, true)}`
        : `✅ **Event added** · \`${event.id}\`\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, false)}${parsed.recurrence ? `\nRepeats: ${parsed.recurrence.frequency === "daily" ? "daily" : `weekly on ${parsed.recurrence.weekdays?.map(day => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day]).join(", ")}`}${parsed.recurrence.endsOn ? ` until ${parsed.recurrence.endsOn}` : ""}` : ""}\nReminder: ${formatAgendaTime(resolved.epochMs - parsed.leadMs, agenda.timezone, false)}`,
    };
  });
}

export async function snoozePrivateAgendaReminder(
  userId: string,
  eventId: string,
  durationMs: number,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId.toUpperCase() && item.kind === "event");
    if (!event) return { changed: false, value: french ? "❌ Rappel introuvable dans ton agenda." : "❌ Reminder not found in your agenda." };
    if (event.reminderStatus === "sending") {
      return { changed: false, value: french ? "⏳ L’envoi de ce rappel a déjà commencé." : "⏳ This reminder is already being sent." };
    }
    if (event.reminderStatus === "cancelled") {
      return { changed: false, value: french ? "🔕 Ce rappel est désactivé. Réactive-le avant de le reporter." : "🔕 This reminder is disabled. Re-enable it before snoozing." };
    }
    if (!Number.isSafeInteger(durationMs) || durationMs < 10_000 || durationMs > 30 * 86_400_000) {
      return { changed: false, value: french ? "❌ Choisis un délai entre 10 secondes et 30 jours." : "❌ Choose an interval between 10 seconds and 30 days." };
    }
    const reminderAtMs = dependencies.now() + durationMs;
    event.reminderAt = new Date(reminderAtMs).toISOString();
    event.reminderStatus = "pending";
    delete event.reminderClaimedAt;
    event.updatedAt = new Date(dependencies.now()).toISOString();
    return {
      changed: true,
      value: french
        ? `⏰ Rappel reporté · \`${event.id}\`\n${event.title}\n${formatAgendaTime(reminderAtMs, agenda.timezone, true)}`
        : `⏰ Reminder snoozed · \`${event.id}\`\n${event.title}\n${formatAgendaTime(reminderAtMs, agenda.timezone, false)}`,
    };
  });
}

export async function getPrivateAgendaTimezone(
  userId: string,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return (await readAgenda(userId, dependencies)).timezone;
}

export async function editPrivateAgendaEvent(
  userId: string,
  id: string,
  date: string,
  time: string,
  reminderParts: string[],
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === id.toUpperCase() && item.kind === "event" && !item.seriesId);
    if (!event) return { changed: false, value: french ? "❌ Événement introuvable dans ton agenda." : "❌ Event not found in your agenda." };
    const parsed = parseReminderAndTitle(reminderParts, event.reminderLeadMs, french);
    if ("error" in parsed) return { changed: false, value: parsed.error };
    const resolved = resolveAppointment(date, time, agenda.timezone, dependencies.now(), french);
    if ("error" in resolved) return { changed: false, value: resolved.error };
    if (event.recurrence) {
      const local = localDateTimeAt(resolved.epochMs, agenda.timezone);
      if (!local || (event.recurrence.endsOn && local.date > event.recurrence.endsOn)) {
        return { changed: false, value: french ? "❌ La prochaine occurrence doit précéder la date de fin de la répétition." : "❌ The next occurrence must be on or before the repeat end date." };
      }
      if (event.recurrence.frequency === "weekly" && !event.recurrence.weekdays?.includes(weekdayForLocalDate(local.date) ?? -1)) {
        return { changed: false, value: french ? "❌ Choisis un jour inclus dans la répétition hebdomadaire." : "❌ Choose a day included in the weekly repeat." };
      }
      event.recurrence = { ...event.recurrence, timezone: agenda.timezone, localTime: local.time };
    }
    event.title = parsed.title;
    event.startsAt = new Date(resolved.epochMs).toISOString();
    event.updatedAt = new Date(dependencies.now()).toISOString();
    if (event.reminderStatus !== "cancelled" || parsed.explicitlySet) {
      if (event.reminderPlan?.length && !parsed.explicitlySet) {
        const rebased = event.reminderPlan.map(item => {
          if (item.leadMs >= 23 * 60 * 60_000 && item.leadMs <= 25 * 60 * 60_000) {
            const local = localDateTimeAt(resolved.epochMs, agenda.timezone);
            const previousDate = local ? addLocalCalendarDays(local.date, -1) : null;
            const previousDay = local && previousDate
              ? resolveLocalDateTime(previousDate, local.time, agenda.timezone)
              : null;
            return previousDay?.ok
              ? { ...item, at: new Date(previousDay.epochMs).toISOString(), leadMs: resolved.epochMs - previousDay.epochMs }
              : null;
          }
          return { ...item, at: new Date(resolved.epochMs - item.leadMs).toISOString() };
        }).filter((item): item is { at: string; leadMs: number } => item !== null);
        const remaining = rebased.filter(item => Date.parse(item.at) > dependencies.now() + 10_000);
        event.reminderPlan = remaining.length ? remaining : [rebased.at(-1)!];
        event.reminderLeadMs = event.reminderPlan[0]!.leadMs;
        event.reminderAt = event.reminderPlan[0]!.at;
      } else {
        event.reminderLeadMs = parsed.leadMs;
        event.reminderAt = new Date(resolved.epochMs - parsed.leadMs).toISOString();
        delete event.reminderPlan;
      }
      event.reminderStatus = "pending";
      delete event.reminderClaimedAt;
    }
    const reminderTimes = event.reminderPlan?.length
      ? event.reminderPlan.map(item => Date.parse(item.at))
      : event.reminderAt ? [Date.parse(event.reminderAt)] : [];
    const reminderLabel = reminderTimes.length > 1
      ? (french ? "Rappels" : "Reminders")
      : (french ? "Rappel" : "Reminder");
    const reminderSummary = reminderTimes.length
      ? `\n${reminderLabel} : ${reminderTimes.map(at => formatAgendaTime(at, agenda.timezone, french)).join(" · ")}`
      : `\n${french ? "Rappel désactivé" : "Reminder disabled"}`;
    return {
      changed: true,
      value: french
        ? `✅ Événement \`${event.id}\` modifié.\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, true)}${reminderSummary}`
        : `✅ Event \`${event.id}\` updated.\n${event.title}\n${formatAgendaTime(resolved.epochMs, agenda.timezone, false)}${reminderSummary}`,
    };
  });
}

export async function listConversationAgendaEvents(
  userId: string,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<{ timezone: string; events: PrivateAgendaEvent[] }> {
  const agenda = await readAgenda(userId, dependencies);
  return {
    timezone: agenda.timezone,
    events: agenda.events.filter(event => event.kind === "event" && !event.seriesId),
  };
}

export async function deletePrivateAgendaEvent(
  userId: string,
  id: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(item =>
      item.id === id.toUpperCase() && item.kind === "event" && !item.seriesId,
    );
    if (index < 0) {
      return { changed: false, value: french ? "❌ Événement introuvable dans ton agenda." : "❌ Event not found in your agenda." };
    }
    const [event] = agenda.events.splice(index, 1);
    return {
      changed: true,
      value: french
        ? `🗑️ Événement \`${event!.id}\` supprimé.\n${event!.title}\n${formatAgendaTime(Date.parse(event!.startsAt), agenda.timezone, true)}`
        : `🗑️ Event \`${event!.id}\` deleted.\n${event!.title}\n${formatAgendaTime(Date.parse(event!.startsAt), agenda.timezone, false)}`,
    };
  });
}

export type RecentAgendaUndoResult =
  | { kind: "undone"; message: string }
  | { kind: "expired"; message: string }
  | { kind: "changed"; message: string }
  | { kind: "missing"; message: string };

export async function undoRecentPrivateAgendaEvent(
  userId: string,
  id: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  maxAgeMs = 2 * 60_000,
): Promise<RecentAgendaUndoResult> {
  return withAgendaLock<RecentAgendaUndoResult>(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(item =>
      item.id === id.toUpperCase() && item.kind === "event" && !item.seriesId,
    );
    if (index < 0) {
      return {
        changed: false,
        value: {
          kind: "missing" as const,
          message: french ? "Je ne trouve plus cet événement dans ton agenda." : "I can no longer find this event in your agenda.",
        },
      };
    }
    const event = agenda.events[index]!;
    const createdAt = Date.parse(event.createdAt);
    const age = dependencies.now() - createdAt;
    if (!Number.isFinite(createdAt) || age < 0 || age > maxAgeMs) {
      return {
        changed: false,
        value: {
          kind: "expired" as const,
          message: french ? "Le délai pour annuler cet ajout est passé. Aucun changement n’a été fait." : "The time to undo this addition has passed. Nothing was changed.",
        },
      };
    }
    if (
      event.updatedAt !== event.createdAt ||
      event.reminderStatus !== "pending" ||
      Boolean(event.reminderClaimedAt) ||
      Boolean(event.recurrence)
    ) {
      return {
        changed: false,
        value: {
          kind: "changed" as const,
          message: french ? "Cet événement a déjà changé ou son rappel a commencé. Je ne l’ai pas supprimé." : "This event has changed or its reminder has started. I didn't delete it.",
        },
      };
    }
    agenda.events.splice(index, 1);
    return {
      changed: true,
      value: {
        kind: "undone" as const,
        message: french ? `↩️ Ajout annulé · ${event.title}` : `↩️ Addition undone · ${event.title}`,
      },
    };
  });
}

export async function mutateEvent(
  userId: string,
  id: string,
  action: "cancel" | "remind" | "delete",
  french: boolean,
  dependencies: PrivateAgendaDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const index = agenda.events.findIndex(item => item.id === id.toUpperCase());
    if (index < 0) return { changed: false, value: french ? "❌ Élément introuvable dans ton agenda." : "❌ Item not found in your agenda." };
    const event = agenda.events[index]!;
    if (event.seriesId) {
      return { changed: false, value: french ? "ℹ️ Une occurrence passée d’une répétition ne peut pas être modifiée ni supprimée." : "ℹ️ A past occurrence in a repeating series can't be edited or deleted." };
    }
    if (action === "delete") {
      agenda.events.splice(index, 1);
      return { changed: true, value: french ? `🗑️ Élément \`${event.id}\` supprimé.` : `🗑️ Item \`${event.id}\` deleted.` };
    }
    if (action === "cancel") {
      if (event.reminderStatus === "sent") return { changed: false, value: french ? "ℹ️ Ce rappel a déjà été envoyé. Tu peux supprimer l’élément avec `agenda delete`." : "ℹ️ This reminder has already been sent. You can remove it with `agenda delete`." };
      if (event.reminderStatus === "sending") return { changed: false, value: french ? "⏳ L’envoi de ce rappel a déjà commencé; je ne peux plus l’annuler à temps." : "⏳ This reminder is already being sent, so I can't cancel it in time." };
      event.reminderStatus = "cancelled";
      event.reminderAt = null;
      delete event.reminderClaimedAt;
      event.updatedAt = new Date(dependencies.now()).toISOString();
      return { changed: true, value: french ? `🔕 Rappel de \`${event.id}\` désactivé. L’événement reste dans ton agenda.` : `🔕 Reminder for \`${event.id}\` disabled. The event stays in your agenda.` };
    }
    if (!isValidTimeZone(agenda.timezone)) {
      return { changed: false, value: french ? "❌ Fuseau horaire invalide; règle-le avant de réactiver le rappel." : "❌ Invalid time zone; update it before re-enabling the reminder." };
    }
    event.reminderAt = event.reminderPlan?.[0]?.at
      ?? new Date(Date.parse(event.startsAt) - event.reminderLeadMs).toISOString();
    event.reminderStatus = "pending";
    delete event.reminderClaimedAt;
    event.updatedAt = new Date(dependencies.now()).toISOString();
    return { changed: true, value: french ? `🔔 Rappel de \`${event.id}\` réactivé.` : `🔔 Reminder for \`${event.id}\` enabled.` };
  });
}

export function cancelPrivateAgendaReminder(
  userId: string,
  eventId: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return mutateEvent(userId, eventId, "cancel", french, dependencies);
}

export async function reschedulePrivateAgendaReminder(
  userId: string,
  eventId: string,
  dueAtMs: number,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<string> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId.toUpperCase() && item.kind === "event");
    if (!event) return { changed: false, value: french ? "❌ Rappel introuvable dans ton agenda." : "❌ Reminder not found in your agenda." };
    if (event.reminderStatus === "sent") {
      return { changed: false, value: french ? "ℹ️ Ce rappel a déjà été envoyé; crée-en un nouveau pour choisir une autre heure." : "ℹ️ This reminder has already been sent; create a new one to choose another time." };
    }
    if (event.reminderStatus === "sending") {
      return { changed: false, value: french ? "⏳ L’envoi de ce rappel a déjà commencé; je ne peux plus le déplacer à temps." : "⏳ This reminder is already being sent, so I can't move it in time." };
    }
    if (!Number.isFinite(dueAtMs) || dueAtMs <= dependencies.now() + 10_000) {
      return { changed: false, value: french ? "❌ Choisis une heure future pour le rappel." : "❌ Choose a future time for the reminder." };
    }
    if (!isValidTimeZone(agenda.timezone)) {
      return { changed: false, value: french ? "❌ Fuseau horaire invalide; corrige-le avant de déplacer le rappel." : "❌ Invalid time zone; update it before moving the reminder." };
    }
    const startsAt = Date.parse(event.startsAt);
    if (!Number.isFinite(startsAt)) {
      return { changed: false, value: french ? "❌ La date de cet événement est invalide; modifie-le avec `!agenda`." : "❌ This event has an invalid date; edit it with `!agenda`." };
    }
    if (event.reminderLeadMs > 0 && startsAt <= dependencies.now()) {
      return { changed: false, value: french ? "❌ Cet événement est déjà passé; je ne peux pas déplacer son rappel." : "❌ This event has already passed, so I can't move its reminder." };
    }
    if (event.reminderLeadMs > 0 && dueAtMs >= startsAt) {
      return { changed: false, value: french ? "❌ Le rappel d’un événement doit rester avant l’événement. Pour décaler l’événement, modifie-le dans `!agenda`." : "❌ An event reminder must stay before the event. To move the event itself, edit it in `!agenda`." };
    }
    const nextReminderAt = new Date(dueAtMs).toISOString();
    if (event.reminderLeadMs === 0) {
      event.startsAt = nextReminderAt;
    } else {
      event.reminderLeadMs = startsAt - dueAtMs;
    }
    event.reminderAt = nextReminderAt;
    event.reminderStatus = "pending";
    delete event.reminderPlan;
    delete event.reminderClaimedAt;
    event.updatedAt = new Date(dependencies.now()).toISOString();
    const formatted = formatAgendaTime(dueAtMs, agenda.timezone, french);
    return {
      changed: true,
      value: french
        ? `✅ Rappel déplacé · \`${event.id}\`\n${event.title}\n${formatted}`
        : `✅ Reminder moved · \`${event.id}\`\n${event.title}\n${formatted}`,
    };
  });
}
