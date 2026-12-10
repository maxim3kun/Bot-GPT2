import { hashUserId, type PrivateAgendaEvent } from "../lib/db.js";
import { logger } from "../lib/logger.js";
import {
  DEFAULT_REMINDER_LEAD_MS,
  defaultDependencies,
  freshId,
  readAgenda,
  withAgendaLock,
  type PrivateAgendaDependencies,
} from "./private-agenda-core.js";
import {
  addLocalCalendarDays,
  formatAgendaTime,
  isValidTimeZone,
  localDateTimeAt,
  resolveLocalDateTime,
} from "./private-agenda-time.js";
import { reminderLeadLabel } from "./private-agenda-ui.js";

export type ConversationReminderResult =
  | { ok: true; eventId: string; confirmation: string }
  | { ok: false; message: string };

export interface PendingConversationReminderList {
  timezone: string;
  events: PrivateAgendaEvent[];
}

export async function listPendingConversationReminders(
  userId: string,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  includeRecentlySent = false,
): Promise<PendingConversationReminderList> {
  const agenda = await readAgenda(userId, dependencies);
  return {
    timezone: agenda.timezone,
    events: agenda.events.filter(event =>
      event.kind === "event" &&
      event.reminderAt !== null &&
      (event.reminderStatus === "pending" || event.reminderStatus === "failed"
        || (includeRecentlySent && event.reminderStatus === "sent"
          && dependencies.now() - Date.parse(event.updatedAt) <= 7 * 86_400_000)),
    ),
  };
}

async function createConversationAgendaEntry(
  userId: string,
  dueAtMs: number,
  title: string,
  reminderLeadMs: number,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  appointmentReminders = false,
  customReminderLeadMs?: number[],
): Promise<ConversationReminderResult> {
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  if (!cleanTitle || cleanTitle.length > 120 || /[\r\n]/.test(title)) {
    return { ok: false, message: french ? "Le titre du rappel doit faire entre 1 et 120 caractères." : "The reminder title must be between 1 and 120 characters." };
  }

  try {
    const result = await withAgendaLock<ConversationReminderResult>(userId, dependencies, (agenda) => {
      const now = dependencies.now();
      if (!Number.isFinite(dueAtMs) || dueAtMs < now + 10_000) {
        return { changed: false, value: { ok: false as const, message: french ? "Choisis un moment dans le futur." : "Choose a time in the future." } };
      }
      if (!isValidTimeZone(agenda.timezone)) {
        return { changed: false, value: { ok: false as const, message: french ? "Le fuseau horaire de ton agenda est invalide." : "Your agenda time zone is invalid." } };
      }
      const timestamp = new Date(dueAtMs).toISOString();
      let reminderPlan: { at: string; leadMs: number }[] | undefined;
      let skippedRequestedAlerts = false;
      if (customReminderLeadMs?.length) {
        if (customReminderLeadMs.length > 4 || customReminderLeadMs.some(leadMs =>
          !Number.isSafeInteger(leadMs) || leadMs < 0 || leadMs > 365 * 86_400_000,
        )) {
          return {
            changed: false,
            value: { ok: false as const, message: french ? "Je peux programmer jusqu’à quatre alertes, entre l’heure du rendez-vous et 365 jours avant." : "I can schedule up to four alerts, from event time to 365 days before." },
          };
        }
        const candidates = [...new Set(customReminderLeadMs)]
          .sort((a, b) => b - a)
          .map(leadMs => ({ at: new Date(dueAtMs - leadMs).toISOString(), leadMs }));
        reminderPlan = candidates.filter(item => Date.parse(item.at) > now + 10_000);
        skippedRequestedAlerts = reminderPlan.length < candidates.length;
        if (!reminderPlan.length) {
          return {
            changed: false,
            value: { ok: false as const, message: french ? "Toutes les alertes demandées seraient déjà passées. Choisis des alertes plus proches du rendez-vous." : "All requested alerts would already have passed. Choose alerts closer to the event." },
          };
        }
      } else if (appointmentReminders) {
        const localStart = localDateTimeAt(dueAtMs, agenda.timezone);
        const previousDate = localStart ? addLocalCalendarDays(localStart.date, -1) : null;
        const previousDay = localStart && previousDate
          ? resolveLocalDateTime(previousDate, localStart.time, agenda.timezone)
          : null;
        const candidates = [
          previousDay?.ok ? { at: new Date(previousDay.epochMs).toISOString(), leadMs: dueAtMs - previousDay.epochMs } : null,
          { at: new Date(dueAtMs - DEFAULT_REMINDER_LEAD_MS).toISOString(), leadMs: DEFAULT_REMINDER_LEAD_MS },
        ].filter((item): item is { at: string; leadMs: number } => item !== null);
        reminderPlan = candidates.filter(item => Date.parse(item.at) > now + 10_000);
        if (!reminderPlan.length) reminderPlan = [candidates[candidates.length - 1]!];
      }
      const firstReminder = reminderPlan?.[0] ?? {
        at: new Date(dueAtMs - reminderLeadMs).toISOString(),
        leadMs: reminderLeadMs,
      };
      const event: PrivateAgendaEvent = {
        id: freshId(agenda.events),
        kind: "event",
        title: cleanTitle,
        startsAt: timestamp,
        reminderAt: firstReminder.at,
        reminderLeadMs: firstReminder.leadMs,
        reminderStatus: "pending",
        ...(reminderPlan ? { reminderPlan } : {}),
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
      };
      agenda.events.push(event);
      const when = formatAgendaTime(dueAtMs, agenda.timezone, french);
      const reminders = reminderPlan?.map(item => {
        const label = reminderLeadLabel(item.leadMs, french);
        return `${label} : ${formatAgendaTime(Date.parse(item.at), agenda.timezone, french)}`;
      });
      const skippedNotice = skippedRequestedAlerts
        ? french ? "\nCertaines alertes demandées étaient déjà passées; seules les alertes à venir sont programmées." : "\nSome requested alert times had already passed; only future alerts were scheduled."
        : "";
      return {
        changed: true,
        value: {
          ok: true as const,
          eventId: event.id,
          confirmation: reminderLeadMs === 0
            ? french
              ? `✅ Rappel enregistré · \`${event.id}\`\n${cleanTitle}\n${when}`
              : `✅ Reminder saved · \`${event.id}\`\n${cleanTitle}\n${when}`
            : french
              ? `✅ Événement ajouté · \`${event.id}\`\n${cleanTitle}\n${when}\n${reminders
                ? `Rappels : ${reminders.join(" · ")}${skippedNotice}`
                : `Rappel : ${formatAgendaTime(Date.parse(firstReminder.at), agenda.timezone, true)}${skippedNotice}`}`
              : `✅ Event added · \`${event.id}\`\n${cleanTitle}\n${when}\n${reminders
                ? `Reminders: ${reminders.join(" · ")}${skippedNotice}`
                : `Reminder: ${formatAgendaTime(Date.parse(firstReminder.at), agenda.timezone, false)}${skippedNotice}`}`,
        },
      };
    });
    return result;
  } catch (error) {
    logger.error({ error, ownerKey: hashUserId(userId) }, "Could not save a conversation reminder");
    return {
      ok: false,
      message: french
        ? "🔒 Je n’ai pas pu enregistrer ce rappel. Rien n’a été ajouté."
        : "🔒 I couldn't save this reminder. Nothing was added.",
    };
  }
}

export function createConversationReminder(
  userId: string,
  dueAtMs: number,
  title: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<ConversationReminderResult> {
  return createConversationAgendaEntry(userId, dueAtMs, title, 0, french, dependencies);
}

export function createConversationAgendaEvent(
  userId: string,
  startsAtMs: number,
  title: string,
  french: boolean,
  dependencies: PrivateAgendaDependencies = defaultDependencies,
  reminderOffsetsMs?: number[],
): Promise<ConversationReminderResult> {
  return createConversationAgendaEntry(userId, startsAtMs, title, DEFAULT_REMINDER_LEAD_MS, french, dependencies, true, reminderOffsetsMs);
}
