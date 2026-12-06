import assert from "node:assert/strict";
import { ActionRowBuilder, ButtonBuilder, type ButtonInteraction, type Client, type Message } from "discord.js";
import { decrypt, encrypt, hashUserId, type PrivateAgendaData } from "../src/lib/db.js";
import {
  createConversationAgendaEvent,
  cancelPrivateAgendaReminder,
  editPrivateAgendaEvent,
  handlePrivateAgendaCommand,
  handlePrivateAgendaDeletionButton,
  handlePrivateTimerCommand,
  reschedulePrivateAgendaReminder,
  snoozePrivateAgendaReminder,
  runPrivateAgendaReminderCycle,
  undoRecentPrivateAgendaEvent,
  type PrivateAgendaDependencies,
} from "../src/discord/private-agenda.js";
import { isValidTimeZone, parseDurationMs, resolveLocalDateTime } from "../src/discord/private-agenda-time.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeDependencies(nowMs: number) {
  const records = new Map<string, PrivateAgendaData>();
  const delivered: Array<{ userId: string; content: string }> = [];
  const dependencies: PrivateAgendaDependencies = {
    load: async userId => records.has(userId) ? clone(records.get(userId)!) : null,
    save: async (userId, data) => { records.set(userId, clone(data)); },
    list: async () => [...records.values()].map(clone),
    suggestedTimezone: async () => "Europe/Paris",
    now: () => nowMs,
    sendReminder: async (_client, userId, content) => { delivered.push({ userId, content }); },
  };
  return { dependencies, records, delivered };
}

function fakeMessage(userId: string, guildId: string | null = null) {
  const replies: string[] = [];
  const dms: string[] = [];
  const components: Array<ActionRowBuilder<ButtonBuilder>> = [];
  const message = {
    guildId,
    author: {
      id: userId,
      send: async (payload: string | { content?: string; components?: ActionRowBuilder<ButtonBuilder>[] }) => {
        dms.push(typeof payload === "string" ? payload : payload.content ?? "");
        if (typeof payload !== "string" && payload.components) components.push(...payload.components);
      },
    },
    reply: async (payload: string | { content?: string; components?: ActionRowBuilder<ButtonBuilder>[] }) => {
      replies.push(typeof payload === "string" ? payload : payload.content ?? "");
      if (typeof payload !== "string" && payload.components) components.push(...payload.components);
      return {};
    },
  } as unknown as Message;
  return { message, replies, dms, components };
}

function agendaConfirmationId(row: ActionRowBuilder<ButtonBuilder>, index = 0): string {
  const component = row.toJSON().components[index] as { custom_id?: string };
  assert.ok(component.custom_id);
  return component.custom_id;
}

async function clickAgendaConfirmation(
  customId: string,
  userId: string,
  dependencies: PrivateAgendaDependencies,
): Promise<void> {
  const updates: Array<{ content?: string }> = [];
  const interaction = {
    customId,
    guildId: null,
    user: { id: userId },
    reply: async () => undefined,
    update: async (payload: { content?: string }) => { updates.push(payload); },
  } as unknown as ButtonInteraction;
  assert.equal(await handlePrivateAgendaDeletionButton(interaction, dependencies), true);
  assert.ok(updates.length > 0);
}

function assertTimezoneConversion(): void {
  assert.equal(isValidTimeZone("Europe/Paris"), true);
  assert.equal(isValidTimeZone("Not/A_Zone"), false);
  assert.deepEqual(resolveLocalDateTime("2026-11-15", "12:00", "Europe/Paris"), {
    ok: true,
    epochMs: Date.parse("2026-11-15T11:00:00.000Z"),
  });
  assert.deepEqual(resolveLocalDateTime("2026-07-14", "12:00", "Europe/Paris"), {
    ok: true,
    epochMs: Date.parse("2026-07-14T10:00:00.000Z"),
  });
  assert.deepEqual(resolveLocalDateTime("2026-03-08", "02:30", "America/New_York"), {
    ok: false,
    reason: "nonexistent",
  });
  assert.deepEqual(resolveLocalDateTime("2026-11-01", "01:30", "America/New_York"), {
    ok: false,
    reason: "ambiguous",
  });
  assert.deepEqual(resolveLocalDateTime("2026-02-31", "10:00", "Europe/Paris"), {
    ok: false,
    reason: "invalid",
  });
  assert.equal(parseDurationMs("20m"), 1_200_000);
  assert.equal(parseDurationMs("0m", true), 0);
  assert.equal(parseDurationMs("0s"), null);
  assert.equal(parseDurationMs("366d"), null);
}

function assertEncryptedPersistencePrimitives(): void {
  const sentinel = "private-agenda-sensitive-title";
  try {
    const ciphertext = encrypt(JSON.stringify({ title: sentinel }));
    assert.equal(ciphertext.includes(sentinel), false);
    assert.deepEqual(JSON.parse(decrypt(ciphertext)), { title: sentinel });
  } catch (error) {
    assert.match(String(error), /ENCRYPTION_KEY not configured/);
  }
  assert.match(hashUserId("private-agenda-test-owner"), /^[0-9a-f]{64}$/);
}

async function assertPrivateCrudAndIsolation(): Promise<string> {
  const nowMs = Date.parse("2026-11-13T12:00:00.000Z");
  const { dependencies, records } = makeDependencies(nowMs);
  const first = fakeMessage("user-one");
  await handlePrivateAgendaCommand(first.message, ["add", "2026-11-15", "12:00", "--rappel", "10m", "Dentiste"], "!", dependencies);
  assert.equal(records.get("user-one")?.events.length, 1);
  assert.equal(records.get("user-one")?.events[0]?.title, "Dentiste");
  const id = records.get("user-one")!.events[0]!.id;
  assert.match(first.replies.join("\n"), /Dentiste|Dentist/);

  const listing = fakeMessage("user-one");
  await handlePrivateAgendaCommand(listing.message, ["list"], "!", dependencies);
  assert.match(listing.replies.join("\n"), /Dentiste/);

  const otherUser = fakeMessage("user-two");
  await handlePrivateAgendaCommand(otherUser.message, ["delete", id], "!", dependencies);
  assert.equal(records.get("user-one")?.events.length, 1);
  assert.equal(records.has("user-two"), false);
  assert.match(await cancelPrivateAgendaReminder("user-two", id, true, dependencies), /introuvable/);

  await handlePrivateAgendaCommand(first.message, ["edit", id, "2026-11-15", "13:00", "Dentiste", "modifié"], "!", dependencies);
  assert.equal(records.get("user-one")?.events[0]?.title, "Dentiste modifié");
  assert.equal(records.get("user-one")?.events[0]?.startsAt, "2026-11-15T12:00:00.000Z");

  const movedReminder = await reschedulePrivateAgendaReminder(
    "user-one",
    id,
    Date.parse("2026-11-15T10:00:00.000Z"),
    true,
    dependencies,
  );
  assert.match(movedReminder, /Rappel déplacé/);
  assert.equal(records.get("user-one")?.events[0]?.startsAt, "2026-11-15T12:00:00.000Z");
  assert.equal(records.get("user-one")?.events[0]?.reminderAt, "2026-11-15T10:00:00.000Z");
  assert.equal(records.get("user-one")?.events[0]?.reminderLeadMs, 2 * 60 * 60_000);

  await handlePrivateAgendaCommand(first.message, ["cancel", id], "!", dependencies);
  assert.equal(records.get("user-one")?.events[0]?.reminderStatus, "pending");
  assert.match(first.replies.at(-1) ?? "", /Confirm(?:er)?/i);
  await clickAgendaConfirmation(agendaConfirmationId(first.components.at(-1)!), "user-one", dependencies);
  assert.equal(records.get("user-one")?.events[0]?.reminderStatus, "cancelled");
  assert.equal(records.get("user-one")?.events[0]?.reminderAt, null);
  await handlePrivateAgendaCommand(first.message, ["remind", id], "!", dependencies);
  assert.equal(records.get("user-one")?.events[0]?.reminderStatus, "pending");
  assert.equal(records.get("user-one")?.events[0]?.reminderAt, "2026-11-15T10:00:00.000Z");
  records.get("user-one")!.events[0]!.reminderStatus = "sending";
  assert.match(await cancelPrivateAgendaReminder("user-one", id, true, dependencies), /déjà commencé/);
  assert.match(await reschedulePrivateAgendaReminder("user-one", id, Date.parse("2026-11-15T09:00:00.000Z"), true, dependencies), /déjà commencé/);
  assert.equal(records.get("user-one")?.events[0]?.reminderStatus, "sending");
  await handlePrivateAgendaCommand(first.message, ["delete", id], "!", dependencies);
  assert.equal(records.get("user-one")?.events.length, 1);
  assert.match(first.replies.at(-1) ?? "", /Confirm(?:er)?/i);
  await clickAgendaConfirmation(agendaConfirmationId(first.components.at(-1)!), "user-one", dependencies);
  assert.equal(records.get("user-one")?.events.length, 0);

  const publicMessage = fakeMessage("user-public", "guild-id");
  await handlePrivateAgendaCommand(publicMessage.message, ["add", "2026-11-16", "14:00", "Secret rendez-vous"], "!", dependencies);
  assert.match(publicMessage.replies.join("\n"), /message privé|private message/i);
  assert.doesNotMatch(publicMessage.replies.join("\n"), /Secret rendez-vous/);
  assert.match(publicMessage.dms.join("\n"), /Secret rendez-vous/);

  const noStorage = fakeMessage("user-no-storage");
  const failingDependencies = {
    ...dependencies,
    save: async () => { throw new Error("database unavailable"); },
  };
  await handlePrivateAgendaCommand(noStorage.message, ["add", "2026-11-16", "14:00", "Not saved"], "!", failingDependencies);
  assert.match(noStorage.replies.join("\n"), /indisponible|unavailable/i);
  assert.equal(records.has("user-no-storage"), false);
  return id;
}

async function assertTimerAndRestartedReminder(): Promise<void> {
  const nowMs = Date.parse("2026-11-13T12:00:00.000Z");
  const { dependencies, records, delivered } = makeDependencies(nowMs);
  const timerMessage = fakeMessage("timer-user");
  await handlePrivateTimerCommand(timerMessage.message, ["20m", "Pause"], "!", dependencies);
  const timer = records.get("timer-user")?.events[0];
  assert.ok(timer);
  assert.equal(timer.kind, "timer");
  assert.equal(Date.parse(timer.startsAt), nowMs + 20 * 60_000);
  await handlePrivateTimerCommand(timerMessage.message, ["cancel", timer.id], "!", dependencies);
  assert.equal(records.get("timer-user")?.events.length, 1);
  assert.match(timerMessage.replies.at(-1) ?? "", /Confirm(?:er)?/i);
  await clickAgendaConfirmation(agendaConfirmationId(timerMessage.components.at(-1)!), "timer-user", dependencies);
  assert.equal(records.get("timer-user")?.events.length, 0);

  const dueAt = new Date(nowMs - 60_000).toISOString();
  records.set("restart-user", {
    userId: "restart-user",
    timezone: "Europe/Paris",
    updatedAt: new Date(nowMs).toISOString(),
    events: [{
      id: "A1B2C3",
      kind: "event",
      title: "Réunion",
      startsAt: new Date(nowMs + 15 * 60_000).toISOString(),
      reminderAt: dueAt,
      reminderLeadMs: 10 * 60_000,
      reminderStatus: "pending",
      createdAt: dueAt,
      updatedAt: dueAt,
    }],
  });
  const fakeClient = { users: { fetch: async () => { throw new Error("injected sender should be used"); } } } as unknown as Client;

  // The state is read from the same persistent store, so a newly started scheduler
  // can deliver a reminder that became due while the process was stopped.
  await runPrivateAgendaReminderCycle(fakeClient, new Date(nowMs), dependencies);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]?.userId, "restart-user");
  assert.match(delivered[0]?.content ?? "", /Réunion|Meeting/);
  assert.equal(records.get("restart-user")?.events[0]?.reminderStatus, "sent");
  await runPrivateAgendaReminderCycle(fakeClient, new Date(nowMs + 20_000), dependencies);
  assert.equal(delivered.length, 1);

  const cancelledAt = new Date(nowMs - 100_000).toISOString();
  records.set("cancelled-user", {
    userId: "cancelled-user",
    timezone: "Europe/Paris",
    updatedAt: cancelledAt,
    events: [{
      id: "CANCEL1",
      kind: "timer",
      title: "Cancelled",
      startsAt: nowMs - 50_000 < 0 ? new Date(nowMs).toISOString() : new Date(nowMs - 50_000).toISOString(),
      reminderAt: null,
      reminderLeadMs: 0,
      reminderStatus: "cancelled",
      createdAt: cancelledAt,
      updatedAt: cancelledAt,
    }],
  });
  await runPrivateAgendaReminderCycle(fakeClient, new Date(nowMs + 40_000), dependencies);
  assert.equal(delivered.length, 1);

  records.set("stuck-user", {
    userId: "stuck-user",
    timezone: "Europe/Paris",
    updatedAt: cancelledAt,
    events: [{
      id: "STUCK1",
      kind: "timer",
      title: "No duplicate after restart",
      startsAt: dueAt,
      reminderAt: dueAt,
      reminderLeadMs: 0,
      reminderStatus: "sending",
      reminderClaimedAt: new Date(nowMs - 5 * 60_000).toISOString(),
      createdAt: dueAt,
      updatedAt: dueAt,
    }],
  });
  await runPrivateAgendaReminderCycle(fakeClient, new Date(nowMs), dependencies);
  assert.equal(records.get("stuck-user")?.events[0]?.reminderStatus, "failed");
  assert.equal(delivered.length, 1);
}

async function assertConversationAppointmentGetsTwoReminders(): Promise<void> {
  const nowMs = Date.parse("2027-01-01T12:00:00.000Z");
  const { dependencies, records, delivered } = makeDependencies(nowMs);
  const startsAt = nowMs + 3 * 86_400_000;
  const result = await createConversationAgendaEvent(
    "appointment-owner", startsAt, "Rendez-vous important", true, dependencies,
  );
  assert.equal(result.ok, true);
  assert.match(result.ok ? result.confirmation : "", /la veille/);
  assert.match(result.ok ? result.confirmation : "", /10 min avant/);
  const event = records.get("appointment-owner")?.events[0];
  assert.equal(event?.reminderPlan?.length, 2);
  assert.equal(event?.reminderStatus, "pending");
  const edited = await editPrivateAgendaEvent(
    "appointment-owner", event!.id, "2027-01-05", "13:00", ["Rendez-vous important"], true, dependencies,
  );
  assert.match(edited, /Rappels/);
  const editedEvent = records.get("appointment-owner")?.events[0];
  assert.equal(editedEvent?.reminderPlan?.length, 2, "editing an appointment preserves both reminders");

  const fakeClient = {} as Client;
  const firstAt = Date.parse(editedEvent!.reminderAt!);
  await runPrivateAgendaReminderCycle(fakeClient, new Date(firstAt), dependencies);
  const afterFirst = records.get("appointment-owner")?.events[0];
  assert.equal(delivered.length, 1);
  assert.equal(afterFirst?.reminderStatus, "pending");
  assert.equal(afterFirst?.reminderLeadMs, 10 * 60_000);
  assert.equal(afterFirst?.reminderPlan?.length, 1);
  assert.match(delivered[0]?.content ?? "", /reminder the day before/);

  await runPrivateAgendaReminderCycle(fakeClient, new Date(Date.parse(afterFirst!.reminderAt!)), dependencies);
  const afterSecond = records.get("appointment-owner")?.events[0];
  assert.equal(delivered.length, 2);
  assert.equal(afterSecond?.reminderStatus, "sent");
  assert.equal(afterSecond?.reminderPlan, undefined);
  assert.match(delivered[1]?.content ?? "", /reminder 10 minutes before/);
}

async function assertRecentEventUndo(): Promise<void> {
  const nowMs = Date.parse("2026-11-13T12:00:00.000Z");
  const { dependencies, records } = makeDependencies(nowMs);
  const owner = fakeMessage("undo-owner");
  await handlePrivateAgendaCommand(owner.message, ["add", "2026-11-15", "12:00", "Dentiste"], "!", dependencies);
  const event = records.get("undo-owner")!.events[0]!;
  const undone = await undoRecentPrivateAgendaEvent("undo-owner", event.id, true, dependencies);
  assert.equal(undone.kind, "undone");
  assert.equal(records.get("undo-owner")?.events.length, 0);

  await handlePrivateAgendaCommand(owner.message, ["add", "2026-11-15", "13:00", "Réunion"], "!", dependencies);
  const owned = records.get("undo-owner")!.events[0]!;
  const otherUser = await undoRecentPrivateAgendaEvent("other-user", owned.id, true, dependencies);
  assert.equal(otherUser.kind, "missing");
  assert.equal(records.get("undo-owner")?.events.length, 1);

  records.get("undo-owner")!.events[0]!.createdAt = new Date(nowMs - 2 * 60_000 - 1).toISOString();
  const expired = await undoRecentPrivateAgendaEvent("undo-owner", owned.id, true, dependencies);
  assert.equal(expired.kind, "expired");
  assert.equal(records.get("undo-owner")?.events.length, 1);

  const changedEvent = records.get("undo-owner")!.events[0]!;
  changedEvent.createdAt = new Date(nowMs).toISOString();
  changedEvent.updatedAt = new Date(nowMs + 1).toISOString();
  const changed = await undoRecentPrivateAgendaEvent("undo-owner", owned.id, true, dependencies);
  assert.equal(changed.kind, "changed");
  assert.equal(records.get("undo-owner")?.events.length, 1);

  changedEvent.updatedAt = changedEvent.createdAt;
  changedEvent.reminderStatus = "sent";
  const sent = await undoRecentPrivateAgendaEvent("undo-owner", owned.id, true, dependencies);
  assert.equal(sent.kind, "changed", "an already delivered reminder cannot be rolled back");
  assert.equal(records.get("undo-owner")?.events.length, 1);
}

async function assertRecurringSeriesSnoozeAndDst(): Promise<void> {
  const nowMs = Date.parse("2026-03-27T08:00:00.000Z");
  const { dependencies, records, delivered } = makeDependencies(nowMs);
  let clock = nowMs;
  dependencies.now = () => clock;
  const ownerMessage = fakeMessage("recurring-owner");
  await handlePrivateAgendaCommand(
    ownerMessage.message,
    ["add", "2026-03-28", "09:00", "--remind", "0m", "--repeat", "daily", "Daily", "standup"],
    "!",
    dependencies,
  );
  const agenda = records.get("recurring-owner")!;
  const series = agenda.events[0]!;
  assert.equal(series.title, "Daily standup");
  assert.equal(series.recurrence?.frequency, "daily");
  assert.equal(series.recurrence?.timezone, "Europe/Paris");
  assert.ok(series.currentOccurrenceId);

  await handlePrivateAgendaCommand(
    ownerMessage.message,
    ["add", "2026-03-30", "10:00", "--repeat", "weekly", "--days", "mon,wed,fri", "--until", "2026-04-30", "Weekly", "review"],
    "!",
    dependencies,
  );
  const weekly = records.get("recurring-owner")!.events.find(event => event.title === "Weekly review")!;
  assert.deepEqual(weekly.recurrence?.weekdays, [1, 3, 5]);
  assert.equal(weekly.recurrence?.endsOn, "2026-04-30");

  const fakeClient = { users: { fetch: async () => { throw new Error("injected sender should be used"); } } } as unknown as Client;
  const firstOccurrenceId = series.currentOccurrenceId!;
  const firstStart = series.startsAt;
  clock = Date.parse("2026-03-28T08:00:00.000Z");
  await runPrivateAgendaReminderCycle(fakeClient, new Date(clock), dependencies);
  assert.equal(delivered.length, 1);
  const afterFirstReminder = records.get("recurring-owner")!;
  const next = afterFirstReminder.events.find(event => event.id === series.id)!;
  const archived = afterFirstReminder.events.find(event => event.id === firstOccurrenceId)!;
  assert.equal(archived.seriesId, series.id);
  assert.equal(archived.startsAt, firstStart);
  assert.equal(archived.reminderStatus, "sent");
  assert.equal(next.startsAt, "2026-03-29T07:00:00.000Z", "daily recurrence stays at 09:00 across the Paris DST transition");
  assert.equal(next.reminderStatus, "pending");
  await runPrivateAgendaReminderCycle(fakeClient, new Date(clock), dependencies);
  assert.equal(delivered.length, 1, "a scheduler restart cannot deliver the same occurrence twice");

  assert.match(
    await snoozePrivateAgendaReminder("another-user", firstOccurrenceId, 10 * 60_000, false, dependencies),
    /not found|introuvable/i,
  );
  assert.match(
    await snoozePrivateAgendaReminder("recurring-owner", firstOccurrenceId, 10 * 60_000, false, dependencies),
    /snoozed|reporté/i,
  );
  assert.equal(records.get("recurring-owner")!.events.find(event => event.id === firstOccurrenceId)?.startsAt, firstStart);

  clock += 10 * 60_000;
  await runPrivateAgendaReminderCycle(fakeClient, new Date(clock), dependencies);
  assert.equal(delivered.length, 2, "the archived occurrence can be snoozed without changing the next series occurrence");
  clock += 10 * 60_000;
  await runPrivateAgendaReminderCycle(fakeClient, new Date(clock), dependencies);
  assert.equal(delivered.length, 2, "a snoozed notification is not delivered twice after another scheduler cycle");

  const dstCases = [
    {
      userId: "spring-gap-user",
      id: "A1B2C3",
      occurrenceId: "A1B2C4",
      title: "Skip the missing local time",
      startsAt: "2026-03-07T07:30:00.000Z",
      expectedNext: "2026-03-09T06:30:00.000Z",
      cycleAt: "2026-03-07T07:30:00.000Z",
      localTime: "02:30",
    },
    {
      userId: "fall-fold-user",
      id: "B1C2D3",
      occurrenceId: "B1C2D4",
      title: "Skip the repeated local time",
      startsAt: "2026-10-31T05:30:00.000Z",
      expectedNext: "2026-11-02T06:30:00.000Z",
      cycleAt: "2026-10-31T05:30:00.000Z",
      localTime: "01:30",
    },
    {
      userId: "ended-series-user",
      id: "C1D2E3",
      occurrenceId: "C1D2E4",
      title: "Stop at the local end date",
      startsAt: "2026-03-07T14:00:00.000Z",
      expectedNext: null,
      cycleAt: "2026-03-07T14:00:00.000Z",
      localTime: "09:00",
      endsOn: "2026-03-07",
    },
  ];
  for (const item of dstCases) {
    const dstState = makeDependencies(Date.parse(item.cycleAt));
    dstState.records.set(item.userId, {
      userId: item.userId,
      timezone: "America/New_York",
      updatedAt: new Date(nowMs).toISOString(),
      events: [{
        id: item.id,
        currentOccurrenceId: item.occurrenceId,
        kind: "event",
        title: item.title,
        startsAt: item.startsAt,
        reminderAt: item.startsAt,
        reminderLeadMs: 0,
        reminderStatus: "pending",
        recurrence: {
          frequency: "daily",
          timezone: "America/New_York",
          localTime: item.localTime,
          ...(item.endsOn ? { endsOn: item.endsOn } : {}),
        },
        createdAt: item.startsAt,
        updatedAt: item.startsAt,
      }],
    });
    await runPrivateAgendaReminderCycle(fakeClient, new Date(item.cycleAt), dstState.dependencies);
    assert.equal(dstState.delivered.length, 1);
    const updatedSeries = dstState.records.get(item.userId)?.events.find(event => event.id === item.id);
    if (item.expectedNext) {
      assert.equal(updatedSeries?.startsAt, item.expectedNext);
    } else {
      assert.equal(updatedSeries?.recurrence, undefined, "a series ends after its final local calendar date");
      assert.equal(updatedSeries?.reminderStatus, "sent");
    }
    await runPrivateAgendaReminderCycle(fakeClient, new Date(item.cycleAt), dstState.dependencies);
    assert.equal(dstState.delivered.length, 1, "nonexistent or ambiguous wall times do not create duplicate occurrences");
  }

  const historyBeforeEdit = records.get("recurring-owner")!.events.find(event => event.id === firstOccurrenceId)!.startsAt;
  await handlePrivateAgendaCommand(
    ownerMessage.message,
    ["edit", series.id, "2026-03-29", "09:30", "Daily standup moved"],
    "!",
    dependencies,
  );
  const afterEdit = records.get("recurring-owner")!;
  assert.equal(afterEdit.events.find(event => event.id === firstOccurrenceId)?.startsAt, historyBeforeEdit);
  assert.equal(afterEdit.events.find(event => event.id === series.id)?.startsAt, "2026-03-29T07:30:00.000Z");
  await handlePrivateAgendaCommand(ownerMessage.message, ["delete", series.id], "!", dependencies);
  assert.equal(records.get("recurring-owner")!.events.some(event => event.id === series.id), true);
  await clickAgendaConfirmation(
    agendaConfirmationId(ownerMessage.components.at(-1)!),
    "recurring-owner",
    dependencies,
  );
  const afterDelete = records.get("recurring-owner")!;
  assert.equal(afterDelete.events.some(event => event.id === series.id), false);
  assert.equal(afterDelete.events.find(event => event.id === firstOccurrenceId)?.startsAt, historyBeforeEdit);
}

async function main(): Promise<void> {
  assertTimezoneConversion();
  assertEncryptedPersistencePrimitives();
  await assertPrivateCrudAndIsolation();
  await assertTimerAndRestartedReminder();
  await assertConversationAppointmentGetsTwoReminders();
  await assertRecentEventUndo();
  await assertRecurringSeriesSnoozeAndDst();
  console.log("private agenda: recurrence, DST, private CRUD, user isolation, snoozes, restart delivery, and duplicate prevention passed");
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
