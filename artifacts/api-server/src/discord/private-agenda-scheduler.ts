import type { Client } from "discord.js";
import {
  hashUserId,
  type PrivateAgendaData,
  type PrivateAgendaEvent,
  type PrivateAgendaReminderStatus,
} from "../lib/db.js";
import { logger } from "../lib/logger.js";
import { getEffectiveLanguage } from "./effective-language.js";
import {
  defaultDependencies,
  freshId,
  withAgendaLock,
  type PrivateAgendaDependencies,
} from "./private-agenda-core.js";
import { nextRecurringStart } from "./private-agenda-parse.js";
import { isValidTimeZone } from "./private-agenda-time.js";
import { reminderMessage } from "./private-agenda-ui.js";

const SCHEDULER_INTERVAL_MS = 15_000;

let schedulerRunning = false;

const startedSchedulers = new WeakSet<Client>();

let lastSchedulerLoadWarningAt = 0;

async function claimReminder(
  userId: string,
  eventId: string,
  nowMs: number,
  dependencies: PrivateAgendaDependencies,
): Promise<{ agenda: PrivateAgendaData; event: PrivateAgendaEvent } | null> {
  return withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId);
    if (!event || event.reminderStatus !== "pending" || !event.reminderAt
      || Date.parse(event.reminderAt) > nowMs || !isValidTimeZone(agenda.timezone)) {
      return { changed: false, value: null };
    }
    event.reminderStatus = "sending";
    event.reminderClaimedAt = new Date(nowMs).toISOString();
    event.updatedAt = new Date(nowMs).toISOString();
    return { changed: true, value: { agenda: { ...agenda }, event: { ...event } } };
  });
}

async function finishReminder(
  userId: string,
  eventId: string,
  claimedAt: string,
  status: Extract<PrivateAgendaReminderStatus, "sent" | "failed">,
  nowMs: number,
  dependencies: PrivateAgendaDependencies,
): Promise<void> {
  await withAgendaLock(userId, dependencies, agenda => {
    const event = agenda.events.find(item => item.id === eventId);
    if (!event || event.reminderStatus !== "sending" || event.reminderClaimedAt !== claimedAt) {
      return { changed: false, value: undefined };
    }
    if (status === "sent" && event.reminderPlan?.length) {
      const remaining = event.reminderPlan.slice(1);
      if (remaining.length) {
        event.reminderPlan = remaining;
        event.reminderAt = remaining[0]!.at;
        event.reminderLeadMs = remaining[0]!.leadMs;
        event.reminderStatus = "pending";
        event.updatedAt = new Date(nowMs).toISOString();
        delete event.reminderClaimedAt;
        return { changed: true, value: undefined };
      }
      delete event.reminderPlan;
    }
    event.reminderStatus = status;
    event.updatedAt = new Date(nowMs).toISOString();
    if (status === "sent" && event.recurrence) {
      const occurrenceId = event.currentOccurrenceId ?? freshId(agenda.events);
      const completed: PrivateAgendaEvent = {
        ...event,
        id: occurrenceId,
        seriesId: event.id,
        reminderStatus: "sent",
        updatedAt: new Date(nowMs).toISOString(),
      };
      delete completed.recurrence;
      delete completed.currentOccurrenceId;
      delete completed.reminderClaimedAt;
      agenda.events.push(completed);

      const nextStart = nextRecurringStart(event.recurrence, Date.parse(event.startsAt), event.reminderLeadMs, nowMs);
      if (nextStart === null) {
        delete event.recurrence;
        delete event.currentOccurrenceId;
      } else {
        event.startsAt = new Date(nextStart).toISOString();
        event.reminderAt = new Date(nextStart - event.reminderLeadMs).toISOString();
        event.reminderStatus = "pending";
        event.currentOccurrenceId = freshId(agenda.events);
      }
    }
    delete event.reminderClaimedAt;
    return { changed: true, value: undefined };
  });
}

export async function runPrivateAgendaReminderCycle(
  client: Client,
  now = new Date(),
  dependencies: PrivateAgendaDependencies = defaultDependencies,
): Promise<void> {
  if (schedulerRunning) return;
  schedulerRunning = true;
  const nowMs = now.getTime();
  try {
    const agendas = await dependencies.list();
    for (const agenda of agendas) {
      if (!agenda.userId || !isValidTimeZone(agenda.timezone)) continue;
      for (const candidate of agenda.events) {
        if (candidate.reminderStatus === "sending" && candidate.reminderClaimedAt
          && nowMs - Date.parse(candidate.reminderClaimedAt) > 2 * 60_000) {
          await finishReminder(
            agenda.userId,
            candidate.id,
            candidate.reminderClaimedAt,
            "failed",
            nowMs,
            dependencies,
          ).catch(err => logger.error({ err, ownerKey: hashUserId(agenda.userId) }, "Stale private reminder could not be released"));
          continue;
        }
        if (candidate.reminderStatus !== "pending" || !candidate.reminderAt
          || Date.parse(candidate.reminderAt) > nowMs) continue;
        const claim = await claimReminder(agenda.userId, candidate.id, nowMs, dependencies);
        if (!claim) continue;
        const claimTime = claim.event.reminderClaimedAt!;
        let sent = false;
        try {
          const current = await dependencies.load(agenda.userId);
          const stillPending = current?.events.some(event =>
            event.id === claim.event.id && event.reminderStatus === "sending" && event.reminderClaimedAt === claimTime,
          ) ?? false;
          if (stillPending && hashUserId(current!.userId) === hashUserId(agenda.userId)) {
            const french = getEffectiveLanguage(null, agenda.userId) === "fr";
            await dependencies.sendReminder(
              client,
              agenda.userId,
              reminderMessage(claim.event, claim.agenda.timezone, french),
              claim.event.kind === "event" ? claim.event.currentOccurrenceId ?? claim.event.id : undefined,
              french,
            );
            sent = true;
          }
        } catch (err) {
          logger.warn({ err, ownerKey: hashUserId(agenda.userId), eventId: claim.event.id }, "Private agenda reminder could not be delivered");
        }
        await finishReminder(agenda.userId, claim.event.id, claimTime, sent ? "sent" : "failed", nowMs, dependencies)
          .catch(err => logger.error({ err, ownerKey: hashUserId(agenda.userId) }, "Private agenda reminder status could not be saved"));
      }
    }
  } catch (err) {
    if (nowMs - lastSchedulerLoadWarningAt >= 5 * 60_000) {
      lastSchedulerLoadWarningAt = nowMs;
      logger.warn({ err }, "Private agenda reminder cycle could not load encrypted records");
    }
  } finally {
    schedulerRunning = false;
  }
}

export function startPrivateAgendaReminderScheduler(client: Client): void {
  if (startedSchedulers.has(client)) return;
  startedSchedulers.add(client);
  const timer = setInterval(() => {
    void runPrivateAgendaReminderCycle(client).catch(err => logger.error({ err }, "Private agenda reminder cycle failed"));
  }, SCHEDULER_INTERVAL_MS);
  timer.unref();
  void runPrivateAgendaReminderCycle(client);
}
